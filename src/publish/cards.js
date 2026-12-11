// 小红书图文的渲染层：把一页数据拼成 1080×1440 的 HTML，再用无头浏览器截成 PNG。
// 全部是纯 CSS 排版，不依赖生图模型，所以每次出的图都一样，也不会排版跑偏。
//
// 模板：journal（期刊米白）/ tech（暗色科技）/ note（手帐便签）/ bold（大字报）。
// 换模板只换配色、网格、数字字体和几处装饰，版式骨架不变，所以正文永远读得清。

import { clip } from './note.js'

export const NOTE_SIZE = { width: 1080, height: 1440 }

export const TEMPLATES = ['journal', 'tech', 'note', 'bold']

const PALETTES = {
  journal: {
    label: '期刊米白',
    paper: '#F6F3EC', ink: '#1F1D19', body: '#3B372E', muted: '#7C7466', accent: '#B03A2A',
    line: 'rgba(31,29,25,.16)', soft: 'rgba(176,58,42,.12)', grid: 'lines', numbers: 'Georgia,"Times New Roman",serif',
    weight: 800, bold: 800, marker: 'rgba(176,58,42,.16)', watermark: 'plain', glow: true, tape: false,
  },
  tech: {
    label: '暗色科技',
    paper: '#0E1116', ink: '#E9EFF5', body: '#D2DAE3', muted: '#8794A2', accent: '#5EEAD4',
    line: 'rgba(233,239,245,.14)', soft: 'rgba(94,234,212,.14)', grid: 'dots', numbers: 'ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace',
    weight: 700, bold: 700, marker: 'rgba(94,234,212,.18)', watermark: 'stroke', glow: true, tape: false,
  },
  note: {
    label: '手帐便签',
    paper: '#FBF5E4', ink: '#2A2723', body: '#453F35', muted: '#8A7F6B', accent: '#D8553A',
    line: 'rgba(42,39,35,.18)', soft: 'rgba(216,85,58,.14)', grid: 'ruled', numbers: 'Georgia,"Times New Roman",serif',
    weight: 800, bold: 800, marker: 'rgba(246,201,86,.7)', watermark: 'none', glow: false, tape: true,
  },
  bold: {
    label: '大字报红黑',
    paper: '#F4EEE3', ink: '#14110D', body: '#322C24', muted: '#6E6455', accent: '#E23A1E',
    line: 'rgba(20,17,13,.2)', soft: 'rgba(226,58,30,.16)', grid: 'none', numbers: 'Georgia,"Times New Roman",serif',
    weight: 900, bold: 900, marker: 'rgba(226,58,30,.2)', watermark: 'block', glow: false, tape: false,
  },
}

