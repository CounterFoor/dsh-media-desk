// 小红书图文的渲染层：把一页数据拼成 1080×1440 的 HTML，再用无头浏览器截成 PNG。
// 全部是纯 CSS 排版，不依赖生图模型，所以每次出的图都一样，也不会排版跑偏。

import { clip } from './note.js'

export const NOTE_SIZE = { width: 1080, height: 1440 }

const THEME = {
  paper: '#F6F3EC',
  ink: '#1F1D19',
  body: '#3B372E',
  muted: '#7C7466',
  accent: '#B03A2A',
  line: 'rgba(31,29,25,.16)',
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 正文里允许 **加粗**：先转义，再把成对的 ** 换成 <strong>。 */
export function inlineHtml(text) {
  return escapeHtml(text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
}

function dateLabel(date) {
  // 允许传 'YYYY-MM-DD'（CLI/定时任务都是字符串），也允许传 Date
  const parsed = date instanceof Date ? date : new Date(String(date ?? ''))
  const value = Number.isNaN(parsed.getTime()) ? new Date() : parsed
  const pad = n => String(n).padStart(2, '0')
  return `${value.getFullYear()}.${pad(value.getMonth() + 1)}.${pad(value.getDate())}`
}

function titleSize(title) {
  const length = Array.from(String(title ?? '')).length
  if (length <= 9) return 108
  if (length <= 13) return 94
  if (length <= 17) return 82
  return 74
}

const BASE_CSS = `
  *{box-sizing:border-box;-webkit-font-smoothing:antialiased}
  html,body{margin:0;width:${NOTE_SIZE.width}px;height:${NOTE_SIZE.height}px;overflow:hidden;background:${THEME.paper}}
  .page{position:relative;width:${NOTE_SIZE.width}px;height:${NOTE_SIZE.height}px;padding:76px 84px 66px;display:flex;flex-direction:column;overflow:hidden;color:${THEME.ink};
    font-family:"Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC","Source Han Sans SC",sans-serif}
  .grid{position:absolute;inset:0;pointer-events:none;
    background-image:linear-gradient(90deg,rgba(31,29,25,.045) 1px,transparent 1px),linear-gradient(rgba(31,29,25,.03) 1px,transparent 1px);
    background-size:84px 100%,100% 84px}
  .glow{position:absolute;inset:0;pointer-events:none;
    background:radial-gradient(760px 520px at 78% 4%,rgba(176,58,42,.10),transparent 62%),
               radial-gradient(680px 620px at 4% 96%,rgba(31,29,25,.06),transparent 60%)}
  .top{position:relative;display:flex;align-items:baseline;justify-content:space-between;font-size:21px;letter-spacing:.22em;color:${THEME.muted}}
  .brand{display:flex;align-items:center;gap:12px;font-weight:600;color:${THEME.ink}}
  .brand i{display:block;width:10px;height:10px;background:${THEME.accent}}
  .rule{position:relative;height:1px;background:${THEME.line};margin:26px 0 0}
  .foot{position:relative;margin-top:auto;display:flex;align-items:baseline;justify-content:space-between;font-size:20px;letter-spacing:.16em;color:${THEME.muted};padding-top:26px;border-top:1px solid ${THEME.line}}
  .foot b{font-family:Georgia,"Times New Roman",serif;font-size:24px;font-weight:600;letter-spacing:.06em;color:${THEME.ink}}
  .chips{display:flex;flex-wrap:wrap;gap:10px}
  .chip{font-size:19px;letter-spacing:.08em;color:${THEME.accent};border:1px solid rgba(176,58,42,.36);padding:7px 14px}
`

function shell({ body, extra = '' }) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>${BASE_CSS}${extra}</style></head>
<body><div class="page">
  <div class="grid"></div><div class="glow"></div>
  ${body}
</div></body></html>`
}

/** 封面：栏目标签 + 大标题 + 一句副标题 + 话题。 */
export function coverCard(note, { brand = '每日 AI 速览', date = new Date(), issue = '' } = {}) {
  const tags = (note.tags ?? []).slice(0, 4)
  const size = titleSize(note.title)
  // 封面只放前三个小标题：多了会挤，也不符合「一眼看完」的封面逻辑
  const headings = note.pages.map(page => page.heading).filter(heading => heading && heading !== note.title)
  // 「论文这边」这类过短的小标题放在看点里没有信息量，优先挑长一点的
  const highlights = [...headings.filter(heading => Array.from(heading).length >= 6), ...headings.filter(heading => Array.from(heading).length < 6)].slice(0, 3)
  const watermark = issue ? escapeHtml(issue) : ''
  const extra = `
    .cover-main{position:relative;margin-top:0;padding:186px 0 0;z-index:2}
    .kicker{position:relative;display:inline-flex;align-items:center;gap:14px;font-size:22px;letter-spacing:.2em;color:${THEME.accent}}
    .kicker:before{content:"";display:block;width:46px;height:2px;background:${THEME.accent}}
    .title{position:relative;margin:34px 0 0;font-size:${size}px;line-height:1.34;font-weight:800;letter-spacing:.01em;max-width:900px;text-wrap:balance}
    .subtitle{position:relative;margin:34px 0 0;font-size:31px;line-height:1.7;color:${THEME.muted};max-width:820px}
    .looks{position:relative;margin:88px 0 0;max-width:860px}
    .looks-head{display:flex;align-items:center;gap:16px;font-size:20px;letter-spacing:.22em;color:${THEME.muted}}
    .looks-head:after{content:"";flex:1;height:1px;background:${THEME.line}}
    .looks-row{display:flex;align-items:baseline;gap:22px;padding:22px 0 20px;border-bottom:1px solid rgba(31,29,25,.10)}
    .looks-row:last-child{border-bottom:0}
    .looks-row b{font-family:Georgia,"Times New Roman",serif;font-size:24px;font-weight:600;color:${THEME.accent};letter-spacing:.04em;min-width:42px}
    .looks-row span{font-size:27px;line-height:1.5;color:${THEME.body}}
    .wm{position:absolute;right:-10px;bottom:162px;z-index:0;font-family:Georgia,"Times New Roman",serif;font-size:248px;line-height:1;font-weight:700;color:rgba(176,58,42,.06);letter-spacing:-.04em}
    .cover-foot{position:relative;z-index:2;margin-top:auto;display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding-top:30px;border-top:1px solid ${THEME.line}}
    .hint{font-size:20px;letter-spacing:.16em;color:${THEME.muted};white-space:nowrap}
  `
  const body = `
  ${watermark ? `<div class="wm">${watermark}</div>` : ''}
  <div class="top"><div class="brand"><i></i>${escapeHtml(brand)}</div><div>${escapeHtml(dateLabel(date))}</div></div>
  <div class="rule"></div>
  <div class="cover-main">
    ${note.kicker ? `<div class="kicker">${escapeHtml(note.kicker)}</div>` : ''}
    <h1 class="title">${escapeHtml(note.title)}</h1>
    ${note.subtitle ? `<p class="subtitle">${inlineHtml(note.subtitle)}</p>` : ''}
    ${highlights.length ? `<div class="looks">
      <div class="looks-head">本期看点</div>
      ${highlights.map((line, i) => `<div class="looks-row"><b>${String(i + 1).padStart(2, '0')}</b><span>${escapeHtml(line)}</span></div>`).join('')}
    </div>` : ''}
  </div>
  <div class="cover-foot">
    <div class="chips">${tags.map(tag => `<span class="chip">#${escapeHtml(tag)}</span>`).join('')}</div>
    <div class="hint">左滑看正文</div>
  </div>`
  return shell({ body, extra })
}

/** 内页：小节号 + 小标题 + 正文，长文自动续页。 */
export function bodyCard(page, { index = 1, total = 1, brand = '每日 AI 速览', label = '' } = {}) {
  const extra = `
    .body-main{position:relative;z-index:2;flex:1;padding-top:104px}
    .tick{width:64px;height:4px;background:${THEME.accent}}
    .h2{position:relative;margin:32px 0 0;font-size:52px;line-height:1.36;font-weight:800;letter-spacing:.01em;max-width:900px;text-wrap:balance}
    .text{position:relative;margin:46px 0 0;font-size:37px;line-height:2;color:${THEME.body};max-width:902px;white-space:pre-wrap}
    .text strong{color:${THEME.ink};font-weight:700;box-shadow:inset 0 -.5em 0 rgba(176,58,42,.16)}
    .wm-page{position:absolute;right:-8px;bottom:120px;z-index:0;font-family:Georgia,"Times New Roman",serif;font-size:236px;line-height:1;font-weight:700;color:rgba(31,29,25,.05);letter-spacing:-.04em}
  `
  const head = page.heading ? `<h2 class="h2">${inlineHtml(page.heading)}</h2>` : ''
  const body = `
  <div class="top"><div class="brand"><i></i>${escapeHtml(brand)}</div><div>${escapeHtml(label || String(index).padStart(2, '0'))}</div></div>
  <div class="rule"></div>
  <div class="wm-page">${escapeHtml(label || String(index).padStart(2, '0'))}</div>
  <div class="body-main">
    <div class="tick"></div>
    ${head}
    <p class="text">${inlineHtml(page.body)}</p>
  </div>
  <div class="foot"><span><b>${String(index).padStart(2, '0')}</b> / ${String(total).padStart(2, '0')}</span><span>${escapeHtml(brand)}</span></div>`
  return shell({ body, extra })
}

/** 尾页：一句话总结 + 话题 + 关注引导。 */
/** 尾页的结语：优先用 ending，其次从正文首段里摘第一句，并去掉「小标题：」这种前缀。 */
export function endingOf(note) {
  const raw = String(note.ending || note.desc || '').trim()
  // 只剥「小标题：」这种前缀；句子里的冒号（含逗号）要保留
  const first = raw.split(/\n{2,}/)[0].replace(/^[^：:，,\n]{2,12}[：:]\s*/, '')
  const sentence = (first.match(/^[^。！？]*[。！？]/) ?? [first])[0]
  return clip(sentence, 74)
}

export function endCard(note, { brand = '每日 AI 速览', total = 1 } = {}) {
  const summary = endingOf(note)
  const extra = `
    .end-main{position:relative;margin:auto 0;padding:40px 0}
    .end-mark{width:64px;height:4px;background:${THEME.accent}}
    .h2{position:relative;margin:34px 0 0;font-size:62px;line-height:1.34;font-weight:800;text-wrap:balance}
    .summary{position:relative;margin:40px 0 0;font-size:33px;line-height:1.95;color:${THEME.body};max-width:860px}
    .tags{position:relative;margin:44px 0 0}
    .follow{position:relative;margin:56px 0 0;font-size:24px;letter-spacing:.1em;color:${THEME.muted}}
    .follow em{font-style:normal;color:${THEME.accent};font-weight:600}
  `
  const body = `
  <div class="top"><div class="brand"><i></i>${escapeHtml(brand)}</div><div>${String(total).padStart(2, '0')}</div></div>
  <div class="rule"></div>
  <div class="end-main">
    <div class="end-mark"></div>
    <h2 class="h2">今天这些事<br>值得三分钟</h2>
    ${summary ? `<p class="summary">${escapeHtml(summary)}</p>` : ''}
    <div class="chips tags">${(note.tags ?? []).map(tag => `<span class="chip">#${escapeHtml(tag)}</span>`).join('')}</div>
    <p class="follow">关注我，<em>每天一篇 AI 速览</em></p>
  </div>
  <div class="foot"><span><b>${String(total).padStart(2, '0')}</b> / ${String(total).padStart(2, '0')}</span><span>${escapeHtml(brand)}</span></div>`
  return shell({ body, extra })
}

/**
 * 把一份图文排成卡片序列：封面、内页（可能带「（续）」）、尾页。
 * @returns {Array<{kind: 'cover'|'body'|'end', html: string, name: string}>}
 */
export function cardList(note, { brand = '每日 AI 速览', date = new Date(), issue = '' } = {}) {
  const total = note.pages.length + 2
  const cards = [{ kind: 'cover', html: coverCard(note, { brand, date, issue }), name: '01-cover' }]
  note.pages.forEach((page, i) => {
    cards.push({
      kind: 'body',
      html: bodyCard(page, { index: i + 2, total, brand, label: note.pages[i].label ?? '' }),
      name: `${String(i + 2).padStart(2, '0')}-page`,
    })
  })
  cards.push({ kind: 'end', html: endCard(note, { brand, total }), name: `${String(total).padStart(2, '0')}-end` })
  return cards
}

/**
 * 渲染整份图文，返回写出来的 PNG 路径（顺序就是发布顺序）。
 * @param {object} options
 * @param {object} options.note - normalizeNote 的结果。
 * @param {string} options.outDir - 输出目录。
 * @param {Function} [options.render] - 截图实现，默认用无头浏览器。
 * @param {string} [options.browser]
 * @param {AbortSignal} [options.signal]
 */
export async function renderNoteCards({ note, outDir, render, browser, signal, brand = '每日 AI 速览', date = new Date(), issue = '', makeDir, writePng }) {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const make = makeDir ?? (dir => mkdir(dir, { recursive: true }))
  const write = writePng ?? (async (file, buffer) => writeFile(file, buffer))
  const draw = render ?? (await import('../web-image.js')).renderHtml
  await make(outDir)
  const files = []
  for (const card of cardList(note, { brand, date, issue })) {
    const shot = await draw(card.html, { width: NOTE_SIZE.width, height: NOTE_SIZE.height, browser, signal })
    const file = join(outDir, `${card.name}.png`)
    await write(file, shot.buffer ?? shot)
    files.push(file)
  }
  return { dir: outDir, files }
}
