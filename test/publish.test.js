import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Accounts, cookieSummary, cookieValue, parseCookie } from '../src/publish/accounts.js'
import { PLATFORM_IDS, isVideoMedia, itemToDocument, platformsFor, renderPlatform, validatePlatform } from '../src/publish/model.js'
import { Publisher } from '../src/publish/publisher.js'

const ARTICLE = {
  id: 'a1',
  kind: 'web',
  title: '把一篇长文发到五个平台',
  tags: ['#内容运营', '效率'],
  createdAt: '2026-01-01T00:00:00.000Z',
  production: {
    title: '把一篇长文发到五个平台',
    article: [
      '## 为什么要统一格式\n\n每个平台的标题长度、正文结构和图片数量都不一样。先归一，再分别渲染，才不会反复手改。',
      '',
      '## 怎么做\n\n1. 把文章拆成块\n2. 按平台限制重新排版\n3. 预览后推送',
      '',
      '> 一处写好，处处发布。',
    ].join('\n'),
    cover: { src: 'media-desk/assets/v-aurora-poster.jpg' },
    images: [
      { caption: '工作台界面', anchor: '为什么要统一格式', src: 'media-desk/assets/hills.jpg', status: 'done' },
      { caption: '流程图', anchor: '怎么做', src: 'media-desk/assets/topo.jpg', status: 'done' },
    ],
  },
}

const VIDEO = {
  id: 'v1',
  kind: 'video',
  title: '一条视频怎么发三处',
  body: '这段视频讲了统一内容模型。',
  media: { src: 'media-desk/assets/v-aurora.mp4', poster: 'media-desk/assets/v-aurora-poster.jpg', w: 1080, h: 1920, seconds: 12 },
}

test('统一格式：文章拆成块，配图按小节插入', () => {
  const doc = itemToDocument(ARTICLE)
  assert.equal(doc.kind, 'article')
  assert.deepEqual(doc.blocks.map(block => block.type), ['heading', 'paragraph', 'image', 'heading', 'list', 'quote', 'image'])
  assert.equal(doc.media.images.length, 2)
  assert.equal(doc.cover.src.endsWith('v-aurora-poster.jpg'), true)
  assert.deepEqual(doc.tags, ['内容运营', '效率'])
})

test('统一格式：Markdown 已画过的配图不会重复追加', () => {
  const item = {
    id: 'a2',
    kind: 'note',
    title: '配图去重',
    production: {
      article: '## 一\n\n正文。\n\n![成本表](media-desk/assets/cost.png)',
      images: [{ src: 'media-desk/assets/cost.png', caption: '成本表', anchor: '一' }],
    },
  }
  const doc = itemToDocument(item)
  const figures = doc.blocks.filter(block => block.type === 'image')
  assert.equal(figures.length, 1)
  assert.equal(doc.media.images.length, 1)
  assert.equal(figures[0].caption, '成本表')
})

test('文章渲染：公众号内联样式、知乎 HTML、小红书图文', () => {
  const doc = itemToDocument(ARTICLE)
  const wechat = renderPlatform('wechat', doc)
  assert.equal(wechat.payload.title, '把一篇长文发到五个平台')
  assert.match(wechat.payload.contentHtml, /<section style=/)
  assert.match(wechat.payload.contentHtml, /media-desk\/assets\/hills\.jpg/)
  assert.equal(validatePlatform('wechat', wechat, doc).ok, true)

  const zhihu = renderPlatform('zhihu', doc)
  assert.match(zhihu.payload.contentHtml, /<h2/)
  assert.equal(zhihu.payload.topics.length <= 3, true)
  assert.equal(validatePlatform('zhihu', zhihu, doc).ok, true)

  const xhs = renderPlatform('xhs', doc)
  assert.equal(xhs.payload.mode, 'note')
  assert.equal(xhs.payload.title.length <= 20, true)
  assert.equal(xhs.payload.desc.includes('#内容运营'), true)
  assert.equal(xhs.payload.images.length, 3)
  assert.equal(validatePlatform('xhs', xhs, doc).ok, true)
})