export function palette(template) {
  return PALETTES[template] ?? PALETTES.journal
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

function titleSize(title, theme) {
  const length = Array.from(String(title ?? '')).length
  // 大字报模板吃更大的字，标题短时可以顶到 128px
  const cap = theme.weight >= 900 ? 128 : 108
  if (length <= 9) return cap
  if (length <= 13) return Math.round(cap * 0.87)
  if (length <= 17) return Math.round(cap * 0.76)
  return Math.round(cap * 0.68)
}

/** 网格：不同模板的底纹不一样（横线 / 点阵 / 格子 / 无）。 */
function gridCss(theme) {
  if (theme.grid === 'dots') {
    return `.grid{position:absolute;inset:0;pointer-events:none;
      background-image:radial-gradient(rgba(233,239,245,.10) 1.2px,transparent 1.2px);
      background-size:30px 30px}`
  }
  if (theme.grid === 'ruled') {
    return `.grid{position:absolute;inset:0;pointer-events:none;
      background-image:linear-gradient(rgba(42,39,35,.10) 1px,transparent 1px);
      background-size:100% 62px}
    .grid:after{content:"";position:absolute;top:0;bottom:0;left:120px;width:1px;background:rgba(216,85,58,.22)}`
  }
  if (theme.grid === 'none') return `.grid{display:none}`
  return `.grid{position:absolute;inset:0;pointer-events:none;
    background-image:linear-gradient(90deg,${theme.line.replace(/[\d.]+\)$/, '.05)')} 1px,transparent 1px),
      linear-gradient(${theme.line.replace(/[\d.]+\)$/, '.04)')} 1px,transparent 1px);
    background-size:84px 100%,100% 84px}`
}

function baseCss(theme) {
  return `
  *{box-sizing:border-box;-webkit-font-smoothing:antialiased}
  html,body{margin:0;width:${NOTE_SIZE.width}px;height:${NOTE_SIZE.height}px;overflow:hidden;background:${theme.paper}}
  .page{position:relative;width:${NOTE_SIZE.width}px;height:${NOTE_SIZE.height}px;padding:76px 84px 66px;display:flex;flex-direction:column;overflow:hidden;color:${theme.ink};
    font-family:"Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC","Source Han Sans SC",sans-serif}
  ${gridCss(theme)}
  .glow{position:absolute;inset:0;pointer-events:none;${theme.glow
    ? `background:radial-gradient(760px 520px at 78% 4%,${theme.soft},transparent 62%),radial-gradient(680px 620px at 4% 96%,${theme.line},transparent 60%)`
    : 'display:none'}}
  .top{position:relative;display:flex;align-items:baseline;justify-content:space-between;font-size:21px;letter-spacing:.22em;color:${theme.muted}}
  .brand{display:flex;align-items:center;gap:12px;font-weight:600;color:${theme.ink}}
  .brand i{display:block;width:10px;height:10px;background:${theme.accent}}
  .rule{position:relative;height:1px;background:${theme.line};margin:26px 0 0}
  .foot{position:relative;margin-top:auto;display:flex;align-items:baseline;justify-content:space-between;font-size:20px;letter-spacing:.16em;color:${theme.muted};padding-top:26px;border-top:1px solid ${theme.line}}
  .foot b{font-family:${theme.numbers};font-size:24px;font-weight:600;letter-spacing:.06em;color:${theme.ink}}
  .chips{display:flex;flex-wrap:wrap;gap:10px}
  .chip{font-size:19px;letter-spacing:.08em;color:${theme.accent};border:1px solid ${theme.soft};padding:7px 14px}
`
}

function shell({ body, extra = '', theme }) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>${baseCss(theme)}${extra}</style></head>
<body><div class="page">
  <div class="grid"></div><div class="glow"></div>
  ${body}
</div></body></html>`
}

/** 封面装饰：手帐贴一条胶带，大字报压一块色块，其余不加。 */
function coverDecor(theme) {
  if (theme.tape) return `<div class="tape"></div>`
  if (theme.weight >= 900) return `<div class="slab"></div>`
  return ''
}

function coverExtra(theme, size) {
  const wm = {
    plain: `.wm{position:absolute;right:-10px;bottom:162px;z-index:0;font-family:${theme.numbers};font-size:248px;line-height:1;font-weight:700;color:${theme.soft.replace(/[\d.]+\)$/, '.06)')};letter-spacing:-.04em}`,
    stroke: `.wm{position:absolute;right:-6px;bottom:150px;z-index:0;font-family:${theme.numbers};font-size:230px;line-height:1;font-weight:700;color:transparent;-webkit-text-stroke:2px ${theme.accent};opacity:.22;letter-spacing:-.02em}`,
    none: `.wm{display:none}`,
    block: `.wm{position:absolute;right:-70px;bottom:96px;z-index:0;font-family:${theme.numbers};font-size:300px;line-height:1;font-weight:700;color:${theme.accent};opacity:.12;letter-spacing:-.06em}`,
  }[theme.watermark]
  const tape = theme.tape
    ? `.tape{position:absolute;top:18px;right:64px;width:176px;height:40px;background:rgba(246,201,86,.6);transform:rotate(4deg);box-shadow:0 2px 6px rgba(42,39,35,.12)}
    .title:after{content:"";display:block;width:${Math.round(72 + 12 * 2)}%;height:3px;margin-top:18px;background:repeating-linear-gradient(90deg,${theme.accent} 0 14px,transparent 14px 24px);opacity:.55}`
    : ''
  const slab = theme.weight >= 900
    ? `.slab{position:absolute;left:0;top:0;width:100%;height:14px;background:${theme.accent}}
      .title:after{content:"";display:block;width:180px;height:12px;margin-top:26px;background:${theme.accent}}
      .looks-head{background:${theme.accent};color:#fff;padding:8px 14px;letter-spacing:.18em}
      .looks-head:after{background:transparent}
      .looks{margin-top:64px}
      .cover-foot .chip{background:${theme.accent};border-color:${theme.accent};color:#fff}`
    : ''
  return `
    .cover-main{position:relative;margin-top:0;padding:${theme.weight >= 900 ? '150' : '186'}px 0 0;z-index:2}
    .kicker{position:relative;display:inline-flex;align-items:center;gap:14px;font-size:22px;letter-spacing:.2em;color:${theme.accent};
      ${theme.weight >= 900 ? `background:${theme.accent};color:#fff;padding:10px 18px;letter-spacing:.14em` : ''}}
    ${theme.weight >= 900 ? '' : `.kicker:before{content:"";display:block;width:46px;height:2px;background:${theme.accent}}`}
    .title{position:relative;margin:34px 0 0;font-size:${size}px;line-height:1.32;font-weight:${theme.weight};letter-spacing:.01em;max-width:920px;text-wrap:balance}
    .subtitle{position:relative;margin:34px 0 0;font-size:31px;line-height:1.7;color:${theme.muted};max-width:820px}
    .looks{position:relative;margin:76px 0 0;max-width:880px}
    .looks-head{display:flex;align-items:center;gap:16px;font-size:20px;letter-spacing:.22em;color:${theme.muted}}
    .looks-head:after{content:"";flex:1;height:1px;background:${theme.line}}
    .looks-row{display:flex;align-items:baseline;gap:22px;padding:22px 0 20px;border-bottom:1px solid ${theme.line}}
    .looks-row:last-child{border-bottom:0}
    .looks-row b{font-family:${theme.numbers};font-size:24px;font-weight:600;color:${theme.accent};letter-spacing:.04em;min-width:42px}
    .looks-row span{font-size:27px;line-height:1.5;color:${theme.body}}
    ${wm}
    ${tape}
    ${slab}
    .cover-foot{position:relative;z-index:2;margin-top:auto;display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding-top:30px;border-top:1px solid ${theme.line}}
    .hint{font-size:20px;letter-spacing:.16em;color:${theme.muted};white-space:nowrap}
    ${theme.tape ? `.chip{background:${theme.marker};border-color:transparent;color:${theme.ink}}` : ''}
  `
}

/** 封面：栏目标签 + 大标题 + 一句副标题 + 话题。 */
export function coverCard(note, { brand = '每日 AI 速览', date = new Date(), issue = '', template = 'journal' } = {}) {
  const theme = palette(template)
  const tags = (note.tags ?? []).slice(0, 4)
  const size = titleSize(note.title, theme)
  // 封面只放前三个小标题：多了会挤，也不符合「一眼看完」的封面逻辑
  const headings = note.pages.map(page => page.heading).filter(heading => heading && heading !== note.title)
  // 「论文这边」这类过短的小标题放在看点里没有信息量，优先挑长一点的
  const highlights = [...headings.filter(heading => Array.from(heading).length >= 6), ...headings.filter(heading => Array.from(heading).length < 6)].slice(0, 3)
  const watermark = issue ? escapeHtml(issue) : ''
  const extra = coverExtra(theme, size)
  const body = `
  ${watermark ? `<div class="wm">${watermark}</div>` : ''}
  ${coverDecor(theme)}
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
  return shell({ body, extra, theme })
}

/** 内页：小节号 + 小标题 + 正文，长文自动续页。 */
export function bodyCard(page, { index = 1, total = 1, brand = '每日 AI 速览', label = '', template = 'journal' } = {}) {
  const theme = palette(template)
  // 每日汇总的文一般 40–70 字：短文案放大一档，版面才不会下半页全空
  const length = Array.from(String(page.body ?? '')).length
  const textSize = length <= 70 ? 46 : length <= 120 ? 40 : 36
  const extra = `
    .body-main{position:relative;z-index:2;flex:1;display:flex;flex-direction:column;justify-content:center;padding:40px 0 30px}
    .tick{width:${theme.weight >= 900 ? 96 : 64}px;height:${theme.weight >= 900 ? 8 : 4}px;background:${theme.accent}}
    .h2{position:relative;margin:32px 0 0;font-size:${theme.weight >= 900 ? 60 : 52}px;line-height:1.36;font-weight:${theme.weight};letter-spacing:.01em;max-width:920px;text-wrap:balance}
    ${theme.tape ? `.h2{display:inline;background:linear-gradient(transparent 62%,${theme.marker} 62%,${theme.marker} 92%,transparent 92%)}` : ''}
    ${theme.weight >= 900 ? `.h2:after{content:"";display:block;width:120px;height:10px;margin-top:20px;background:${theme.accent}}` : ''}
    .text{position:relative;margin:46px 0 0;font-size:${textSize}px;line-height:1.98;color:${theme.body};max-width:902px;white-space:pre-wrap}
    .text strong{color:${theme.ink};font-weight:700;box-shadow:inset 0 -.5em 0 ${theme.marker}}
    .src{position:relative;margin:54px 0 0;padding-top:20px;max-width:884px;border-top:1px solid ${theme.line};
      font-size:21px;line-height:1.7;color:${theme.muted};white-space:pre-wrap}
    .src b{display:inline-block;margin-right:12px;padding:2px 12px;border:1px solid ${theme.accent};color:${theme.accent};
      font-size:19px;font-weight:400;letter-spacing:.08em;vertical-align:2px}
    .wm-page{position:absolute;right:-8px;bottom:120px;z-index:0;font-family:${theme.numbers};font-size:236px;line-height:1;font-weight:700;
      color:${theme.watermark === 'none' ? 'transparent' : theme.line};letter-spacing:-.04em;
      ${theme.watermark === 'stroke' ? `-webkit-text-stroke:2px ${theme.accent};opacity:.2` : ''}}
    ${theme.watermark === 'block' ? `.wm-page{color:${theme.accent};opacity:.10}` : ''}
    ${theme.tape ? `.page:before{content:"";position:absolute;left:0;top:0;width:100%;height:10px;background:${theme.accent};opacity:.5}` : ''}
  `
  const head = page.heading ? `<h2 class="h2">${inlineHtml(page.heading)}</h2>` : ''
  // 每条结论都要能追溯：论文名/官方博客/产品公告，写在这一页正文下方
  const src = page.source ? `<div class="src"><b>来源</b>${inlineHtml(page.source)}</div>` : ''
  const body = `
  <div class="top"><div class="brand"><i></i>${escapeHtml(brand)}</div><div>${escapeHtml(label || String(index).padStart(2, '0'))}</div></div>
  <div class="rule"></div>
  <div class="wm-page">${escapeHtml(label || String(index).padStart(2, '0'))}</div>
  <div class="body-main">
    <div class="tick"></div>
    ${head}
    <p class="text">${inlineHtml(page.body)}</p>
    ${src}
  </div>
  <div class="foot"><span><b>${String(index).padStart(2, '0')}</b> / ${String(total).padStart(2, '0')}</span><span>${escapeHtml(brand)}</span></div>`
  return shell({ body, extra, theme })
}

/** 尾页的结语：优先用 ending，其次从正文首段里摘第一句，并去掉「小标题：」这种前缀。 */
export function endingOf(note) {
  const raw = String(note.ending || note.desc || '').trim()
  // 只剥「小标题：」这种前缀；句子里的冒号（含逗号）要保留
  const first = raw.split(/\n{2,}/)[0].replace(/^[^：:，,\n]{2,12}[：:]\s*/, '')
  const sentence = (first.match(/^[^。！？]*[。！？]/) ?? [first])[0]
  return clip(sentence, 74)
}

/** 尾页：一句话总结 + 话题 + 关注引导。 */
export function endCard(note, { brand = '每日 AI 速览', total = 1, template = 'journal' } = {}) {
  const theme = palette(template)
  // 有显式结语就用结语；没有时不要随便抓某一条的正文（会显得像漏了一条），给一句概括性的收束
  const summary = note.ending ? endingOf(note) : note.pages?.length ? `今天这 ${note.pages.length} 件事，都值得记住。` : ''
  const extra = `
    .end-main{position:relative;margin:auto 0;padding:40px 0}
    .end-mark{width:64px;height:4px;background:${theme.accent}}
    .h2{position:relative;margin:34px 0 0;font-size:62px;line-height:1.34;font-weight:${theme.weight};text-wrap:balance}
    .summary{position:relative;margin:40px 0 0;font-size:33px;line-height:1.95;color:${theme.body};max-width:860px}
    .tags{position:relative;margin:44px 0 0}
    .follow{position:relative;margin:56px 0 0;font-size:24px;letter-spacing:.1em;color:${theme.muted}}
    .follow em{font-style:normal;color:${theme.accent};font-weight:600}
    ${theme.weight >= 900 ? `.h2{font-size:70px}` : ''}
    ${theme.tape ? `.chip{background:${theme.marker};border-color:transparent;color:${theme.ink}}` : ''}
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
  return shell({ body, extra, theme })
}

/**
 * 把一份图文排成卡片序列：封面、内页（可能带「（续）」）、尾页。
 * @returns {Array<{kind: 'cover'|'body'|'end', html: string, name: string}>}
 */
export function cardList(note, { brand = '每日 AI 速览', date = new Date(), issue = '', template = 'journal' } = {}) {
  const total = note.pages.length + 2
  const cards = [{ kind: 'cover', html: coverCard(note, { brand, date, issue, template }), name: '01-cover' }]
  note.pages.forEach((page, i) => {
    cards.push({
      kind: 'body',
      html: bodyCard(page, { index: i + 2, total, brand, label: note.pages[i].label ?? '', template }),
      name: `${String(i + 2).padStart(2, '0')}-page`,
    })
  })
  cards.push({ kind: 'end', html: endCard(note, { brand, total, template }), name: `${String(total).padStart(2, '0')}-end` })
  return cards
}

/**
 * 渲染整份图文，返回写出来的 PNG 路径（顺序就是发布顺序）。
 * @param {object} options
 * @param {object} options.note - normalizeNote 的结果。
 * @param {string} options.outDir - 输出目录。
 * @param {string} [options.template] - journal / tech / note / bold。
 * @param {Function} [options.render] - 截图实现，默认用无头浏览器。
 * @param {string} [options.browser]
 * @param {AbortSignal} [options.signal]
 */
export async function renderNoteCards({ note, outDir, render, browser, signal, brand = '每日 AI 速览', date = new Date(), issue = '', template = 'journal', makeDir, writePng }) {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const make = makeDir ?? (dir => mkdir(dir, { recursive: true }))
  const write = writePng ?? (async (file, buffer) => writeFile(file, buffer))
  const draw = render ?? (await import('../web-image.js')).renderHtml
  await make(outDir)
  const files = []
  for (const card of cardList(note, { brand, date, issue, template })) {
    const shot = await draw(card.html, { width: NOTE_SIZE.width, height: NOTE_SIZE.height, browser, signal })
    const file = join(outDir, `${card.name}.png`)
    await write(file, shot.buffer ?? shot)
    files.push(file)
  }
  return { dir: outDir, files }
}
