// 统一内容模型（UCM）：工作台里的长文章、视频、图文先归一成同一种结构，
// 再按各平台的字数、图片数、HTML 规范渲染成可以直接发布的内容。
// 这一层是纯函数，不碰文件系统，方便单独测试和预览。

/** 平台能力表。content 是这个平台能接的内容类型，transport 是默认的推送方式。 */
export const PLATFORMS = {
  wechat: {
    id: 'wechat', name: '微信公众号', short: '公众号', content: ['article'],
    transport: 'api', auth: 'appid',
    home: 'https://mp.weixin.qq.com/',
    note: '公众号有官方接口，授权后可以直接建草稿并提交发布。',
  },
  zhihu: {
    id: 'zhihu', name: '知乎', short: '知乎', content: ['article'],
    transport: 'browser', auth: 'cookie',
    home: 'https://zhuanlan.zhihu.com/write',
    note: '知乎没有开放发布接口，用本机浏览器助手填入编辑器。',
  },
  xhs: {
    id: 'xhs', name: '小红书', short: '小红书', content: ['note', 'video'],
    transport: 'browser', auth: 'cookie',
    home: 'https://creator.xiaohongshu.com/publish/publish',
    note: '小红书没有开放发布接口，用本机浏览器助手填入创作服务平台。',
  },
  douyin: {
    id: 'douyin', name: '抖音', short: '抖音', content: ['video'],
    transport: 'browser', auth: 'cookie',
    home: 'https://creator.douyin.com/creator-micro/content/upload',
    note: '抖音没有面向个人的开放发布接口，用本机浏览器助手填入创作者中心。',
  },
  bilibili: {
    id: 'bilibili', name: '哔哩哔哩', short: 'B站', content: ['video'],
    transport: 'api', auth: 'cookie',
    home: 'https://member.bilibili.com/platform/upload/video/frame',
    note: 'B站用网页投稿接口上传视频并提交审核。',
  },
}

export const PLATFORM_IDS = Object.keys(PLATFORMS)

/** 各平台的硬限制。超限时要么自动截断（并给出提醒），要么拒绝发布。 */
export const LIMITS = {
  wechat: { title: 64, author: 16, digest: 120, html: 20000, images: 100 },
  zhihu: { title: 100, topics: 3 },
  xhs: { title: 20, desc: 1000, images: 18 },
  douyin: { title: 1000, desc: 1000 },
  bilibili: { title: 80, desc: 2000, tags: 10, tagLength: 20, cover: true },
}

const ALLOWED_URL = /^(https?:|data:image\/|media-desk\/)/i
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)(\?|$)/i

/** 工作台里视频与图片都放在 media 里，用 item.kind、media.kind 或扩展名判断。 */
export function isVideoMedia(media, item) {
  if (!media || !media.src) return false
  return media.kind === 'video' || item?.kind === 'video' || VIDEO_EXT.test(String(media.src))
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeUrl(url) {
  const text = String(url ?? '').trim()
  return ALLOWED_URL.test(text) || /^[a-z0-9][\w./-]*$/i.test(text) ? text : ''
}

/** 按字符（而不是 UTF-16 码元）截断，避免把 emoji 劈成两半。 */
export function clip(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  const chars = Array.from(value)
  if (chars.length <= max) return value
  return `${chars.slice(0, Math.max(1, max - 1)).join('')}…`
}

/** 行内 Markdown → HTML。先转义，再放行链接、粗体、斜体、行内代码。 */
export function inlineHtml(text) {
  const codes = []
  let out = escapeHtml(text)
  out = out.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code)
    return `\u0000${codes.length - 1}\u0000`
  })
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, alt, src) => {
    const url = safeUrl(src.replace(/&amp;/g, '&'))
    return url ? `<img src="${escapeHtml(url)}" alt="${alt}" style="max-width:100%;height:auto;border-radius:6px;">` : alt
  })
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, label, href) => {
    const url = safeUrl(href.replace(/&amp;/g, '&'))
    return url ? `<a href="${escapeHtml(url)}" style="color:#576b95;text-decoration:none;">${label}</a>` : label
  })
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  out = out.replace(/\n/g, '<br>')
  out = out.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code style="padding:2px 5px;border-radius:4px;background:#f2f3f5;font-size:14px;">${escapeHtml(codes[Number(index)])}</code>`)
  return out
}

const BLOCK_START = /^(#{1,6}\s|>\s?|```|!\[|[-*+]\s|\d+[.)]\s|(\|.*\|))/;

