// 文本模型出图的第二套后端：让模型把画面写成一张 1920 级别的网页，再用本机 Chrome/Edge 无头截图。
// 不依赖生图 API，也不引入任何 npm 依赖；模型不可用或写坏了时退回内置的确定性画面，保证一定有图。
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { imageBuffer } from './images.js'
import { decodePng, encodeApng } from './apng.js'
import { tr } from './i18n.js'

const RENDER_TIMEOUT_MS = 45_000
const MAX_HTML_CHARS = 60_000
// 静帧：给字体和布局一点时间，动画也快进到稳定状态
const STILL_BUDGET_MS = 1200

const SHOT_SIZE = { width: 1536, height: 864 }
const COVER_SIZE = { width: 1536, height: 1024 }
// 动效要逐帧截图，尺寸压小一点：1024×576 慢速运动已经够用，文件也不至于失控
const MOTION_SIZE = { width: 1024, height: 576 }
const MOTION_SECONDS = 4
const MOTION_FRAMES = 32
// 动效按 2 倍尺寸截、再降采样一半：渐变和细线会更顺，噪点被平均掉，动图体积能小一半
const MOTION_SCALE = 2
// 动图是整帧存，宁可掉一半帧也不让文件大到发不出去
const MAX_MOTION_BYTES = 8 * 1024 * 1024
const MIN_MOTION_FRAMES = 8

function expandEnv(raw) {
  return String(raw).replace(/%([^%]+)%/g, (_, name) => {
    const key = Object.keys(process.env).find(row => row.toLowerCase() === name.toLowerCase())
    return key ? (process.env[key] ?? '') : ''
  })
}

function windowsCandidates() {
  return [
    '%ProgramFiles%/Google/Chrome/Application/chrome.exe',
    '%ProgramFiles(x86)%/Google/Chrome/Application/chrome.exe',
    '%LocalAppData%/Google/Chrome/Application/chrome.exe',
    '%ProgramFiles%/Microsoft/Edge/Application/msedge.exe',
    '%ProgramFiles(x86)%/Microsoft/Edge/Application/msedge.exe',
    '%LocalAppData%/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ]
}

function macCandidates() {
  return [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ]
}

function linuxCandidates() {
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable']
  return (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
    .flatMap(dir => names.map(name => join(dir, name)))
}

/** 用户填的路径优先，其次是环境变量，最后按平台常见安装位置找。 */
export function browserCandidates(settings) {
  const custom = String(settings?.image?.browserPath ?? '').trim()
  const env = String(process.env.DSH_MEDIA_DESK_BROWSER ?? '').trim()
  const platform = process.platform === 'win32' ? windowsCandidates() : process.platform === 'darwin' ? macCandidates() : linuxCandidates()
  const list = [...(custom ? [custom] : []), ...(env ? [env] : []), ...platform.map(expandEnv)]
  return [...new Set(list.filter(Boolean))]
}

let cachedBrowser = null

/** 找到可用的浏览器可执行文件；找不到返回 null，由调用方给出可读的提示。 */
export function findBrowser(settings) {
  const candidates = browserCandidates(settings)
  const key = candidates.join('\n')
  if (cachedBrowser && cachedBrowser.key === key) return cachedBrowser.path
  let path = null
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        path = candidate
        break
      }
    } catch {
      // 路径里有非法字符时直接跳过
    }
  }
  cachedBrowser = { key, path }
  return path
}

/** 尺寸：设置里写了 宽x高 就用它，否则按目标给默认比例。 */
export function sizeFor(image, kind) {
  const match = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(String(image?.size ?? '').trim())
  if (match) {
    const width = Number(match[1])
    const height = Number(match[2])
    if (width >= 256 && width <= 4096 && height >= 256 && height <= 4096) return { width, height }
  }
  if (kind === 'motion') return MOTION_SIZE
  return kind === 'shot' ? SHOT_SIZE : COVER_SIZE
}

// 截图时脚本一律不许跑：CSP 是最硬的那道闸，即使模型写了 <script> 也执行不了
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src 'none'; object-src 'none'">`

