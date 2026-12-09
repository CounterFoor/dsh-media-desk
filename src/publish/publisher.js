// 发布调度：账号、预览、推送任务、浏览器助手、发布包。
// 这里不信任任何前端传来的路径或平台名，全部走白名单和素材库解析。
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { tr } from '../i18n.js'
import { Accounts, cookieSummary, cookieString, cookieValue, parseCookie } from './accounts.js'
import { BilibiliClient } from './bilibili.js'
import { BrowserBridge } from './browser.js'
import { MediaLibrary } from './media.js'
import { exportPackage } from './package.js'
import { LIMITS, PLATFORMS, PLATFORM_IDS, isVideoMedia, itemToDocument, platformsFor, renderPlatform, validatePlatform } from './model.js'
import { RECIPES } from './recipes.js'
import { WechatClient } from './wechat.js'

const JOB_LIMIT = 30

function nowIso() {
  return new Date().toISOString()
}

function openPath(path) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
  execFile(command, [path], () => {})
}

function mask(value, keep = 4) {
  const text = String(value ?? '')
  if (!text) return ''
  if (text.length <= keep * 2) return '••••'
  return `${text.slice(0, keep)}••••${text.slice(-keep)}`
}

export class Publisher {
  /**
   * @param {{root: string, store: object, filesDir: string, assetsDir: string, exportDir?: () => string}} options - 数据目录、状态仓库、素材目录。
   */
  constructor({ root, store, filesDir, assetsDir, exportDir }) {
    this.root = root
    this.store = store
    this.filesDir = filesDir
    this.exportDir = exportDir
    this.accounts = new Accounts(root)
    this.media = new MediaLibrary({ root, filesDir, assetsDir })
    this.bridge = new BrowserBridge(root)
    this.jobs = []
    this.seq = 0
    this.running = 0
  }

  // ---------------------------------------------------------------- 状态

  async publicAccount(platform) {
    const spec = PLATFORMS[platform]
    const account = await this.accounts.get(platform)
    const settings = await this.accounts.settings()
    const base = {
      id: platform,
      name: spec.name,
      short: spec.short,
      kind: spec.content,
      accepts: spec.content,
      canSync: Boolean(RECIPES[platform]),
      canApi: platform === 'wechat' || platform === 'bilibili',
      transport: spec.transport,
      home: spec.home,
      note: spec.note,
      limits: LIMITS[platform] ?? {},
      authorized: false,
      verified: false,
      accountName: '',
      detail: '',
      checkedAt: null,
      mask: '',
    }
    if (!account) return base
    if (platform === 'wechat') {
      return {
        ...base,
        authorized: true,
        verified: Boolean(account.verified),
        accountName: account.name ?? '',
        detail: account.name ? tr('已连接公众号 {name}', { name: account.name }) : tr('AppID 已保存'),
        checkedAt: account.checkedAt ?? account.updatedAt ?? null,
        mask: mask(account.appid),
        appid: account.appid ?? '',
        author: account.author ?? settings.author,
      }
    }
    const summary = cookieSummary(account.cookie, RECIPES[platform]?.cookieNames ?? [])
    return {
      ...base,
      authorized: true,
      verified: Boolean(account.verified),
      accountName: account.name ?? '',
      detail: account.name ? tr('已登录：{name}', { name: account.name }) : tr('Cookie 已保存（{count} 项）', { count: summary.count }),
      checkedAt: account.checkedAt ?? account.updatedAt ?? null,
      mask: '',
    }
  }

  async status() {
    const settings = await this.accounts.settings()
    const state = await this.store.read()
    const platforms = []
    for (const id of PLATFORM_IDS) platforms.push(await this.publicAccount(id))
    const browser = await this.bridge.status().catch(error => ({ running: false, error: String(error?.message ?? error) }))
    return {
      platforms,
      settings: {
        author: settings.author,
        autoSubmit: Boolean(settings.autoSubmit),
        exportDir: settings.exportDir || this.exportDir?.() || '',
        defaultExportDir: this.exportDir?.() || '',
        chromePath: settings.chromePath,
        chromePort: settings.chromePort,
      },
      browser: { ...browser, port: settings.chromePort, profile: this.bridge.profileDir() },
      jobs: this.jobs.slice(0, JOB_LIMIT),
      library: this.library(state),
    }
  }

