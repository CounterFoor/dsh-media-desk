// 小红书图文的结构层：把一段长文变成「封面 + 若干内页 + 尾页」。
// 只做数据整形和分页，不碰渲染，也不碰发布，方便单独测。

export const TITLE_MAX = 20
export const DESC_MAX = 900
export const BODY_MAX = 170
export const BODY_MIN = 24
export const HEADING_MAX = 30
export const PAGES_MAX = 16
export const TAGS_MAX = 8
export const TAG_MAX = 12
export const SOURCE_MAX = 60
// 小红书的常规话题盘：正文里没写标签时兜底，别让笔记裸奔
export const DEFAULT_TAGS = ['AI', '人工智能', '大模型', '科技资讯']

const SENTENCE = /[^。！？!?；;\n]+[。！？!?；;]?/g
// 每条结论的出处：`来源：xxx` / `出处：xxx` / `〔来源：xxx〕` / `Source: xxx`
const SOURCE_LINE = /^(?:来源|出处|参考|source|refs?)\s*[:：]\s*(.+)$/i
// 正文末尾的标签行：`#标签：AI 大模型 多模态` 或 `标签：AI, 大模型`
const TAGS_LINE = /^#?\s*(?:标签|话题|tags?)\s*[:：]\s*(.+)$/i
const NUMBERS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟']
// Markdown 里最常见的几种「小标题」写法：## 标题、【标题】、**标题**、一、标题、1. 标题
const HEADING = /^(?:#{1,4}\s+|【[^】]+】$|\*\*[^*]+\*\*$|[一二三四五六七八九十]+[、.]\s*|\d{1,2}[.、)]\s*)/

function plainLine(line) {
  return String(line ?? '')
    .replace(/^#{1,4}\s+/, '')
    .replace(/^[-*·]\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\d{1,2}[.、)]\s*/, '')
    .replace(/^[一二三四五六七八九十]+[、.]\s*/, '')
    .trim()
}

/** 按字素截断（中文按字，emoji 不会被劈开），超出时带省略号。 */
export function clip(text, max) {
  // 只去首尾空白，保留段落换行：小红书正文的段落分隔要靠它
  const chars = Array.from(String(text ?? '').trim())
  if (!chars.length) return ''
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join('')}…` : chars.join('')
}

/** 硬切：不看语义，只保证每段不超过 max。 */
function hardSplit(text, max) {
  const chars = Array.from(text)
  const chunks = []
  for (let i = 0; i < chars.length; i += max) chunks.push(chars.slice(i, i + max).join(''))
  return chunks
}

/**
 * 把正文切成若干页能放下的段：优先在句号/分号处断开，实在断不开才硬切。
 * @param {string} text
 * @param {number} [max]
 * @returns {string[]}
 */
export function splitBody(text, max = BODY_MAX) {
  const clean = String(text ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim()
  if (!clean) return []
  const sentences = (clean.match(SENTENCE) ?? [clean]).map(line => line.trim()).filter(Boolean)
  const chunks = []
  let current = ''
  for (const sentence of sentences) {
    const piece = Array.from(sentence).length > max ? sentence : sentence
    if (!current) {
      current = piece
      continue
    }
    if (Array.from(current + piece).length <= max) current += piece
    else {
      chunks.push(current)
      current = piece
    }
  }
  if (current) chunks.push(current)
  return chunks.flatMap(chunk => (Array.from(chunk).length > max ? hardSplit(chunk, max) : [chunk]))
    .map(chunk => chunk.trim())
    .filter(Boolean)
}


/** 前后都是空行的短行，也当小标题：这是人写纯文本最自然的层级写法。 */
function standaloneLine(lines, index) {
  const line = lines[index].trim()
  if (!line || Array.from(line).length > 24) return false
  if (/[。！？!?；;，,、]$/.test(line)) return false
  if (/^[-*·>#|]/.test(line)) return false
  const before = index === 0 ? '' : lines[index - 1].trim()
  const after = index === lines.length - 1 ? '' : lines[index + 1].trim()
  return before === '' && (after === '' || index === lines.length - 1)
}

/** 一段话能不能当小标题：短、不以句号结尾、不带列表符号。 */
function looksLikeHeading(line) {
  const clean = String(line ?? '').trim()
  if (!clean || clean.length > HEADING_MAX) return false
  if (!HEADING.test(clean)) return false
  return !/[。！？]$/.test(plainLine(clean))
}

/**
 * 从一段没有结构的纯文本里拆出小标题和正文。
 * 先按「小标题行」切段，没有小标题就按段落切，再按句子长度分页。
 */
export function noteFromText(text, { kicker = '', subtitle = '' } = {}) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n')
  const sections = []
  const tags = []
  let heading = ''
  let body = []
  let source = ''
  const flush = () => {
    const joined = body.join('\n').trim()
    if (heading || joined) sections.push({ heading, body: joined, source })
    heading = ''
    body = []
    source = ''
  }
  for (let i = 0; i < lines.length; i += 1) {
    const clean = lines[i].trim()
    if (!clean) {
      if (body.length) body.push('')
      continue
    }
    if (looksLikeHeading(clean) || standaloneLine(lines, i)) {
      flush()
      heading = plainLine(clean)
      continue
    }
    const tagLine = clean.match(TAGS_LINE)
    if (tagLine) {
      tags.push(...tagLine[1].split(/[\s,，、#]+/).filter(Boolean))
      continue
    }
    // 出处行允许整行包一层 〔〕（）；只有整行都被包住时才剥壳，括号属于出处本身时保留
    const wrapped = clean.match(/^[〔(（\[]\s*([\s\S]*?)\s*[〕)）\]]$/)
    const bare = wrapped ? wrapped[1] : clean
    const fromLine = bare.match(SOURCE_LINE)
    if (fromLine) {
      source = clip(fromLine[1].replace(/[。；;]+$/, '').trim(), SOURCE_MAX)
      continue
    }
    body.push(plainLine(clean))
  }
  flush()
  const pages = []
  for (const section of sections) {
    const parts = splitBody(section.body)
    if (!parts.length) continue
    pages.push({ heading: clip(section.heading, HEADING_MAX), body: parts[0] })
    for (const part of parts.slice(1)) pages.push({ heading: section.heading ? `${clip(section.heading, HEADING_MAX - 3)}（续）` : '', body: part })
    // 出处挂在这一段的最后一页：分页后重复出现会显得啰嗦
    if (section.source) pages[pages.length - 1].source = section.source
  }
  const first = pages[0]
  // 第一段常常只有一个大标题（没正文），它就是这篇的标题；没有就用第一页的小标题
  const docTitle = sections.find(section => section.heading && !section.body)?.heading
  const titleSource = docTitle || first?.heading || first?.body || String(text ?? '')
  return {
    title: clip(titleSource, TITLE_MAX),
    kicker,
    subtitle: clip(subtitle, 46),
    pages: pages.slice(0, PAGES_MAX),
    tags,
  }
}

/**
 * 校验并补全一份图文。
 * @param {object} input - 至少要有一个 pages 数组，或一段 text。
 * @returns {{title: string, kicker: string, subtitle: string, pages: Array<{heading: string, body: string}>, desc: string, tags: string[], warnings: string[]}}
 */
export function normalizeNote(input = {}) {
  const warnings = []
  const source = input.pages?.length ? input : noteFromText(input.text ?? '', { kicker: input.kicker, subtitle: input.subtitle })
  const pages = []
  for (const page of Array.isArray(source.pages) ? source.pages : []) {
    const heading = clip(page?.heading ?? '', HEADING_MAX)
    const body = String(page?.body ?? '').trim()
    const noteSource = clip(page?.source ?? '', SOURCE_MAX)
    const parts = splitBody(body)
    if (!parts.length) continue
    pages.push({ heading, body: parts[0] })
    for (const part of parts.slice(1)) pages.push({ heading: heading ? `${clip(heading, HEADING_MAX - 3)}（续）` : '', body: part })
    if (noteSource) pages[pages.length - 1].source = noteSource
  }
  if (!pages.length) throw new Error('图文里没有任何正文，先给 pages 或 text')
  if (pages.length > PAGES_MAX) warnings.push(`内页超过 ${PAGES_MAX} 页，只保留前 ${PAGES_MAX} 页`)
  // 显式给的标题/话题优先；只有没给时才用从正文里猜出来的
  const title = clip(input.title || source.title || '', TITLE_MAX)
  if (!title) throw new Error('标题不能为空')
  // 小红书正文按「1. 小标题 / 正文」排，读起来比「标题：正文」堆叠更顺
  const listDesc = pages
    .map((page, i) => [
      page.heading ? `${NUMBERS[i] ?? `${i + 1}.`} ${page.heading}` : '',
      page.body,
      page.source ? `📎 来源：${page.source}` : '',
    ].filter(Boolean).join('\n'))
    .join('\n\n')
  const desc = clip(input.desc || listDesc, DESC_MAX)
  const rawTags = Array.isArray(input.tags) && input.tags.length ? input.tags : (Array.isArray(source.tags) ? source.tags : [])
  const tags = [...new Set(rawTags.map(tag => clip(String(tag ?? '').replace(/^#+/, ''), TAG_MAX)).filter(Boolean))].slice(0, TAGS_MAX)
  return {
    title,
    kicker: clip(input.kicker || source.kicker || '', 40),
    subtitle: clip(input.subtitle || source.subtitle || '', 46),
    pages: pages.slice(0, PAGES_MAX),
    desc,
    tags,
    // 尾页结语：卡片用，不进小红书正文
    ending: clip(input.ending || source.ending || '', 120),
    warnings,
  }
}

/** 小红书发布用的字段：标题 + 正文（话题拼在最后）。 */
export function notePayload(note) {
  const tags = note.tags ?? []
  const body = String(note.desc ?? '').trim()
  const hashtags = tags.map(tag => `#${tag}`).join(' ')
  const desc = clip([body, hashtags].filter(Boolean).join('\n\n'), DESC_MAX + 100)
  return { mode: 'note', title: note.title, desc, tags }
}