/**
 * 把 Markdown 拆成块。只支持工作台会产出的子集：标题、段落、图片、引用、
 * 列表、代码块、表格和分隔线；其余内容一律当段落，不会丢字。
 * @param {string} markdown - 稿件正文。
 * @returns {Array<object>} 块列表。
 */
export function parseMarkdown(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i += 1; continue }

    const fence = /^```(.*)$/.exec(line)
    if (fence) {
      const body = []
      i += 1
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++])
      i += 1
      blocks.push({ type: 'code', lang: fence[1].trim(), text: body.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() })
      i += 1
      continue
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }
    const image = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/.exec(line)
    if (image) {
      blocks.push({ type: 'image', src: safeUrl(image[2]), caption: image[1].trim() })
      i += 1
      continue
    }
    if (/^>\s?/.test(line)) {
      const body = []
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''))
      blocks.push({ type: 'quote', text: body.join('\n') })
      continue
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line)
      const items = []
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }
    // 表格：本行含 |，下一行是分隔行
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const cells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
      const head = cells(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      blocks.push({ type: 'table', head, rows })
      continue
    }
    // 段落：连续的非空、非块首行
    const body = [line]
    i += 1
    while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i])) body.push(lines[i++])
    blocks.push({ type: 'paragraph', text: body.join('\n') })
  }
  return blocks
}

function blocksText(blocks) {
  return blocks.map(block => {
    switch (block.type) {
      case 'heading': return `${'#'.repeat(block.level)} ${block.text}`
      case 'image': return `[图片]${block.caption ? ` ${block.caption}` : ''}`
      case 'list': return block.items.map(item => `· ${item}`).join('\n')
      case 'code': return block.text
      case 'table': return [block.head, ...block.rows].map(row => row.join(' / ')).join('\n')
      case 'hr': return '———'
      default: return block.text ?? ''
    }
  }).filter(Boolean).join('\n\n')
}

/** 不含 Markdown 标记的纯文本，用于摘要和小红书正文。 */
export function plainText(blocks) {
  return blocksText(blocks)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`>#]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 统一文档的块还原成 Markdown，导出发布包时用。 */