/** 往 <head> 里塞 CSP；没有 head 就插在 <html> 之后。 */
export function hardenHtml(html) {
  const source = String(html ?? '')
  if (!source) return source
  if (/content-security-policy/i.test(source)) return source
  if (/<head[^>]*>/i.test(source)) return source.replace(/<head([^>]*)>/i, `<head$1>${CSP}`)
  if (/<html[^>]*>/i.test(source)) return source.replace(/<html([^>]*)>/i, `<html$1><head>${CSP}</head>`)
  return `<head>${CSP}</head>${source}`
}

function scriptFree(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
}

/**
 * 从模型回复里取出完整的 HTML 文档。
 * 只接受自带 <body> 的整页；拿不到就返回 null，交给确定性画面兜底。
 */
export function extractHtml(text) {
  const raw = String(text ?? '')
  if (!raw) return null
  const fenced = /```(?:html)?\s*\n?([\s\S]*?)```/i.exec(raw)
  let html = fenced ? fenced[1] : raw
  const start = html.search(/<!doctype\s+html|<html[\s>]/i)
  if (start < 0) return null
  html = html.slice(start)
  const end = html.toLowerCase().lastIndexOf('</html>')
  if (end > 0) html = html.slice(0, end + 7)
  if (!/<body[\s>]/i.test(html)) return null
  html = scriptFree(html)
  return html.length <= MAX_HTML_CHARS && html.length > 24 ? html : null
}

