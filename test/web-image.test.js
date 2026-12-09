import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { imageReady } from '../src/settings.js'
import { extractHtml, findBrowser, generateWebImage, hardenHtml, sceneFallback, sceneMessages, sizeFor } from '../src/web-image.js'

const DOC = '<!doctype html><html><head><title>t</title></head><body><div>scene</div></body></html>'

test('extractHtml 认得围栏和整页，剥掉脚本，拒绝非 HTML', () => {
  assert.ok(extractHtml(`先说明一下\n\`\`\`html\n${DOC}\n\`\`\``).endsWith('</html>'))
  assert.ok(extractHtml(DOC).startsWith('<!doctype html'))
  assert.equal(extractHtml('这张画我很喜欢'), null)
  assert.equal(extractHtml('<div>太短</div>'), null)
  const dirty = extractHtml('<html><body><script>alert(1)</script><div onclick="x()">a</div></body></html>')
  assert.ok(!/script|onclick/i.test(dirty))
})

test('hardenHtml 注入 CSP，已经有的不重复注入', () => {
  const once = hardenHtml(DOC)
  assert.match(once, /Content-Security-Policy[^>]*script-src 'none'/)
  assert.equal(hardenHtml(once), once)
  assert.equal((once.match(/Content-Security-Policy/g) ?? []).length, 1)
})

test('sizeFor 按用途给默认比例，宽x高 覆盖一切', () => {
  assert.deepEqual(sizeFor({}, 'cover'), { width: 1536, height: 1024 })
  assert.deepEqual(sizeFor({}, 'image'), { width: 1536, height: 1024 })
  assert.deepEqual(sizeFor({}, 'shot'), { width: 1536, height: 864 })
  assert.deepEqual(sizeFor({ size: '1280x720' }, 'cover'), { width: 1280, height: 720 })
  assert.deepEqual(sizeFor({ size: '1280×720' }, 'shot'), { width: 1280, height: 720 })
  // 越界或写坏的尺寸退回默认
  assert.deepEqual(sizeFor({ size: '10x10' }, 'shot'), { width: 1536, height: 864 })
  assert.deepEqual(sizeFor({ size: 'auto' }, 'image'), { width: 1536, height: 1024 })
})

test('sceneMessages 把画布尺寸和用途说明写进提示词', () => {
  const { system, user } = sceneMessages('shot', '雨夜天台上的两个人', { width: 1024, height: 576 })
  assert.match(system, /1024×576/)
  assert.match(system, /不要 Markdown 代码围栏/)
  assert.match(user, /铅笔线稿/)
  assert.match(user, /雨夜天台上的两个人/)
  const cover = sceneMessages('cover', '一杯冷掉的咖啡', { width: 1536, height: 1024 })
  assert.match(cover.user, /下三分之一/)
})

test('sceneFallback 用画布尺寸出图，同一句提示词结果稳定', () => {
  const html = sceneFallback('雨夜天台', 'cover', { width: 1200, height: 800 })
  assert.match(html, /1200px/)
  assert.match(html, /800px/)
  assert.ok(!/<script/i.test(html))
  assert.equal(html, sceneFallback('雨夜天台', 'cover', { width: 1200, height: 800 }))
  assert.notEqual(html, sceneFallback('另一个画面', 'cover', { width: 1200, height: 800 }))
})

test('findBrowser 认设置里的路径，路径不存在时返回 null', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-image-test-'))
  try {
    const fake = join(dir, 'chrome.exe')
    await writeFile(fake, '')
    assert.equal(findBrowser({ image: { browserPath: fake } }), fake)
    // 填错路径不会挡住系统里已装的浏览器；一个都没有时才是 null
    const fallback = findBrowser({ image: { browserPath: join(dir, 'nope.exe') } })
    assert.notEqual(fallback, join(dir, 'nope.exe'))
    assert.ok(fallback === null || /chrome|msedge/i.test(fallback))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('generateWebImage 截模型写的网页；模型失败时退回内置画面并说明原因', async () => {
  const shots = []
  const render = async (html, size) => {
    shots.push({ html, size })
    return { buffer: Buffer.from('png'), ext: '.png' }
  }
  const fromModel = await generateWebImage({
    image: {},
    prompt: '雨夜天台',
    kind: 'shot',
    render,
    callText: async () => ({ text: `\`\`\`html\n${DOC}\n\`\`\`` }),
  })
  assert.equal(fromModel.scene, 'model')
  assert.equal(fromModel.html, DOC)
  assert.equal(shots[0].size.width, 1536)
  assert.equal(shots[0].size.height, 864)

  const fromFallback = await generateWebImage({
    image: {},
    prompt: '雨夜天台',
    kind: 'cover',
    render,
    callText: async () => { throw new Error('没有可用的模型') },
  })
  assert.equal(fromFallback.scene, 'fallback')
  assert.match(fromFallback.note, /没有可用的模型/)
  assert.match(fromFallback.html, /1536px/)
})

test('imageReady：web 来源只看浏览器，tool 看工具，http 看三件套', () => {
  assert.equal(imageReady({ image: { source: 'web' } }, false, { webReady: false }), false)
  assert.equal(imageReady({ image: { source: 'web' } }, false, { webReady: true }), true)
  assert.equal(imageReady({ image: { source: 'tool' } }, false), false)
  assert.equal(imageReady({ image: { source: 'tool' } }, true), true)
  assert.equal(imageReady({ image: { source: 'http', baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' } }), true)
  assert.equal(imageReady({ image: { source: 'http', baseUrl: '', model: 'm', apiKey: 'k' } }), false)
})

test('web 来源可以存进设置，浏览器路径会被裁到 500 字', async () => {
  const { Settings } = await import('../src/settings.js')
  const dir = await mkdtemp(join(tmpdir(), 'web-settings-'))
  try {
    const settings = new Settings(dir)
    const saved = await settings.update({ image: { source: 'web', browserPath: ` ${'p'.repeat(600)} ` } })
    assert.equal(saved.image.source, 'web')
    assert.equal(saved.image.browserPath.length, 500)
    await assert.rejects(settings.update({ image: { source: 'nope' } }), /生图来源无效/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