  library(state) {
    const items = Array.isArray(state?.items) ? state.items : []
    return items
      .filter(item => item && (item.production?.article || item.media?.src || String(item.body ?? '').trim()))
      .map(item => {
        const video = isVideoMedia(item.media, item)
        const kind = video ? 'video' : item.production?.article ? 'article' : 'note'
        return {
          id: item.id,
          title: item.title ?? '',
          kind,
          status: item.status ?? 'idea',
          updatedAt: item.updatedAt ?? item.createdAt ?? null,
          thumb: item.cover?.src ?? item.media?.poster ?? item.production?.cover?.src ?? null,
          platforms: platformsFor(kind),
          hasArticle: Boolean(item.production?.article),
          hasVideo: video,
        }
      })
  }

  // ---------------------------------------------------------------- 账号

  async login(platform, input = {}) {
    if (!PLATFORM_IDS.includes(platform)) throw new Error(tr('未知平台'))
    const settings = await this.accounts.settings()
    if (platform === 'wechat') {
      const appid = String(input.appid ?? '').trim()
      const secret = String(input.secret ?? '').trim()
      if (!appid || !secret) throw new Error(tr('请填写公众号 AppID 和 AppSecret'))
      const client = new WechatClient({ appid, secret })
      const info = await client.check()
      await this.accounts.set('wechat', {
        appid,
        secret,
        name: info?.info?.name ?? '',
        author: String(input.author ?? settings.author ?? '').trim(),
        verified: true,
        checkedAt: nowIso(),
      })
      return this.status()
    }

    const cookieInput = String(input.cookie ?? '').trim()
    if (!cookieInput) throw new Error(tr('请粘贴 Cookie，或用「打开登录窗口」后读取登录态'))
    const jar = parseCookie(cookieInput)
    const names = RECIPES[platform]?.cookieNames ?? []
    const summary = cookieSummary(jar, names)
    if (!summary.ready) throw new Error(tr('Cookie 里没有 {names}，请重新登录后再复制', { names: names.join(' / ') }))

    let verified = false
    let name = ''
    let detail = ''
    try {
      const check = await this.verifyCookie(platform, jar)
      verified = Boolean(check?.ok)
      name = check?.name ?? ''
      detail = check?.detail ?? ''
    } catch (error) {
      detail = String(error?.message ?? error)
    }
    const exists = await this.accounts.get(platform)
    await this.accounts.set(platform, {
      cookie: jar,
      cookieNames: summary.present,
      verified,
      name,
      detail,
      checkedAt: nowIso(),
      author: exists?.author ?? '',
    })
    return this.status()
  }

