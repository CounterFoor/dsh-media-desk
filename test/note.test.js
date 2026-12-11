import assert from 'node:assert/strict'
import test from 'node:test'
import { BODY_MAX, PAGES_MAX, clip, noteFromText, normalizeNote, notePayload, splitBody } from '../src/publish/note.js'

const SAMPLE = `多模态迎来一次小重构

Qwen4-VL 放出 1M 上下文版本

官方博客确认 40 层里 30 层是门控线性注意力，只有 10 层是真注意力。长视频问答终于不用切片了。

### OpenAI 把「看屏幕」做成了默认能力

新的操作代理可以直接读屏幕像素做点击决策，不再依赖 DOM。演示里它在 Excel 里手动填了 40 行表。
`

test('noteFromText: 独立短行当小标题，第一段当标题', () => {
  const note = noteFromText(SAMPLE)
  assert.equal(note.title, '多模态迎来一次小重构')
  assert.equal(note.pages.length, 2)
  assert.equal(note.pages[0].heading, 'Qwen4-VL 放出 1M 上下文版本')
  assert.equal(note.pages[1].heading, 'OpenAI 把「看屏幕」做成了默认能力')
  assert.match(normalizeNote(note).desc, /^1️⃣ Qwen4-VL 放出 1M 上下文版本/)
})

test('noteFromText: 小标题带 # 前缀会被剥掉，句号结尾的行不当标题', () => {
  const note = noteFromText('## 今天要说的事\n\n这件事很重要。\n')
  assert.equal(note.title, '今天要说的事')
  assert.equal(note.pages[0].heading, '今天要说的事')
  assert.equal(note.pages[0].body, '这件事很重要。')
})

test('splitBody: 长句按长度切分且不留空段', () => {
  const long = '一'.repeat(BODY_MAX - 5) + '。' + '二'.repeat(20) + '。'
  const parts = splitBody(long)
  assert.ok(parts.length >= 2)
  for (const part of parts) {
    assert.ok(part.length > 0)
    assert.ok(Array.from(part).length <= BODY_MAX + 1, `超长：${part.length}`)
  }
})

test('normalizeNote: 显式标题/话题优先，缺正文时报错', () => {
  const note = normalizeNote({
    title: '我给的标题',
    tags: ['#AI', '多模态', '多模态', ''],
    pages: [{ heading: '小标题', body: '正文一句话。' }],
  })
  assert.equal(note.title, '我给的标题')
  assert.deepEqual(note.tags, ['AI', '多模态'])
  assert.throws(() => normalizeNote({ pages: [] }), /没有任何正文/)
  assert.throws(() => normalizeNote({ pages: [{ heading: '', body: '' }] }), /没有任何正文/)
})

test('normalizeNote: 页数超限只保留前 N 页并给告警，长页自动续页', () => {
  const pages = Array.from({ length: PAGES_MAX + 3 }, (_, i) => ({ heading: `第 ${i} 条`, body: `正文 ${i}。` }))
  const note = normalizeNote({ title: '标题', pages })
  assert.equal(note.pages.length, PAGES_MAX)
  assert.ok(note.warnings.some(warning => warning.includes('只保留')))

  const split = normalizeNote({ title: '标题', pages: [{ heading: '长文', body: '一'.repeat(BODY_MAX * 2) }] })
  assert.ok(split.pages.length >= 2)
  assert.equal(split.pages[1].heading, '长文（续）')
})

test('clip: 按字符截断并加省略号', () => {
  assert.equal(clip('一二三四五', 3), '一二…')
  assert.equal(clip('一二三', 3), '一二三')
  assert.equal(clip('', 3), '')
})

test('notePayload: 正文后面拼话题', () => {
  const payload = notePayload({ title: '标题', desc: '正文', tags: ['AI', '大模型'] })
  assert.equal(payload.mode, 'note')
  assert.equal(payload.title, '标题')
  assert.match(payload.desc, /^正文\n\n#AI #大模型$/)
})

test('noteFromText → normalizeNote 端到端', () => {
  const note = normalizeNote({ ...noteFromText(SAMPLE), text: SAMPLE })
  assert.equal(note.title, '多模态迎来一次小重构')
  assert.equal(note.pages.length, 2)
  assert.ok(Array.from(note.title).length <= 20)
})

test('来源行：识别「来源：」并挂到该段最后一页', () => {
  const text = `# 今天的标题

### 第一条
第一条正文，讲清楚发生了什么。
来源：Qwen 官方博客

### 第二条
第二条正文。
〔出处：arXiv / CVPR 2026〕`
  const note = normalizeNote({ ...noteFromText(text), text })
  assert.equal(note.pages.length, 2)
  assert.equal(note.pages[0].source, 'Qwen 官方博客')
  assert.equal(note.pages[1].source, 'arXiv / CVPR 2026')
  assert.match(note.desc, /1️⃣ 第一条\n第一条正文，讲清楚发生了什么。\n📎 来源：Qwen 官方博客/)
})

test('来源行：没写出处时页面不带 source', () => {
  const note = normalizeNote({ title: '标题', pages: [{ heading: '小标题', body: '只有正文。' }] })
  assert.equal(note.pages[0].source, undefined)
})