function hashOf(text) {
  let hash = 2166136261
  for (const ch of String(text ?? '')) {
    hash ^= ch.codePointAt(0)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash
}

const PALETTES = [
  { bg: '#12141a', ink: '#e8e2d6', warm: '#c2673f', cool: '#3f6b7d', soft: 'rgba(232,226,214,.14)' },
  { bg: '#f2ece1', ink: '#1b1a17', warm: '#b4472e', cool: '#31556b', soft: 'rgba(27,26,23,.12)' },
  { bg: '#0f1b1e', ink: '#dfe7e2', warm: '#d08b4a', cool: '#5b8f84', soft: 'rgba(223,231,226,.13)' },
  { bg: '#ece7dd', ink: '#232019', warm: '#8d3b32', cool: '#5a6b4f', soft: 'rgba(35,32,25,.12)' },
  { bg: '#151a2b', ink: '#e6e3dc', warm: '#d3a15f', cool: '#5b6f9c', soft: 'rgba(230,227,220,.12)' },
]

const PAPER = { bg: '#f7f5f0', ink: '#2b2a26', warm: '#2b2a26', cool: '#2b2a26', soft: 'rgba(43,42,38,.18)' }

function grain(id) {
  return `<filter id="${id}"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope=".5"/></feComponentTransfer></filter>`
}

/**
 * 内置的确定性画面：模型没连上、写坏了、或截图失败时用它。
 * 同一句提示词永远得到同一张图，导出与重看不会漂移。
 */
export function sceneFallback(prompt, kind, { width, height } = COVER_SIZE) {
  const seed = hashOf(`${kind}:${prompt}`)
  const paper = kind === 'shot'
  const palette = paper ? PAPER : PALETTES[seed % PALETTES.length]
  const a = seed % 360
  const b = (seed >> 3) % 100
  const cx = 22 + (seed % 46)
  const cy = 26 + ((seed >> 5) % 40)
  const r = 18 + ((seed >> 7) % 20)
  const mark = `m${kind === 'cover' ? 'c' : kind === 'image' ? 'i' : 's'}${(seed % 997).toString(36)}`
  const lines = paper
    ? `
    <g stroke="${palette.ink}" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity=".82">
      <path d="M${width * 0.06} ${height * 0.78} Q${width * 0.34} ${height * 0.70} ${width * 0.62} ${height * 0.80} T${width * 0.96} ${height * 0.77}" stroke-width="3"/>
      <path d="M${width * (0.18 + (a % 20) / 100)} ${height * 0.34} l64 -46 l58 44 l-30 54 l-70 -6 z" stroke-width="2.4"/>
      <path d="M${width * (0.52 + (b % 16) / 100)} ${height * 0.30} l70 0 l14 62 l-86 -4 z" stroke-width="2.4"/>
      <circle cx="${width * (0.30 + (a % 14) / 100)}" cy="${height * 0.26}" r="26" stroke-width="2"/>
      <path d="M${width * 0.08} ${height * 0.90} L${width * 0.92} ${height * 0.90}" stroke-width="1.4" opacity=".4"/>
    </g>`
    : `
    <circle cx="${(cx / 100) * width}" cy="${(cy / 100) * height}" r="${(r / 100) * Math.min(width, height)}" fill="${palette.warm}" opacity=".92"/>
    <path d="M0 ${height * (0.58 + (b % 12) / 100)} L${width} ${height * (0.40 + (a % 10) / 100)} L${width} ${height} L0 ${height} Z" fill="${palette.cool}" opacity=".55"/>
    <rect x="${width * 0.06}" y="${height * 0.08}" width="${width * 0.012}" height="${height * 0.22}" fill="${palette.ink}" opacity=".55"/>
    <circle cx="${width * (0.72 + (a % 8) / 100)}" cy="${height * 0.22}" r="${Math.min(width, height) * 0.03}" fill="none" stroke="${palette.ink}" stroke-width="1.5" opacity=".5"/>`
  const grainLayer = paper ? '' : `<svg width="100%" height="100%" style="position:absolute;inset:0;opacity:.16;mix-blend-mode:overlay">${grain(mark)}<rect width="100%" height="100%" filter="url(#${mark})"/></svg>`
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:${palette.bg}}
  #stage{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:${palette.bg}}
  .field{position:absolute;inset:0;background:
    radial-gradient(${width * 0.62}px ${height * 0.7}px at ${cx}% ${cy}%, ${palette.soft}, transparent 70%),
    linear-gradient(${a}deg, transparent 42%, ${palette.soft} 46%, transparent 52%)}
  .frame{position:absolute;inset:${Math.round(Math.min(width, height) * 0.035)}px;border:1px solid ${palette.ink};opacity:.14}
  svg{display:block}
</style></head>
<body><div id="stage">
  <div class="field"></div>
  <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${lines}</svg>
  ${grainLayer}
  <div class="frame"></div>
</div></body></html>`
}

const HOUSE_RULES = `你在为一个内容工作台画「视频里的一帧」。输出会被无头浏览器整页截图，所以只准交出一个完整 HTML 文档。

硬性要求：
- 只输出 HTML，不要解释、不要 Markdown 代码围栏。
- 整页就是 __WIDTH__×__HEIGHT__ 的画布：html,body 与 #stage 都精确等于这个尺寸，margin:0，overflow:hidden。
- 只用内联 <style> 与内联 SVG；禁止 <script>、<iframe>、外部字体、外链图片、CDN、@import。画面必须完全自给自足。
- 画面里不出现任何文字、字母、数字、logo、水印。
- 用 CSS 渐变、几何形、SVG 图形、纹理做出「有设计感的摄影感构图」，不要画卡通的假插画，不要 emoji，不要紫粉渐变，不要圆角彩色边框。

画面语言：
- 一个明确的视觉主体，占画面 30%~40%；其余是留白与呼吸。
- 强焦点层次：主体最亮/最实，环境压暗；色相不超过四个，允许一个大面积中性色。
- 有景深：前景遮挡、中景主体、远景雾化，至少两层不同明度。
- 质感：细颗粒、轻微渐晕、边缘柔化，可以用 feTurbulence 做噪点。
- 构图可以不对称、可以切边、可以出画；不要居中摆件式的平衡。
- 这是浏览器渲染出的概念画面，不是照片：用光影、色彩、大色块和几何剪影讲故事，别去画写实人脸、手指、复杂机械这类 CSS 画不准的东西。`

const KIND_BRIEF = {
  cover: `这是一张杂志/视频封面底图（3:2 横向）。画面主体偏上或偏左，**下三分之一留出安静的负空间**，工作台会在那里叠大字标题，所以那一块不要放重要图形。`,
  image: `这是文章正文里的配图（3:2 横向）。主体可以居中偏侧，允许更满的构图；它要和封面是同一套视觉语言，但换一个角度或细节。`,
  shot: `这是一格黑白铅笔线稿分镜（16:9 横向）。白纸底色，只用黑灰线条：轻、松、有断笔，允许辅助线。不要填色、不要阴影、不要对话框和文字。线稿要能看出机位和人物动作的走向。`,
}

/**
 * 让文本模型写画面的提示词。
 * @param {'cover'|'image'|'shot'} kind
 * @param {string} prompt - 已有的画面描述。
 * @param {{width: number, height: number}} size
 */
export function sceneMessages(kind, prompt, size) {
  const system = HOUSE_RULES
    .split('__WIDTH__').join(String(size.width))
    .split('__HEIGHT__').join(String(size.height))
  const user = `${KIND_BRIEF[kind] ?? KIND_BRIEF.image}

画布：${size.width}×${size.height} px。

要画的内容：
${String(prompt ?? '').trim().slice(0, 1600)}

直接输出 HTML 文档。`
  return { system, user }
}

function decodeError(err) {
  const text = String(err?.stderr ?? err?.message ?? '').trim().split('\n').filter(Boolean).slice(-2).join(' ')
  return text.slice(0, 240)
}

function runBrowser(exe, { profile, page, shot, width, height, timeoutMs, signal, headless, scale = 1 }) {
  const args = [
    headless,
    '--disable-gpu',
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    `--force-device-scale-factor=${scale}`,
    `--virtual-time-budget=${STILL_BUDGET_MS}`,
    `--screenshot=${shot}`,
    pathToFileURL(page).href,
  ]
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 << 20 }, (err) => {
      if (signal?.aborted) return reject(new Error('cancelled'))
      if (err) reject(Object.assign(new Error(tr('浏览器没能截出这张图：{reason}', { reason: decodeError(err) })), { retryable: true }))
      else resolve()
    })
    signal?.addEventListener('abort', () => { try { child.kill() } catch { /* 已经退出了 */ } }, { once: true })
  })
}

/** 把一段 HTML 截成 PNG。browser 可注入，方便测试。 */
export async function renderHtml(html, { width, height, browser, signal, timeoutMs = RENDER_TIMEOUT_MS, render } = {}) {
  if (typeof render === 'function') return render(html, { width, height, signal })
  const exe = browser || findBrowser()
  if (!exe) throw Object.assign(new Error(tr('没找到 Chrome 或 Edge。装一个浏览器，或在设置里填上它的可执行文件路径')), { permanent: true })
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-scene-'))
  const page = join(dir, 'scene.html')
  const shot = join(dir, 'shot.png')
  try {
    await writeFile(page, hardenHtml(html), 'utf8')
    const common = { profile: join(dir, 'profile'), page, shot, width, height, timeoutMs, signal }
    try {
      await runBrowser(exe, { ...common, headless: '--headless=new' })
    } catch (err) {
      // 老版本 Edge/Chrome 不认 --headless=new，退回旧的无头参数再试一次
      if (signal?.aborted) throw err
      await runBrowser(exe, { ...common, headless: '--headless' })
    }
    signal?.throwIfAborted()
    const png = await readFile(shot)
    const asset = imageBuffer(png)
    const image = decodePng(png)
    return { ...asset, width: image.width, height: image.height }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * 用文本模型生成一张图。
 * @param {object} options
 * @param {object} options.image - 设置里的生图配置。
 * @param {string} options.prompt - 画面描述。
 * @param {'cover'|'image'|'shot'} [options.kind] - 图用在哪里，决定尺寸与画法。
 * @param {Function} [options.callText] - 调用宿主文本模型。
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.render] - 测试用的截图替身。
 */
export async function generateWebImage({ image, prompt, kind = 'image', callText, signal, render, browser }) {
  const size = sizeFor(image, kind)
  let html = null
  let note = null
  if (typeof callText === 'function') {
    try {
      const { system, user } = sceneMessages(kind, prompt, size)
      const timeout = AbortSignal.timeout(180_000)
      const { text } = await callText({ system, user, maxTokens: 7000, light: true, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      html = extractHtml(text)
      if (!html) note = tr('模型没有交出完整的网页，先用内置画面')
    } catch (err) {
      if (signal?.aborted) throw err
      note = err?.message || tr('模型没连上，先用内置画面')
    }
  }
  const source = html ?? sceneFallback(prompt, kind, size)
  const drawn = await renderHtml(source, { width: size.width, height: size.height, browser, signal, render })
  return { ...drawn, html: source, scene: html ? 'model' : 'fallback', note }
}

/* ─────────────── 动效：同一页按时间截帧，拼成一张会循环的 APNG ─────────────── */

const MOTION_RULES = `你在为一个内容工作台做「一段能循环播放的动效」。工作台会按时间把它截成若干帧，拼成一张动图（APNG）。

硬性要求：
- 只输出 HTML，不要解释、不要 Markdown 代码围栏。
- 整页就是 __WIDTH__×__HEIGHT__ 的舞台：html、body 与 #stage 都精确等于这个尺寸，margin:0，overflow:hidden。
- 只用内联 <style> 与内联 SVG；禁止 <script>、<iframe>、外部字体、外链图片、CDN、@import。
- 只用 CSS animation，不要 transition，不要 JS，不要依赖 @property 注册属性的动画。
- 所有动画共用一个周期 __SECONDS__s：写成 "animation: 名字 __SECONDS__s linear infinite both"。不要写 animation-delay；要错峰就把关键帧的百分比错开。
- 必须首尾无缝：0% 与 100% 的样式完全一致，循环时不跳帧。
- 画面里不出现任何文字、字母、数字、logo、水印（标题由工作台另叠）。
- 不要用噪点（不要 feTurbulence、不要大面积颗粒），也不要高频抖动：动图会把每一帧都存下来，噪点会让文件大到传不动。改用渐变、光影、色块过渡来做质感。`

const MOTION_BRIEF = `这是封面底图的动效版本（16:9 横向）。主体缓慢运动、环境轻微视差，像一段几秒的氛围循环镜头，不是快闪，也不是逐帧翻页。`

/**
 * 让文本模型写一段带 CSS 动画的页面。
 * @param {string} prompt - 画面描述（通常沿用封面的）。
 * @param {{width: number, height: number}} size
 * @param {number} [seconds] - 循环周期。
 */
export function motionMessages(prompt, size, seconds = MOTION_SECONDS) {
  const system = MOTION_RULES
    .split('__WIDTH__').join(String(size.width))
    .split('__HEIGHT__').join(String(size.height))
    .split('__SECONDS__').join(String(seconds))
  const user = `${MOTION_BRIEF}

画布：${size.width}×${size.height} px，循环周期 ${seconds} 秒。

动什么：
${String(prompt ?? '').trim().slice(0, 1600)}

直接输出 HTML 文档。`
  return { system, user }
}

/**
 * 把页面拨到某个时刻：所有动画暂停，用负的 animation-delay 定住相位。
 * 这是「一页出一帧」的关键——不用 JS，也不会因为加载先后顺序抖动。
 * @param {string} html - 模型写的页面。
 * @param {{time?: number}} [options] - 目标秒数。
 */
export function seekHtml(html, { time = 0 } = {}) {
  const style = `<style>*,*::before,*::after{animation-play-state:paused!important;animation-delay:calc(-1 * ${Number(time).toFixed(3)}s)!important;transition:none!important}</style>`
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${style}</head>`)
  return `<!doctype html><html><head>${style}</head><body>${html}</body></html>`
}