  /** Cookie 的有效性检查，能查就查，查不到不算失败。 */
  async verifyCookie(platform, jar) {
    const cookie = cookieString(jar)
    const headers = {
      cookie,
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      accept: 'application/json, text/plain, */*',
    }
    if (platform === 'bilibili') {
      const info = await new BilibiliClient({ cookie }).check()
      return info?.ok ? { ok: true, name: info.info?.name ?? '', detail: info.info?.mid ? `UID ${info.info.mid}` : '' } : { ok: false, detail: tr('B 站返回未登录') }
    }
    if (platform === 'zhihu') {
      const res = await fetch('https://www.zhihu.com/api/v4/me', { headers, signal: AbortSignal.timeout(12_000) })
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` }
      const data = await res.json().catch(() => null)
      return data?.name ? { ok: true, name: data.name, detail: data.url_token ? `@${data.url_token}` : '' } : { ok: false, detail: tr('知乎没有返回账号信息') }
    }
    if (platform === 'douyin') {
      const res = await fetch('https://creator.douyin.com/web/api/media/user/info/', { headers, signal: AbortSignal.timeout(12_000) })
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` }
      const data = await res.json().catch(() => null)
      const name = data?.user_info?.nickname ?? data?.data?.nickname ?? ''
      return name ? { ok: true, name, detail: '' } : { ok: false, detail: tr('抖音没有返回账号信息') }
    }
    const value = cookieValue(jar, RECIPES[platform]?.cookieNames ?? [])
    return { ok: Boolean(value), detail: tr('已保存，发布时会打开浏览器校验') }
  }

  async logout(platform) {
    if (!PLATFORM_IDS.includes(platform)) throw new Error(tr('未知平台'))
    await this.accounts.remove(platform)
    return this.status()
  }

  async updateSettings(patch = {}) {
    const clean = {}
    if ('author' in patch) clean.author = String(patch.author ?? '').trim().slice(0, 40)
    if ('autoSubmit' in patch) clean.autoSubmit = Boolean(patch.autoSubmit)
    if ('exportDir' in patch) clean.exportDir = String(patch.exportDir ?? '').trim()
    if ('chromePath' in patch) clean.chromePath = String(patch.chromePath ?? '').trim()
    if ('chromePort' in patch) clean.chromePort = Number(patch.chromePort) || 9333
    await this.accounts.updateSettings(clean)
    return this.status()
  }

  // ---------------------------------------------------------------- 浏览器助手

  async openBrowser(platform) {
    if (!PLATFORM_IDS.includes(platform)) throw new Error(tr('未知平台'))
    const spec = PLATFORMS[platform]
    const recipe = RECIPES[platform]
    const url = recipe?.login ?? recipe?.home ?? spec.home
    if (!url) throw new Error(tr('这个平台不需要浏览器登录'))
    const settings = await this.accounts.settings()
    this.applyBrowserSettings(settings)
    const tab = await this.bridge.open(url)
    return { ok: true, url: tab.url?.() ?? url, port: settings.chromePort }
  }

  async syncBrowser(platform) {
    if (!RECIPES[platform]) throw new Error(tr('这个平台需要通过 AppID 接入'))
    const settings = await this.accounts.settings()
    this.applyBrowserSettings(settings)
    const recipe = RECIPES[platform]
    const tab = await this.bridge.open(recipe.home)
    await tab.waitFor('document.readyState === "complete"', { timeout: 40_000, label: tr('页面') }).catch(() => {})
    const cookies = await tab.cookies(recipe.domainList ?? [recipe.domain])
    const jar = {}
    for (const cookie of cookies) jar[cookie.name] = cookie.value
    const summary = cookieSummary(jar, recipe.cookieNames)
    if (!summary.ready) throw new Error(tr('浏览器里还没有登录 {platform}，请先在打开的窗口登录', { platform: recipe.name }))
    const check = await this.verifyCookie(platform, jar).catch(error => ({ ok: false, detail: String(error?.message ?? error) }))
    await this.accounts.set(platform, {
      cookie: jar,
      cookieNames: summary.present,
      verified: Boolean(check?.ok),
      name: check?.name ?? '',
      detail: check?.detail ?? '',
      checkedAt: nowIso(),
    })
    return this.status()
  }

  applyBrowserSettings(settings) {
    this.bridge.port = Number(settings?.chromePort) || 9333
    this.bridge.chromePath = String(settings?.chromePath ?? '')
  }

  async browserShutdown() {
    await this.bridge.shutdown()
    return this.status()
  }

  // ---------------------------------------------------------------- 预览与打包

  async item(itemId) {
    const state = await this.store.read()
    const item = (state.items ?? []).find(row => row.id === itemId)
    if (!item) throw new Error(tr('找不到这条内容，可能已被删除'))
    return item
  }

  async preview({ itemId, platform }) {
    if (!PLATFORM_IDS.includes(platform)) throw new Error(tr('未知平台'))
    const item = await this.item(itemId)
    const settings = await this.accounts.settings()
    const doc = itemToDocument(item, { author: settings.author })
    const rendered = renderPlatform(platform, doc)
    const validation = validatePlatform(platform, rendered, doc)
    return {
      itemId,
      platform,
      name: PLATFORMS[platform].name,
      kind: doc.kind,
      payload: rendered.payload,
      notes: rendered.notes,
      validation,
      source: { title: item.title, status: item.status },
    }
  }

  async package({ itemId, platform }) {
    if (!PLATFORM_IDS.includes(platform)) throw new Error(tr('未知平台'))
    const item = await this.item(itemId)
    const settings = await this.accounts.settings()
    const doc = itemToDocument(item, { author: settings.author })
    const rendered = renderPlatform(platform, doc, { autoTrim: true })
    const pkg = await exportPackage({ doc, platform, rendered, media: this.media, exportDir: settings.exportDir || this.exportDir?.() })
    openPath(pkg.dir)
    return { ...pkg, opened: true }
  }

  // ---------------------------------------------------------------- 推送任务

  async push({ itemId, platforms = [], options = {} }) {
    const item = await this.item(itemId)
    const settings = await this.accounts.settings()
    const doc = itemToDocument(item, { author: settings.author })
    const allowed = platformsFor(doc.kind)
    const targets = (Array.isArray(platforms) ? platforms : []).filter(id => PLATFORM_IDS.includes(id))
    const invalid = targets.filter(id => !allowed.includes(id))
    if (invalid.length) throw new Error(tr('{kind} 不能推到 {platforms}', { kind: doc.kind, platforms: invalid.map(id => PLATFORMS[id].name).join('、') }))
    if (!targets.length) throw new Error(tr('至少选一个平台'))

    const job = {
      id: `job-${Date.now()}-${++this.seq}`,
      itemId,
      title: doc.title,
      kind: doc.kind,
      status: 'running',
      createdAt: nowIso(),
      finishedAt: null,
      autoSubmit: Boolean(options.autoSubmit || settings.autoSubmit),
      targets: targets.map(id => ({
        platform: id,
        name: PLATFORMS[id].name,
        status: 'queued',
        detail: '',
        url: '',
        dir: '',
        startedAt: null,
        finishedAt: null,
      })),
      log: [],
    }
    this.jobs.unshift(job)
    if (this.jobs.length > JOB_LIMIT) this.jobs.length = JOB_LIMIT
    this.running += 1
    this.runJob(job, doc, options).catch(error => {
      job.status = 'error'
      job.error = String(error?.message ?? error)
      job.finishedAt = nowIso()
    }).finally(() => {
      this.running -= 1
    })
    return { job }
  }

  jobLog(job, name, message) {
    const entry = { at: nowIso(), platform: name, message: String(message) }
    job.log.push(entry)
    if (job.log.length > 200) job.log.shift()
  }

  async runJob(job, doc, options) {
    for (const target of job.targets) {
      target.status = 'running'
      target.startedAt = nowIso()
      job.current = target.platform
      const render = renderPlatform(target.platform, doc, { autoTrim: true })
      const validation = validatePlatform(target.platform, render, doc)
      if (!validation.ok) {
        target.status = 'error'
        target.detail = validation.errors.join('；')
        target.finishedAt = nowIso()
        this.jobLog(job, target.name, target.detail)
        continue
      }
      try {
        const result = await this.publishOne(job, target.platform, doc, render, validation, options)
        Object.assign(target, result, { finishedAt: nowIso() })
        this.jobLog(job, target.name, target.detail || tr('完成'))
      } catch (error) {
        target.status = 'error'
        target.detail = String(error?.message ?? error)
        target.finishedAt = nowIso()
        this.jobLog(job, target.name, target.detail)
      }
      job.current = null
    }
    job.finishedAt = nowIso()
    const statuses = job.targets.map(target => target.status)
    job.status = statuses.every(status => status === 'ok' || status === 'ready') ? 'done' : statuses.some(status => status === 'ok' || status === 'ready') ? 'partial' : 'error'
    await this.recordDrafts(job).catch(() => {})
  }

  async publishOne(job, platform, doc, render, validation, options) {
    const account = await this.accounts.get(platform)
    const settings = await this.accounts.settings()
    const canApi = Boolean(account) && (platform === 'wechat' || (platform === 'bilibili' && doc.kind === 'video'))
    if (platform === 'wechat' && canApi) return this.publishWechat(job, account, doc, render, validation)
    if (platform === 'bilibili' && canApi && doc.kind === 'video') return this.publishBilibili(job, account, doc, render, validation)
    if (account && RECIPES[platform]) return this.publishBrowser(job, platform, doc, render, validation, options)

    const pkg = await exportPackage({ doc, platform, rendered: render, media: this.media, exportDir: settings.exportDir || this.exportDir?.() })
    return { status: 'ready', detail: tr('还没有登录，已导出发布包：{dir}', { dir: pkg.dir }), dir: pkg.dir }
  }

  // 公众号：上传正文图 → 上传封面 → 新建草稿 → 提交发表 → 等结果
  async publishWechat(job, account, doc, render, validation) {
    const payload = render.payload
    const client = new WechatClient({ appid: account.appid, secret: account.secret })
    const urlMap = new Map()
    const images = [...new Set([...(payload.images ?? []), doc.cover?.src].filter(Boolean))]
    let index = 0
    for (const src of images) {
      index += 1
      const hit = await this.media.read(src).catch(() => null)
      if (!hit) continue
      this.jobLog(job, '公众号', tr('上传第 {n} 张图片', { n: index }))
      const url = await client.uploadArticleImage(hit.buffer, hit.filename)
      if (url) urlMap.set(src, url)
    }
    const content = String(payload.contentHtml ?? '').replace(/src="([^"]+)"/g, (match, src) => {
      const url = urlMap.get(src)
      return url ? `src="${url}"` : match
    })
    let thumb = ''
    const cover = doc.cover?.src ?? payload.cover ?? images[0]
    if (cover) {
      const hit = await this.media.read(cover).catch(() => null)
      if (hit) thumb = await client.uploadThumb(hit.buffer, hit.filename)
    }
    if (!thumb) throw new Error(tr('公众号需要封面图，请先给这条内容设置封面'))
    const draft = await client.addDraft({
      title: payload.title,
      author: String(payload.author ?? '').slice(0, 16),
      digest: String(payload.digest ?? '').slice(0, 120),
      content,
      thumb_media_id: thumb,
      need_open_comment: 0,
      only_fans_can_comment: 0,
    })
    this.jobLog(job, '公众号', tr('草稿已创建：{id}', { id: draft.media_id }))
    const published = await client.submit(draft)
    this.jobLog(job, '公众号', tr('已提交发表，等待审核'))
    const result = await client.waitPublished(published).catch(error => ({ ok: false, pending: true, error: String(error?.message ?? error) }))
    return {
      status: 'ok',
      detail: result.ok ? tr('已发表') : (result.pending ? tr('已提交发表队列，请在公众号后台确认') : (result.error ?? tr('已提交发布'))),
      url: result.articleId ? `https://mp.weixin.qq.com/s/${result.articleId}` : 'https://mp.weixin.qq.com/',
      dir: '',
    }
  }

  // B 站：预上传 → upos 上传 → 提交稿件
  async publishBilibili(job, account, doc, render, validation) {
    const client = new BilibiliClient({ cookie: account.cookie })
    const info = await client.check()
    if (!info?.ok) throw new Error(tr('B 站登录已失效，请重新登录'))
    const videoSrc = doc.media.video?.src
    const file = await this.media.resolve(videoSrc)
    if (!file) throw new Error(tr('找不到视频文件，请重新上传素材'))
    const size = (await stat(file.path).catch(() => ({ size: 0 }))).size
    if (!size) throw new Error(tr('视频文件是空的'))
    this.jobLog(job, 'B站', tr('准备上传 {size} MB', { size: Math.round(size / 1024 / 1024) }))
    const uploaded = await client.uploadFile(file.path, (percent, message) => {
      if (message) this.jobLog(job, 'B站', message)
    })
    let cover = ''
    const coverSrc = doc.media.video?.poster ?? doc.cover?.src
    if (coverSrc) {
      const hit = await this.media.read(coverSrc).catch(() => null)
      if (hit) cover = await client.uploadCover(hit.path).catch(() => '')
    }
    const seconds = doc.media.video?.seconds ?? 0
    const added = await client.submit({
      title: render.payload.title,
      desc: render.payload.desc,
      tag: render.payload.tag,
      filename: uploaded.filename,
      cover,
      duration: seconds,
    })
    return {
      status: 'ok',
      detail: tr('已提交，等待转码和审核'),
      url: added.bvid ? `https://www.bilibili.com/video/${added.bvid}` : 'https://member.bilibili.com/platform/upload-manager/article',
    }
  }

  // 知乎 / 小红书 / 抖音：用本机 Chrome 打开创作页填表；默认不点发布
  async publishBrowser(job, platform, doc, render, validation, options) {
    const recipe = RECIPES[platform]
    const settings = await this.accounts.settings()
    this.applyBrowserSettings(settings)
    this.jobLog(job, recipe.name, tr('打开创作页'))
    const tab = await this.bridge.open(recipe.home)
    await tab.waitFor('document.readyState === "complete"', { timeout: 40_000, label: tr('创作页') }).catch(() => {})
    await tab.waitFor('document.body', { timeout: 20_000, label: tr('页面内容') }).catch(() => {})
    const files = await this.localFiles(doc, platform)
    this.jobLog(job, recipe.name, tr('填入标题和正文'))
    await recipe.fill(tab, render.payload, files, message => this.jobLog(job, recipe.name, message))
    if (options.autoSubmit || settings.autoSubmit) {
      this.jobLog(job, recipe.name, tr('点击发布'))
      await recipe.submit(tab, message => this.jobLog(job, recipe.name, message))
      return { status: 'ok', detail: tr('已点击发布，请在浏览器里确认结果'), url: tab.url?.() ?? recipe.home }
    }
    return { status: 'ready', detail: tr('内容已填入浏览器，请确认后手动发布'), url: tab.url?.() ?? recipe.home }
  }

  async localFiles(doc, platform) {
    const files = []
    if (doc.kind === 'video' && doc.media.video?.src) {
      const hit = await this.media.resolve(doc.media.video.src)
      if (hit) files.push(hit.path)
      return files
    }
    const images = []
    if (doc.cover?.src) images.push(doc.cover.src)
    for (const image of doc.media.images ?? []) if (image.src) images.push(image.src)
    for (const src of [...new Set(images)].slice(0, LIMITS[platform]?.images ?? 18)) {
      const hit = await this.media.resolve(src).catch(() => null)
      if (hit) files.push(hit.path)
    }
    return files
  }

  async recordDrafts(job) {
    const done = job.targets.filter(target => target.status === 'ok' || target.status === 'ready')
    if (!done.length) return
    await this.store.mutate(tr('记录发布结果'), state => {
      const item = (state.items ?? []).find(row => row.id === job.itemId)
      if (!item) return
      item.drafts = item.drafts ?? {}
      for (const target of done) {
        item.drafts[target.platform] = {
          at: nowIso(),
          status: target.status,
          detail: target.detail,
          url: target.url,
          dir: target.dir,
        }
      }
    }, { undoable: false })
  }

  getJob(jobId) {
    return this.jobs.find(job => job.id === jobId) ?? null
  }

  cancelJob(jobId) {
    const job = this.getJob(jobId)
    if (!job) throw new Error(tr('找不到任务'))
    if (job.status !== 'running') return job
    job.canceled = true
    job.status = 'canceled'
    job.finishedAt = nowIso()
    for (const target of job.targets) {
      if (target.status === 'queued' || target.status === 'running') {
        target.status = 'canceled'
        target.detail = tr('已取消')
        target.finishedAt = nowIso()
      }
    }
    return job
  }

  async close() {
    await this.bridge.shutdown().catch(() => {})
  }
}

export function platformCatalog() {
  return PLATFORM_IDS.map(id => ({ ...PLATFORMS[id], id }))
}