export function blocksToMarkdown(blocks, { imageUrl = src => src } = {}) {
  return blocks.map(block => {
    switch (block.type) {
      case 'heading': return `${'#'.repeat(block.level)} ${block.text}`
      case 'image': return `![${block.caption ?? ''}](${imageUrl(block.src)})`
      case 'quote': return String(block.text ?? '').split('\n').map(line => `> ${line}`).join('\n')
      case 'list': return block.items.map((item, index) => `${block.ordered ? `${index + 1}.` : '-'} ${item}`).join('\n')
      case 'code': return `\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``
      case 'table': return [`| ${block.head.join(' | ')} |`, `| ${block.head.map(() => '---').join(' | ')} |`, ...block.rows.map(row => `| ${row.join(' | ')} |`)].join('\n')
      case 'hr': return '---'
      default: return block.text ?? ''
    }
  }).filter(Boolean).join('\n\n')
}

/**
 * 行内样式化 HTML：微信会自动过滤 class 和外部样式，所以样式只能内联。
 * @param {Array<object>} blocks - 内容块。
 * @param {{platform?: 'wechat'|'zhihu', imageUrl?: (src: string) => string}} [options] - 平台和图片地址映射。
 * @returns {string} HTML 字符串。
 */
export function renderHtml(blocks, { platform = 'wechat', imageUrl = src => src } = {}) {
  const body = []
  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(2, block.level))
        const size = level === 2 ? 19 : level === 3 ? 17 : 16
        body.push(`<h${level} style="margin:28px 0 12px;font-size:${size}px;line-height:1.5;font-weight:700;color:#1a1a1a;">${inlineHtml(block.text)}</h${level}>`)
        break
      }
      case 'image': {
        const src = safeUrl(imageUrl(block.src))
        if (!src) break
        body.push(`<p style="margin:18px 0;text-align:center;"><img src="${escapeHtml(src)}" style="max-width:100%;height:auto;border-radius:8px;"${block.caption ? ` alt="${escapeHtml(block.caption)}"` : ''}></p>${block.caption ? `<p style="margin:-8px 0 18px;text-align:center;font-size:13px;color:#8a8a8a;">${inlineHtml(block.caption)}</p>` : ''}`)
        break
      }
      case 'quote':
        body.push(`<blockquote style="margin:18px 0;padding:12px 16px;border-left:3px solid #d9d9d9;background:#f7f7f7;color:#5c5c5c;font-size:15px;line-height:1.75;">${inlineHtml(block.text)}</blockquote>`)
        break
      case 'list': {
        const tag = block.ordered ? 'ol' : 'ul'
        const items = block.items.map(item => `<li style="margin:6px 0;">${inlineHtml(item)}</li>`).join('')
        body.push(`<${tag} style="margin:14px 0;padding-left:22px;font-size:16px;line-height:1.8;">${items}</${tag}>`)
        break
      }
      case 'code':
        body.push(`<pre style="margin:18px 0;padding:14px 16px;border-radius:8px;background:#f6f7f9;overflow-x:auto;font-size:13.5px;line-height:1.6;"><code>${escapeHtml(block.text)}</code></pre>`)
        break
      case 'table': {
        const head = `<tr>${block.head.map(cell => `<th style="padding:8px 10px;border:1px solid #e3e3e3;background:#f6f7f9;text-align:left;font-weight:600;">${inlineHtml(cell)}</th>`).join('')}</tr>`
        const rows = block.rows.map(row => `<tr>${row.map(cell => `<td style="padding:8px 10px;border:1px solid #e3e3e3;">${inlineHtml(cell)}</td>`).join('')}</tr>`).join('')
        body.push(`<p style="overflow-x:auto;margin:18px 0;"><table style="border-collapse:collapse;width:100%;font-size:14px;line-height:1.6;">${head}${rows}</table></p>`)
        break
      }
      case 'hr':
        body.push('<p style="margin:24px 0;text-align:center;color:#c9c9c9;letter-spacing:6px;">· · ·</p>')
        break
      default:
        body.push(`<p style="margin:0 0 18px;font-size:16px;line-height:1.85;color:#333;">${inlineHtml(block.text)}</p>`)
    }
  }
  const content = body.join('\n')
  return platform === 'wechat'
    ? `<section style="font-size:16px;line-height:1.75;color:#333;letter-spacing:.3px;">${content}</section>`
    : content
}

/** 按 Markdown 标题层级，把配图插到对应小标题那一节的末尾。 */
function insertFigures(blocks, images) {
  const rows = blocks.map(block => ({ ...block }))
  for (const image of images ?? []) {
    if (!image?.src) continue
    const existing = rows.find(block => block.type === 'image' && block.src === image.src)
    if (existing) {
      // 正文 Markdown 里已经画过同一张图：只补说明，不再追加一张
      if (!existing.caption && image.caption) existing.caption = image.caption
      continue
    }
    const figure = { type: 'image', src: image.src, caption: image.caption ?? '' }
    const anchor = String(image.anchor ?? '').trim()
    let at = -1
    if (anchor) {
      at = rows.findIndex(block => block.type === 'heading' && (block.text === anchor || block.text.endsWith(anchor)))
    }
    if (at < 0) { rows.push(figure); continue }
    const level = rows[at].level
    let last = at
    for (let i = at + 1; i < rows.length; i += 1) {
      if (rows[i].type === 'heading' && rows[i].level <= level) break
      last = i
    }
    rows.splice(last + 1, 0, figure)
  }
  return rows
}

function firstParagraph(blocks) {
  const block = blocks.find(row => row.type === 'paragraph' && String(row.text ?? '').trim())
  return block ? plainText([block]) : ''
}

/** 正文 + 话题，保证话题一定落在字数限制内。 */
function descWithTags(body, tags, max) {
  const tagLine = tags.map(tag => `#${tag}`).join(' ')
  const room = Math.max(0, max - Array.from(tagLine).length - 2)
  let text = String(body ?? '').trim()
  if (Array.from(text).length > room) text = clip(text, room)
  return [text, tagLine].filter(Boolean).join('\n\n')
}

/**
 * 把工作台的一条内容归一成统一文档。
 * @param {object} item - store 里的内容条目。
 * @param {{author?: string}} [options] - 默认作者。
 * @returns {object} 统一内容文档。
 */
export function itemToDocument(item, { author = '' } = {}) {
  if (!item || typeof item !== 'object') throw new Error('内容不存在')
  const production = item.production && typeof item.production === 'object' ? item.production : null
  const media = item.media && typeof item.media === 'object' ? item.media : null
  const tags = Array.isArray(item.tags) ? item.tags.map(tag => String(tag).replace(/^#/, '').trim()).filter(Boolean) : []
  const base = {
    version: 1,
    source: { itemId: item.id, itemKind: item.kind, status: item.status },
    title: String(item.title ?? '').trim(),
    summary: '',
    tags,
    cover: null,
    blocks: [],
    media: {},
    author,
    createdAt: item.createdAt ?? null,
    updatedAt: item.updatedAt ?? item.createdAt ?? null,
  }

  if (isVideoMedia(media, item)) {
    const blocks = parseMarkdown(item.body ?? '')
    const title = base.title || firstParagraph(blocks).slice(0, 30) || '未命名视频'
    return {
      ...base,
      kind: 'video',
      title,
      summary: clip(firstParagraph(blocks), 120) || title,
      blocks,
      media: {
        video: { src: media.src ?? '', poster: media.poster ?? '', seconds: Number(media.seconds) || null },
        images: [],
      },
    }
  }

  if (production?.article) {
    const blocks = insertFigures(parseMarkdown(production.article), production.images)
    const figureImages = blocks.filter(block => block.type === 'image')
    const cover = production.cover?.src ? { src: production.cover.src } : null
    const title = String(production.title ?? base.title ?? '未命名文章').trim()
    return {
      ...base,
      kind: 'article',
      title,
      summary: clip(firstParagraph(blocks), 120) || clip(title, 120),
      cover,
      blocks,
      media: {
        video: null,
        images: figureImages.map(block => ({ src: block.src, caption: block.caption })),
      },
    }
  }

  // 图文：正文可能是纯文本，也可能是 Markdown；图片来自上传的图或成稿配图
  const blocks = parseMarkdown(item.body ?? '')
  if (media?.kind === 'image' && media.src) blocks.unshift({ type: 'image', src: media.src, caption: '' })
  for (const image of production?.images ?? []) {
    if (image?.src) blocks.push({ type: 'image', src: image.src, caption: image.caption ?? '' })
  }
  const images = blocks.filter(block => block.type === 'image')
  const cover = media?.kind === 'image' && media.src ? { src: media.src } : production?.cover?.src ? { src: production.cover.src } : images[0] ? { src: images[0].src } : null
  return {
    ...base,
    kind: 'note',
    title: base.title || clip(firstParagraph(blocks), 20) || '未命名图文',
    summary: clip(firstParagraph(blocks), 120),
    cover,
    blocks,
    media: { video: null, images: images.map(block => ({ src: block.src, caption: block.caption })) },
  }
}

/** 这条内容能发到哪些平台。 */
export function platformsFor(kind) {
  return PLATFORM_IDS.filter(id => PLATFORMS[id].content.includes(kind))
}

/**
 * 把统一文档渲染成某个平台的发布载荷。
 * @param {string} platform - 平台 id。
 * @param {object} doc - itemToDocument 的结果。
 * @param {{imageUrl?: (src: string) => string, autoTrim?: boolean}} [options] - 图片地址映射、是否自动截断。
 * @returns {{platform: string, kind: string, payload: object, notes: string[]}} 平台载荷。
 */
export function renderPlatform(platform, doc, { imageUrl = src => src, autoTrim = true } = {}) {
  const spec = PLATFORMS[platform]
  if (!spec) throw new Error(`不认识的平台：${platform}`)
  const notes = []
  const trim = (text, max, label) => {
    const chars = Array.from(String(text ?? ''))
    if (chars.length <= max) return String(text ?? '')
    notes.push(`${label}超过 ${max} 字，已自动截断`)
    return autoTrim ? clip(text, max) : String(text ?? '')
  }
  const tags = doc.tags ?? []
  const figures = doc.blocks.filter(block => block.type === 'image')

  if (platform === 'wechat') {
    if (doc.kind !== 'article') throw new Error('微信公众号只接长文章')
    const title = trim(doc.title, LIMITS.wechat.title, '标题')
    const author = trim(doc.author ?? '', LIMITS.wechat.author, '作者')
    const digest = trim(doc.summary, LIMITS.wechat.digest, '摘要')
    let html = renderHtml(doc.blocks, { platform: 'wechat', imageUrl })
    if (Array.from(html).length > LIMITS.wechat.html && autoTrim) {
      // 从尾部整块丢掉，直到小于微信的 2 万字符限制
      const keep = [...doc.blocks]
      while (keep.length > 1 && Array.from(renderHtml(keep, { platform: 'wechat', imageUrl })).length > LIMITS.wechat.html) keep.pop()
      html = renderHtml(keep, { platform: 'wechat', imageUrl })
      notes.push('正文超过微信 2 万字符限制，已保留前面的内容')
    }
    return {
      platform, kind: 'article',
      payload: { title, author, digest, contentHtml: html, contentSourceUrl: '', cover: doc.cover?.src ?? '', images: doc.blocks.filter(block => block.type === 'image').map(block => block.src) },
      notes,
    }
  }

  if (platform === 'zhihu') {
    if (doc.kind !== 'article') throw new Error('知乎只接长文章')
    const title = trim(doc.title, LIMITS.zhihu.title, '标题')
    const topics = tags.slice(0, LIMITS.zhihu.topics)
    if (tags.length > topics.length) notes.push(`知乎最多 3 个话题，已保留前 ${topics.length} 个`)
    return {
      platform, kind: 'article',
      payload: { title, contentHtml: renderHtml(doc.blocks, { platform: 'zhihu', imageUrl }), topics, images: figures.map(block => block.src) },
      notes,
    }
  }

  if (platform === 'xhs') {
    if (doc.kind === 'article') {
      // 长文章转小红书图文：标题压到 20 字，正文取摘要 + 小标题，图片用封面和配图
      const title = trim(doc.title, LIMITS.xhs.title, '标题')
      const images = [doc.cover?.src, ...doc.media.images.map(image => image.src)].filter(Boolean)
      const unique = [...new Set(images)].slice(0, LIMITS.xhs.images)
      const desc = descWithTags(plainText(doc.blocks), tags, LIMITS.xhs.desc)
      return { platform, kind: 'note', payload: { mode: 'note', title, desc, images: unique, video: null }, notes }
    }
    if (doc.kind === 'video') {
      const title = trim(doc.title, LIMITS.xhs.title, '标题')
      const desc = descWithTags(doc.summary, tags, LIMITS.xhs.desc)
      return { platform, kind: 'video', payload: { mode: 'video', title, desc, images: doc.media.video?.poster ? [doc.media.video.poster] : [], video: doc.media.video }, notes }
    }
    const title = trim(doc.title, LIMITS.xhs.title, '标题')
    const desc = descWithTags(plainText(doc.blocks), tags, LIMITS.xhs.desc)
    const images = [...new Set([doc.cover?.src, ...doc.media.images.map(image => image.src)].filter(Boolean))].slice(0, LIMITS.xhs.images)
    return { platform, kind: 'note', payload: { mode: 'note', title, desc, images, video: null }, notes }
  }

  if (platform === 'douyin') {
    if (doc.kind !== 'video') throw new Error('抖音只接视频')
    const title = trim(doc.title, 55, '标题')
    const desc = descWithTags(`${title}\n\n${plainText(doc.blocks)}`, tags, LIMITS.douyin.desc)
    return { platform, kind: 'video', payload: { title, desc, video: doc.media.video, cover: doc.media.video?.poster ?? doc.cover?.src ?? '', images: [] }, notes }
  }

  if (platform === 'bilibili') {
    if (doc.kind !== 'video') throw new Error('B站只接视频')
    const title = trim(doc.title, LIMITS.bilibili.title, '标题')
    const body = plainText(doc.blocks)
    const desc = trim(body, LIMITS.bilibili.desc, '简介')
    const clean = tags.map(tag => clip(tag, LIMITS.bilibili.tagLength)).filter(Boolean).slice(0, LIMITS.bilibili.tags)
    if (tags.length > clean.length) notes.push(`B站最多 10 个标签，已保留前 ${clean.length} 个`)
    return {
      platform, kind: 'video',
      payload: { title, desc, tag: clean.join(','), video: doc.media.video, cover: doc.media.video?.poster ?? doc.cover?.src ?? '' },
      notes,
    }
  }

  throw new Error(`不认识的平台：${platform}`)
}

/**
 * 校验一个平台载荷，返回能不能发、有哪些要提醒的地方。
 * @param {string} platform - 平台 id。
 * @param {{payload: object, notes?: string[]}} rendered - renderPlatform 的结果。
 * @param {object} doc - 统一文档。
 * @returns {{ok: boolean, errors: string[], warnings: string[], stats: object}} 校验结果。
 */
export function validatePlatform(platform, rendered, doc) {
  const errors = []
  const warnings = [...(rendered.notes ?? [])]
  const payload = rendered.payload ?? {}
  const limits = LIMITS[platform]
  const chars = text => Array.from(String(text ?? '')).length
  const stats = { titleLength: chars(payload.title), bodyLength: chars(payload.desc ?? ''), images: payload.images?.length ?? 0, tagCount: payload.tag ? payload.tag.split(',').filter(Boolean).length : (payload.topics?.length ?? 0) }

  if (!String(payload.title ?? '').trim()) errors.push('标题为空')
  if (platform === 'wechat') {
    stats.bodyLength = chars(payload.contentHtml)
    if (stats.titleLength > limits.title) errors.push(`标题超过 ${limits.title} 字`)
    if (stats.bodyLength > limits.html) errors.push('正文超过微信 2 万字符限制')
    if (!payload.cover) warnings.push('没有封面图，公众号草稿需要单独设置封面')
  }
  if (platform === 'zhihu') {
    stats.bodyLength = chars(payload.contentHtml)
    if (stats.titleLength > limits.title) errors.push(`标题超过 ${limits.title} 字`)
    if (!payload.contentHtml) errors.push('正文为空')
  }
  if (platform === 'xhs') {
    if (stats.titleLength > limits.title) errors.push(`标题超过 ${limits.title} 字`)
    if (stats.bodyLength > limits.desc) errors.push(`正文超过 ${limits.desc} 字`)
    if (payload.mode === 'note' && !stats.images) errors.push('图文笔记至少需要 1 张图片')
    if (stats.images > limits.images) errors.push(`图片超过 ${limits.images} 张`)
    if (payload.mode === 'video' && !payload.video?.src) errors.push('没有可用的视频文件')
  }
  if (platform === 'douyin') {
    if (stats.bodyLength > limits.desc) errors.push(`文案超过 ${limits.desc} 字`)
    if (!payload.video?.src) errors.push('没有可用的视频文件')
  }
  if (platform === 'bilibili') {
    if (stats.titleLength > limits.title) errors.push(`标题超过 ${limits.title} 字`)
    if (stats.bodyLength > limits.desc) errors.push(`简介超过 ${limits.desc} 字`)
    if (!payload.video?.src) errors.push('没有可用的视频文件')
    if (!payload.cover) warnings.push('没有封面，B站会要求上传后才能投稿')
  }
  if (doc.kind === 'video' && doc.media.video?.seconds) stats.seconds = doc.media.video.seconds
  return { ok: errors.length === 0, errors, warnings, stats }
}

/** 工作台里可以拿去发布的内容清单（不含正文，避免一次返回太多）。 */
export function publishLibrary(state) {
  const rows = []
  for (const item of state?.items ?? []) {
    if (!item?.id) continue
    let doc
    try { doc = itemToDocument(item) } catch { continue }
    if (!doc.title) continue
    const platforms = platformsFor(doc.kind)
    if (!platforms.length) continue
    rows.push({
      id: item.id,
      kind: doc.kind,
      title: doc.title,
      summary: doc.summary,
      status: item.status ?? '',
      platforms,
      imageCount: doc.media.images.length,
      seconds: doc.media.video?.seconds ?? null,
      updatedAt: doc.updatedAt,
      cover: doc.cover?.src ?? doc.media.video?.poster ?? '',
    })
  }
  rows.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  return rows
}

/** 平台的展示名。 */
export function platformName(id) {
  return PLATFORMS[id]?.name ?? id
}