/** 按 2×2 平均值缩小一半：相当于超采样，画面更顺，也让动图更小。 */
function downscale2(image) {
  const width = Math.max(1, image.width >> 1)
  const height = Math.max(1, image.height >> 1)
  const data = Buffer.alloc(width * height * 4)
  const stride = image.width * 4
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const top = y * 2 * stride + x * 2 * 4
      const bottom = top + stride
      for (let c = 0; c < 4; c += 1) {
        data[(y * width + x) * 4 + c] = (image.data[top + c] + image.data[top + 4 + c] + image.data[bottom + c] + image.data[bottom + 4 + c]) >> 2
      }
    }
  }
  return { width, height, data }
}

/** 把截图变成目标尺寸的像素：超采样过的降一半，尺寸刚好就原样用。 */
function fitFrame(png, width, height) {
  const image = decodePng(png)
  if (image.width === width * 2 && image.height === height * 2) return downscale2(image)
  return image
}

/** 模型没交出可用页面时的兜底：拿同一张静态画面慢慢推近。 */
export function motionFallback(prompt, { width, height } = MOTION_SIZE, seconds = MOTION_SECONDS) {
  const base = sceneFallback(prompt, 'cover', { width, height })
  const drift = `<style>#stage{animation:md-motion-drift ${seconds}s ease-in-out infinite alternate}@keyframes md-motion-drift{from{transform:scale(1.02)}to{transform:scale(1.1) translate3d(-1.2%, -1%, 0)}}</style>`
  return base.replace(/<\/head>/i, `${drift}</head>`)
}

