import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { decodePng, encodeApng } from '../src/apng.js'
import { Producer } from '../src/produce.js'
import { Settings } from '../src/settings.js'
import { Store } from '../src/store.js'
import { generateWebMotion, motionMessages, seekHtml } from '../src/web-image.js'

/** 造一小块像素，够测编解码就行。 */
function tile(size, seed) {
  const data = Buffer.alloc(size * size * 4)
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = (seed + i) & 0xff
    data[i * 4 + 1] = seed
    data[i * 4 + 2] = (i * 3) & 0xff
    data[i * 4 + 3] = 255
  }
  return { width: size, height: size, data }
}

/** APNG 的图像总帧数记在 acTL 里。 */
function frameCount(png) {
  const at = png.indexOf(Buffer.from('acTL', 'latin1'))
  return at < 0 ? 0 : png.readUInt32BE(at + 4)
}

test('apng：过滤后仍能无损解回首帧，acTL 记下帧数', () => {
  const frames = [tile(8, 10), tile(8, 20), tile(8, 30)]
  const png = encodeApng(frames, { delayMs: 120 })
  const back = decodePng(png)
  assert.equal(back.width, 8)
  assert.equal(back.height, 8)
  assert.deepEqual(back.data, frames[0].data)
  assert.equal(frameCount(png), 3)
})

test('apng：帧尺寸不一致直接报错', () => {
  assert.throws(() => encodeApng([tile(8, 1), tile(4, 2)], { delayMs: 100 }), /帧尺寸不一致/)
  assert.throws(() => encodeApng([], { delayMs: 100 }), /没有可以动的帧/)
})

test('motionMessages 把画布、周期写进提示词，且禁止脚本', () => {
  const { system, user } = motionMessages('雾中的屋顶', { width: 1024, height: 576 }, 4)
  assert.match(system, /1024×576/)
  assert.match(system, /4s/)
  assert.match(system, /禁止 <script>/)
  assert.match(system, /首尾无缝/)
  assert.match(user, /雾中的屋顶/)
  assert.doesNotMatch(system, /__SECONDS__/)
})

test('seekHtml 用负的 animation-delay 定住相位', () => {
  const html = '<html><head><style>body{}</style></head><body>x</body></html>'
  const page = seekHtml(html, { time: 1.5 })
  assert.match(page, /animation-play-state:paused!important/)
  assert.match(page, /calc\(-1 \* 1\.500s\)/)
  // 要排在模型自己的样式后面，才能盖住它的 animation-delay
  assert.ok(page.indexOf('animation-play-state') > page.indexOf('body{}'))
  assert.match(page, /<\/head>/)
  // 没有 head 的碎片也能兜住
  assert.match(seekHtml('<div>x</div>', { time: 0 }), /^<!doctype html><html><head>/)
})

test('generateWebMotion 按帧数拼出会循环的动图', async () => {
  const shot = encodeApng([tile(8, 5)], { delayMs: 100 })
  const drawn = []
  const result = await generateWebMotion({
    prompt: '屋顶',
    seconds: 2,
    frames: 4,
    render: async (page) => {
      drawn.push(page)
      return shot
    },
  })
  assert.equal(drawn.length, 4)
  assert.equal(result.frames, 4)
  assert.equal(result.seconds, 2)
  assert.equal(result.ext, '.png')
  assert.equal(result.scene, 'fallback')
  assert.equal(frameCount(result.buffer), 4)
  // 每帧的相位不同，才叫动效
  assert.notEqual(drawn[0], drawn[1])
})

test('Producer.renderMotion 把动效落进成稿，重画入口也认 motion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-motion-'))
  try {
    const store = new Store(dir)
    await store.read()
    const settings = new Settings(dir)
    const shot = encodeApng([tile(8, 7)], { delayMs: 100 })
    let asked = null
    const producer = new Producer({
      store,
      settings,
      callText: async () => ({ text: '' }),
      generate: async () => {
        throw new Error('动效不该走静态图那条路')
      },
      generateMotion: async (prompt) => {
        asked = prompt
        return { buffer: shot, ext: '.png', seconds: 4, frames: 2, scene: 'model' }
      },
      ready: () => true,
    })
    const id = (await store.read()).items[0].id
    await store.mutate('test', (draft) => {
      const row = draft.items.find(r => r.id === id)
      row.production = { status: 'done', title: '测试', cover: { status: 'done', prompt: '雾中的屋顶', src: 'media-desk/files/a.png' } }
      return draft
    })
    await producer.renderMotion(id)
    const production = (await store.read()).items.find(r => r.id === id).production
    assert.equal(production.motion.status, 'done')
    assert.match(production.motion.src, /^media-desk\/files\/.+\.png$/)
    assert.equal(production.motion.frames, 2)
    assert.equal(asked, '雾中的屋顶')

    await producer.regenerate(id, 'motion')
    for (let i = 0; i < 100 && producer.assets.size; i += 1) await new Promise(r => setTimeout(r, 5))
    assert.equal(producer.assets.size, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
