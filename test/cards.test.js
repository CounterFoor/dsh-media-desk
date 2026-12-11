import assert from 'node:assert/strict'
import test from 'node:test'
import { NOTE_SIZE, bodyCard, cardList, coverCard, endCard, endingOf } from '../src/publish/cards.js'
import { normalizeNote } from '../src/publish/note.js'

const note = normalizeNote({
  title: '多模态迎来一次小重构',
  kicker: '第 012 期 · AI 速览',
  subtitle: '40 层里 30 层不算注意力',
  tags: ['AI', '多模态', '大模型'],
  ending: '今天这四件事，都指向同一个方向：把上下文做得又长又便宜。',
  pages: [
    { heading: 'Qwen4-VL 放出 1M 上下文版本', body: '官方博客确认 40 层里 30 层是门控线性注意力。' },
    { heading: 'OpenAI 把「看屏幕」做成了默认能力', body: '新的操作代理直接读屏幕像素做点击决策。' },
    { heading: '论文这边', body: '一篇讲稀疏索引器的论文冲上热议。' },
    { heading: '资本这边', body: '两家推理芯片公司同一天宣布融资。' },
  ],
})

test('卡片尺寸是小红书图文的 3:4', () => {
  assert.equal(NOTE_SIZE.width, 1080)
  assert.equal(NOTE_SIZE.height, 1440)
})

test('cardList: 封面 + 每页一张 + 尾页，顺序就是发布顺序', () => {
  const cards = cardList(note, { brand: '每日 AI 速览', date: '2026-12-11', issue: '345' })
  assert.equal(cards.length, note.pages.length + 2)
  assert.deepEqual(cards.map(card => card.name), ['01-cover', '02-page', '03-page', '04-page', '05-page', '06-end'])
  assert.equal(cards[0].kind, 'cover')
  assert.equal(cards.at(-1).kind, 'end')
})

test('coverCard: 标题、日期、期号水印、话题、前三个看点都在', () => {
  const html = coverCard(note, { brand: '每日 AI 速览', date: '2026-12-11', issue: '345' })
  assert.match(html, /多模态迎来一次小重构/)
  assert.match(html, /2026\.12\.11/)
  assert.match(html, /345/)
  assert.match(html, /本期看点/)
  assert.match(html, /#AI/)
  // 看点最多三条，第四页的小标题不出现
  assert.doesNotMatch(html, /资本这边/)
  assert.match(html, /1080px/)
  assert.match(html, /1440px/)
})

test('coverCard: 没有期号时不画水印', () => {
  const html = coverCard(note, { date: '2026-12-11' })
  assert.doesNotMatch(html, /class="wm"/)
})

test('bodyCard: 小标题、正文、页码都在', () => {
  const html = bodyCard(note.pages[0], { index: 2, total: 6, brand: '每日 AI 速览' })
  assert.match(html, /Qwen4-VL 放出 1M 上下文版本/)
  assert.match(html, /02/)
  assert.match(html, /\/ 06/)
})

test('endCard: 用 ending 当结语，而不是把正文硬截', () => {
  const html = endCard(note, { brand: '每日 AI 速览', total: 6 })
  assert.match(html, /今天这四件事，都指向同一个方向/)
  assert.match(html, /关注我/)
  assert.doesNotMatch(html, /官方博客确认/)
})

test('endingOf: 没有 ending 时取首段第一句并去掉小标题前缀', () => {
  assert.equal(endingOf({ desc: '小标题：第一句。第二句。' }), '第一句。')
  assert.equal(endingOf({ ending: '自定义结语。', desc: '正文。' }), '自定义结语。')
  assert.equal(endingOf({}), '')
})

test('卡片转义：标题里的 HTML 不会被执行', () => {
  const evil = normalizeNote({ title: '<img src=x onerror=alert(1)>', pages: [{ heading: '<b>标题</b>', body: '正文' }] })
  const html = coverCard(evil, { date: '2026-12-11' })
  assert.doesNotMatch(html, /<img src=x/)
  assert.match(html, /&lt;img/)
})

test('内页：有出处时渲染来源行，没有就不渲染', () => {
  const withSrc = bodyCard({ heading: '小标题', body: '正文。', source: 'Qwen 官方博客' }, { index: 2, total: 4 })
  assert.match(withSrc, /class="src"/)
  assert.match(withSrc, /Qwen 官方博客/)
  const noSrc = bodyCard({ heading: '小标题', body: '正文。' }, { index: 2, total: 4 })
  assert.doesNotMatch(noSrc, /class="src"/)
})