/**
 * 按时间点逐帧截图。并发跑几个浏览器实例，免得 20 多帧排一分钟队。
 * @param {string} html - 页面。
 * @param {{width: number, height: number, times: number[], browser?: string, signal?: AbortSignal, render?: Function, concurrency?: number}} options
 * @returns {Promise<Array<{width: number, height: number, data: Buffer}>>} 与 times 一一对应的像素。
 */
export async function renderFrames(html, { width, height, times, browser, signal, render, concurrency = 4 }) {
  if (typeof render === 'function') {
    const shots = await Promise.all(times.map(time => render(seekHtml(html, { time }), { width, height, signal })))
    return shots.map(shot => fitFrame(shot, width, height))
  }
  const exe = browser || findBrowser()
  if (!exe) throw Object.assign(new Error(tr('没找到 Chrome 或 Edge。装一个浏览器，或在设置里填上它的可执行文件路径')), { permanent: true })
  const frames = new Array(times.length)
  let next = 0
  const draw = async () => {
    while (next < times.length) {
      const index = next
      next += 1
      const dir = await mkdtemp(join(tmpdir(), 'media-desk-frame-'))
      try {
        const page = join(dir, 'frame.html')
        const shot = join(dir, 'frame.png')
        await writeFile(page, hardenHtml(seekHtml(html, { time: times[index] })), 'utf8')
        const common = { profile: join(dir, 'profile'), page, shot, width, height, timeoutMs: RENDER_TIMEOUT_MS, signal, scale: MOTION_SCALE }
        try {
          await runBrowser(exe, { ...common, headless: '--headless=new' })
        } catch (err) {
          if (signal?.aborted) throw err
          await runBrowser(exe, { ...common, headless: '--headless' })
        }
        signal?.throwIfAborted()
        frames[index] = fitFrame(await readFile(shot), width, height)
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, times.length) }, draw))
  return frames
}

