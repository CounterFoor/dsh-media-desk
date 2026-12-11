// 小红书发布的收口：打开创作页 → 上传图片 → 填标题正文 → 发布。
// 复用 publish/recipes.js 里的选择器配方和 publish/browser.js 的 DevTools 通道，
// 所以界面和「发布」面板走的是同一条路，改版时只用改配方。
import { Accounts } from './accounts.js'
import { BrowserBridge } from './browser.js'
import { RECIPES, loginCookie } from './recipes.js'
import { notePayload } from './note.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export class NotePublisher {
  /** @param {string} root - `$DSH_HOME/media-desk`。 */
  constructor(root) {
    this.root = root
    this.accounts = new Accounts(root)
    this.bridge = new BrowserBridge(root)
  }

  async settings() {
    const saved = await this.accounts.settings()
    this.bridge.chromePath = saved.chromePath || ''
    this.bridge.port = Number(saved.chromePort) || 9333
    return saved
  }

  /** 只读探测：浏览器能不能开、小红书是否已登录，不上传任何东西。 */
  async check() {
    await this.settings()
    const recipe = RECIPES.xhs
    const tab = await this.bridge.open(recipe.home)
    await tab.waitFor('document.body', { timeout: 30_000, label: '创作页' }).catch(() => {})
    const cookies = await tab.cookies([recipe.domain])
    const login = loginCookie('xhs', cookies)
    const url = await tab.eval('location.href').catch(() => recipe.home)
    tab.close()
    return { ok: true, loggedIn: login.ready, url, cookies: login.summary }
  }

  /** 打开登录页，等用户扫码；拿到 web_session 就存下来。 */
  async login({ timeoutMs = 300_000 } = {}) {
    await this.settings()
    const recipe = RECIPES.xhs
    const tab = await this.bridge.open(recipe.login)
    const started = Date.now()
    for (;;) {
      const cookies = await tab.cookies([recipe.domain])
      const login = loginCookie('xhs', cookies)
      if (login.ready) {
        await this.accounts.set('xhs', { cookie: Object.fromEntries(cookies.map(cookie => [cookie.name, cookie.value])), cookieNames: recipe.cookieNames, verified: true, detail: '登录成功', checkedAt: new Date().toISOString() })
        tab.close()
        return { ok: true, loggedIn: true }
      }
      if (Date.now() - started > timeoutMs) {
        tab.close()
        throw new Error('等待扫码超时，请重新运行并尽快扫码')
      }
      await sleep(3000)
    }
  }

  /**
   * 发布一条图文。默认只填好不点发布（和界面上的「先填好、人工确认」一致）。
   * @param {object} options
   * @param {object} options.note - normalizeNote 的结果。
   * @param {string[]} options.files - 图片路径（按顺序）。
   * @param {boolean} [options.submit] - 是否真的点「发布」。
   * @param {(message: string) => void} [options.log]
   */
  async publish({ note, files, submit = false, probe = false, waitVerify = 0, qrPath = '', log = () => {} }) {
    if (!files?.length) throw new Error('没有可上传的图片')
    await this.settings()
    const recipe = RECIPES.xhs
    const payload = { ...notePayload(note), images: files }
    log(`打开小红书创作页，准备上传 ${files.length} 张图片`)
    const tab = await this.bridge.open(recipe.home)
    try {
      await tab.waitFor('document.body', { timeout: 30_000, label: '创作页' }).catch(() => {})
      const cookies = await tab.cookies([recipe.domain])
      const login = loginCookie('xhs', cookies)
      if (!login.ready) throw new Error('小红书还没有登录，先运行一次 --login 扫码')
      const filled = await recipe.fill(tab, payload, files, log)
      const url = await tab.eval('location.href').catch(() => recipe.home)
      // 图传上去了但标题/正文没填进去 = 这条笔记不完整，不能报成功
      if (filled.missing?.length) {
        return { ok: false, published: false, filled, url, detail: `自动填入失败：${filled.missing.join('、')}没有填上，请到创作页手动补` }
      }
      if (probe) {
        const found = await recipe.probeSubmit(tab)
        const box = found?.box
        const size = box ? `${Math.round(box[2] - box[0])}×${Math.round(box[5] - box[1])}` : ''
        const detail = found?.found
          ? `自检通过：找到「发布」按钮（${size}，disabled=${Boolean(found.disabled)}），本次未点击`
          : found?.disabled
            ? '自检：找到「发布」按钮但仍是禁用态（图片可能还没传完）'
            : '自检失败：页面上找不到「发布」按钮'
        return { ok: Boolean(found?.found), published: false, filled, url, detail, probe: found }
      }
      if (!submit) return { ok: true, published: false, filled, url, detail: '已填入创作页，请人工确认后发布' }
      log('点击发布')
      const result = await recipe.submit(tab, log, { waitMs: waitVerify, qrPath })
      if (!result.published) {
        const shot = `${process.env.TEMP || process.env.TMP || '.'}/xhs-publish-failed.png`
        await tab.screenshot(shot).catch(() => {})
        const why = result.needScan
          ? '点了发布后小红书要求扫码验证，等不到扫码或扫完仍未发出'
          : '点了发布但页面没跳走，可能没发出去'
        return { ok: false, published: false, filled, url: result.url || url, detail: `${why}；截图在 ${shot}` }
      }
      return { ok: true, published: true, url: result.url, filled, detail: '已发布' }
    } finally {
      tab.close()
    }
  }
}
