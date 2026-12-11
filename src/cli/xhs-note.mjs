#!/usr/bin/env node
// 小红书图文流水线：把一段文本做成 3:4 图文卡片，可选直接填进/发布到创作服务平台。
// 设计成「脚本先跑、人能验」：默认只生成图片，带 --publish 才打开浏览器，带 --submit 才点发布。
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dshHome } from '../store.js'
import { findBrowser } from '../web-image.js'
import { DEFAULT_TAGS, normalizeNote, noteFromText } from '../publish/note.js'
import { renderNoteCards, TEMPLATES } from '../publish/cards.js'
import { NotePublisher } from '../publish/xhs.js'

const USAGE = `用法：
  xhs-note --note <note.json> [--out <目录>] [--publish] [--submit]
  xhs-note --text <正文.md>   [--out <目录>] [--publish] [--submit]
  xhs-note --check             // 只看浏览器和登录态
  xhs-note --login             // 打开扫码登录

选项：
  --note <path>     结构化 note（{title,kicker,subtitle,desc,tags,ending,pages:[{heading,body}]}）
  --text <path>     纯文本/Markdown，按小标题自动分页
  --out <dir>       卡片输出目录（默认 ~/Documents/自媒体工作台/每日AI汇总-图文/YYYY-MM-DD）
  --date <YYYY-MM-DD>  期号与日期（默认今天）
  --brand <name>    栏目名（默认「每日 AI 速览」）
  --template <name> 图片模板：journal（期刊米白）/ tech（暗色科技）/ note（手帐便签）/ bold（大字报红黑）
  --title <text>    覆盖标题
  --publish         生成后填入小红书创作页（不点发布）
  --submit          生成后直接点发布
  --probe           只自检「发布」按钮找不找得到（不点），用于发布前演练
  --wait-verify <s> 点发布后若要求扫码验证，保持窗口等多少秒（默认 0=不等）
  --qr <path>       扫码弹层出现时，把二维码存成 PNG（方便直接发到聊天里扫）
  --browser <path>  指定 Chrome/Edge
  --port <n>        DevTools 端口（默认 9333）
输出：最后一行 stdout 是 JSON 结果，过程日志在 stderr。`

function parseArgs(argv) {
  const options = { frames: [], publish: false, submit: false, probe: false, check: false, login: false, waitVerify: 0 }
  const alias = { text: 'text', note: 'note', out: 'out', date: 'date', brand: 'brand', title: 'title', browser: 'browser', port: 'port', issue: 'issue', template: 'template' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') { options.help = true; continue }
    if (arg === '--publish') { options.publish = true; continue }
    if (arg === '--submit') { options.submit = true; options.publish = true; continue }
    if (arg === '--probe') { options.probe = true; options.publish = true; continue }
    if (arg === '--wait-verify') { options.waitVerify = Number(argv[++i] || 0); continue }
    if (arg === '--qr') { options.qrPath = argv[++i] || ''; continue }
    if (arg.startsWith('--wait-verify=')) { options.waitVerify = Number(arg.slice(14) || 0); continue }
    if (arg === '--check') { options.check = true; continue }
    if (arg === '--login') { options.login = true; continue }
    const match = /^--([a-z]+)(?:=(.*))?$/.exec(arg)
    if (!match) throw new Error(`看不懂的参数：${arg}`)
    const [, key, inline] = match
    const field = alias[key]
    if (!field) throw new Error(`不支持的参数：--${key}`)
    const value = inline ?? argv[++i]
    if (value === undefined) throw new Error(`--${key} 需要值`)
    options[field] = value
  }
  return options
}

function today(zone = 'Asia/Shanghai') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function issueNumber(date) {
  const start = Date.UTC(Number(date.slice(0, 4)), 0, 1)
  const day = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
  return String(Math.round((day - start) / 86_400_000) + 1).padStart(3, '0')
}

const log = message => process.stderr.write(`${message}\n`)

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) { log(USAGE); return { ok: true, help: true } }
  if (!options.note && !options.text && !options.check && !options.login) throw new Error(`缺少 --note 或 --text\n\n${USAGE}`)

  const root = join(dshHome(), 'media-desk')
  const date = options.date || today()
  const brand = options.brand || '每日 AI 速览'
  const publisher = new NotePublisher(root)
  if (options.browser) publisher.bridge.chromePath = options.browser
  if (options.port) publisher.bridge.port = Number(options.port)

  if (options.check || options.login) {
    const result = options.login ? await publisher.login() : await publisher.check()
    return { ...result, date }
  }

  const source = options.note ? JSON.parse(await readFile(options.note, 'utf8')) : await readFile(options.text, 'utf8')
  const note = normalizeNote(typeof source === 'string' ? { ...noteFromText(source, { kicker: `第 ${issueNumber(date)} 期 · AI 速览` }), text: source } : source)
  if (options.title) note.title = options.title

  const outDir = options.out ? String(options.out) : join(homedir(), 'Documents', '自媒体工作台', '每日AI汇总-图文', date)
  await mkdir(outDir, { recursive: true })
  log(`渲染 ${note.pages.length + 2} 张卡片 → ${outDir}`)
  const template = options.template || source.template || 'journal'
  if (!TEMPLATES.includes(template)) throw new Error(`未知模板 ${template}，可选：${TEMPLATES.join(' / ')}`)
  const rendered = await renderNoteCards({ note, outDir, brand, date, issue: issueNumber(date), template, browser: findBrowser() })
  // 顺手存一份 note，明天改文案时可以直接复用结构
  await writeFile(join(outDir, 'note.json'), `${JSON.stringify(note, null, 2)}\n`, 'utf8')
  log(`已生成 ${rendered.files.length} 张图片`)

  // 正文没写标签时用常规话题盘兜底：小红书不带话题几乎没有自然流量
  if (!note.tags?.length) note.tags = DEFAULT_TAGS.slice()
  const result = { ok: true, date, dir: rendered.dir, files: rendered.files, title: note.title, tags: note.tags, published: false }
  if (options.publish) {
    log(options.submit ? '填入创作页并点发布' : '填入创作页（不点发布）')
    const published = await publisher.publish({ note, files: rendered.files, submit: options.submit, probe: options.probe, waitVerify: options.waitVerify, qrPath: options.qrPath, log })
    Object.assign(result, published)
    // 发出去才落标记：同一天再有别的任务跑（比如「只填不发」的复核任务），看这个文件就知道该跳过
    if (published.published) {
      await writeFile(join(outDir, 'published.json'), `${JSON.stringify({ at: new Date().toISOString(), url: published.url || '', title: note.title, files: rendered.files.length }, null, 2)}\n`, 'utf8')
      log('已写入发布标记 published.json')
    }
  }
  return result
}

main()
  .then(result => { process.stdout.write(`${JSON.stringify(result)}\n`) })
  .catch(error => {
    process.stderr.write(`失败：${error?.message || error}\n`)
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(error?.message || error) })}\n`)
    process.exitCode = 1
  })