/**
 * 用文本模型生成一段循环动效（APNG，<img> 就能播）。
 * @param {object} options
 * @param {string} options.prompt - 画面描述。
 * @param {number} [options.seconds] - 循环周期。
 * @param {number} [options.frames] - 帧数，越多越顺、文件越大。
 * @param {Function} [options.callText] - 调用宿主文本模型。
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.render] - 测试用的截图替身。
 * @param {string} [options.browser]
 */
export async function generateWebMotion({ prompt, seconds = MOTION_SECONDS, frames = MOTION_FRAMES, callText, signal, render, browser }) {
  const size = MOTION_SIZE
  let html = null
  let note = null
  if (typeof callText === 'function') {
    try {
      const { system, user } = motionMessages(prompt, size, seconds)
      const timeout = AbortSignal.timeout(180_000)
      const { text } = await callText({ system, user, maxTokens: 7000, light: true, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      html = extractHtml(text)
      if (!html) note = tr('模型没有交出完整的网页，先用内置动效')
    } catch (err) {
      if (signal?.aborted) throw err
      note = err?.message || tr('模型没连上，先用内置动效')
    }
  }
  const source = html ?? motionFallback(prompt, size, seconds)
  const times = Array.from({ length: frames }, (_, i) => Number(((i * seconds) / frames).toFixed(3)))
  const shots = await renderFrames(source, { width: size.width, height: size.height, times, browser, signal, render })
  let kept = shots
  let delay = Math.round((seconds * 1000) / frames)
  let buffer = encodeApng(kept, { delayMs: delay, loops: 0 })
  // 太大就隔帧丢一半（时长不变，帧率减半），直到达标或到下限
  while (buffer.length > MAX_MOTION_BYTES && kept.length > MIN_MOTION_FRAMES) {
    kept = kept.filter((_, index) => index % 2 === 0)
    delay *= 2
    buffer = encodeApng(kept, { delayMs: delay, loops: 0 })
  }
  return { buffer, ext: '.png', width: kept[0].width, height: kept[0].height, frames: kept.length, seconds, html: source, scene: html ? 'model' : 'fallback', note }
}