test('视频渲染：抖音、B 站、小红书视频，标题自动截断', () => {
  const doc = itemToDocument(VIDEO)
  assert.equal(doc.kind, 'video')
  assert.equal(doc.media.video.src.endsWith('.mp4'), true)
  assert.equal(isVideoMedia(VIDEO.media, VIDEO), true)
  assert.equal(isVideoMedia({ src: 'media-desk/assets/hills.jpg' }, { kind: 'image' }), false)

  const douyin = renderPlatform('douyin', doc)
  assert.equal(douyin.payload.video.src, 'media-desk/assets/v-aurora.mp4')
  assert.equal(validatePlatform('douyin', douyin, doc).ok, true)

  const bili = renderPlatform('bilibili', doc)
  assert.equal(bili.payload.video.src.endsWith('.mp4'), true)
  assert.equal(bili.payload.tag.length <= 10, true)
  assert.equal(validatePlatform('bilibili', bili, doc).ok, true)

  const xhs = renderPlatform('xhs', doc)
  assert.equal(xhs.payload.mode, 'video')
  assert.equal(validatePlatform('xhs', xhs, doc).ok, true)
})

test('平台能力：文章只进公众号和知乎，视频进抖音、B 站和小红书', () => {
  assert.deepEqual(platformsFor('article'), ['wechat', 'zhihu'])
  assert.deepEqual(platformsFor('video'), ['xhs', 'douyin', 'bilibili'])
  assert.equal(PLATFORM_IDS.length, 5)
})

test('Cookie 解析与摘要只暴露数量', () => {
  const jar = parseCookie('SESSDATA=abc; bili_jct=def; DedeUserID=1')
  assert.equal(cookieValue(jar, ['bili_jct']), 'def')
  const summary = cookieSummary(jar, ['SESSDATA', 'bili_jct'])
  assert.deepEqual(summary, { count: 3, present: ['SESSDATA', 'bili_jct'], ready: true })
})

test('账号只回传掩码，不把 AppSecret 写进 status', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-pub-'))
  try {
    const accounts = new Accounts(dir)
    await accounts.set('wechat', { appid: 'wx1234567890', secret: 'super-secret-value', name: '演示号', verified: true, author: '小林' })
    const publisher = new Publisher({ root: dir, store: { read: async () => ({ items: [] }) }, filesDir: join(dir, 'files'), assetsDir: join(dir, 'assets') })
    publisher.bridge.status = async () => ({ running: false })
    const account = await publisher.publicAccount('wechat')
    assert.equal(account.authorized, true)
    assert.equal(account.accountName, '演示号')
    assert.equal(account.author, '小林')
    assert.equal(account.mask.includes('secret'), false)
    const state = await publisher.status()
    assert.equal(JSON.stringify(state).includes('super-secret-value'), false)
    assert.equal(state.platforms.length, 5)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Publisher 预览、素材库与发布包', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-pub-'))
  try {
    const state = { items: [ARTICLE, VIDEO, { id: 'n1', kind: 'note', title: '图文', body: '只有正文' }] }
    const publisher = new Publisher({
      root: dir,
      store: { read: async () => state, mutate: async (label, fn, options) => fn(state) },
      filesDir: join(dir, 'files'),
      assetsDir: join(process.cwd(), 'assets'),
      exportDir: () => join(dir, 'export'),
    })
    publisher.bridge.status = async () => ({ running: false })
    const status = await publisher.status()
    assert.deepEqual(status.library.map(item => [item.id, item.kind]), [['a1', 'article'], ['v1', 'video'], ['n1', 'note']])

    const preview = await publisher.preview({ itemId: 'a1', platform: 'wechat' })
    assert.equal(preview.validation.ok, true)
    assert.equal(preview.payload.title, ARTICLE.title)

    const videoPreview = await publisher.preview({ itemId: 'v1', platform: 'bilibili' })
    assert.equal(videoPreview.kind, 'video')
    assert.equal(videoPreview.validation.ok, true)

    const pkg = await publisher.package({ itemId: 'a1', platform: 'wechat' })
    assert.equal(pkg.dir.includes('发布包'), true)
    assert.ok(pkg.files.some(file => file.endsWith('正文.md')))
    assert.ok(pkg.files.some(file => file.endsWith('公众号.html')))
    const html = await readFile(join(pkg.dir, '公众号.html'), 'utf8')
    assert.match(html, /为什么要统一格式/)
    assert.ok((await stat(pkg.dir)).isDirectory())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
