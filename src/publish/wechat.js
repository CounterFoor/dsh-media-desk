// 微信公众号官方接口：换 token、传图、建草稿、提交发布、查发布状态。
// 微信的错误是 HTTP 200 + errcode，所以每个返回都要自己判。
const API = 'https://api.weixin.qq.com'
const TIMEOUT = 60_000
const TOKEN_ERRORS = new Set([40001, 40014, 42001, 40003])

const HINT = {
  40001: 'access_token 无效，已尝试重新获取；若仍失败请检查 AppSecret',
  40125: 'AppSecret 不正确，请到公众号后台重置后重新填写',
  40164: '调用接口的 IP 不在白名单。请到公众号后台「设置与开发 → 基本配置 → IP 白名单」加入本机公网 IP',
  40007: 'media_id 无效或已过期',
  40009: '图片超过大小限制',
  40013: 'AppID 不正确',
  45009: '接口调用次数超过当日上限',
  45028: '素材数量超过上限',
  48001: '这个接口需要认证的公众号或相应权限',
  53404: '账号未认证，不能发布',
  53503: '该公众号未获得发布接口权限',
}

/** 微信接口错误，带上有用的排查提示。 */
export class WechatError extends Error {
  constructor(errcode, errmsg) {
    const hint = HINT[errcode]
    super(`微信接口错误 ${errcode}：${errmsg || '未知错误'}${hint ? `（${hint}）` : ''}`)
    this.name = 'WechatError'
    this.errcode = Number(errcode)
    this.errmsg = String(errmsg ?? '')
  }
}

const cache = new Map()

async function readJson(res) {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`微信接口返回了非 JSON 内容（HTTP ${res.status}）`)
  }
}

function assertOk(data) {
  if (data && typeof data.errcode === 'number' && data.errcode !== 0) throw new WechatError(data.errcode, data.errmsg)
  return data
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), headers: { accept: 'application/json' } })
  return assertOk(await readJson(res))
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  return assertOk(await readJson(res))
}

async function postForm(url, form) {
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(120_000), body: form })
  return assertOk(await readJson(res))
}

export class WechatClient {
  /**
   * @param {{appid: string, secret: string, fetchImpl?: typeof fetch}} options - 公众号凭证。
   */
  constructor({ appid, secret }) {
    this.appid = String(appid ?? '').trim()
    this.secret = String(secret ?? '').trim()
  }

  cacheKey() {
    return `${this.appid}:${this.secret.slice(-8)}`
  }

  /** @param {boolean} [force] - 忽略缓存重新获取。 */
  async token(force = false) {
    if (!this.appid || !this.secret) throw new Error('还没有填写公众号 AppID 或 AppSecret')
    const key = this.cacheKey()
    const hit = cache.get(key)
    if (!force && hit && hit.expiresAt > Date.now() + 60_000) return hit.token
    let data
    try {
      data = await postJson(`${API}/cgi-bin/stable_token`, { grant_type: 'client_credential', appid: this.appid, secret: this.secret, force_refresh: Boolean(force) })
    } catch (err) {
      // stable_token 需要较新的权限；老公众号退回普通 token 接口
      if (!(err instanceof WechatError) || ![40164, 48001, 40002].includes(err.errcode)) throw err
      data = await getJson(`${API}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(this.appid)}&secret=${encodeURIComponent(this.secret)}`)
    }
    if (!data.access_token) throw new WechatError(data.errcode ?? -1, data.errmsg ?? '没有返回 access_token')
    cache.set(key, { token: data.access_token, expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 7200) * 1000 })
    return data.access_token
  }

  /** 带 token 调接口；token 失效时自动刷新重试一次。 */
  async request(path, { method = 'POST', query = '', body, form } = {}) {
    const run = async (force) => {
      const token = await this.token(force)
      const url = `${API}${path}?access_token=${encodeURIComponent(token)}${query}`
      if (form) return postForm(url, form)
      if (method === 'GET') return getJson(url)
      return postJson(url, body)
    }
    try {
      return await run(false)
    } catch (err) {
      if (err instanceof WechatError && TOKEN_ERRORS.has(err.errcode)) return run(true)
      throw err
    }
  }

  /** 登录校验：换取 token，并尽量读一下公众号资料。 */
  async check() {
    const token = await this.token(true)
    let info = null
    try {
      const data = await getJson(`${API}/cgi-bin/account/getaccountbasicinfo?access_token=${encodeURIComponent(token)}`)
      info = { name: data.nick_name ?? '', avatar: data.head_img ?? '', type: data.account_type ?? null, verified: data.verify_type ?? null }
    } catch {
      // 未认证公众号没有这个接口权限，能换到 token 就算登录成功
    }
    return { ok: true, info }
  }

  /** 正文里的图片必须先传成微信图床，返回可以直接放进 HTML 的 URL。 */
  async uploadArticleImage(buffer, filename) {
    const form = new FormData()
    form.append('media', new Blob([buffer], { type: mimeOf(filename) }), filename)
    const data = await this.request('/cgi-bin/media/uploadimg', { form })
    if (!data.url) throw new Error('微信没有返回图片 URL')
    return data.url
  }

  /** 封面（缩略图）要传成永久素材，草稿和发布都需要它。 */
  async uploadThumb(buffer, filename) {
    const form = new FormData()
    form.append('media', new Blob([buffer], { type: mimeOf(filename) }), filename)
    const data = await this.request('/cgi-bin/material/add_material', { query: '&type=image', form })
    if (!data.media_id) throw new Error('微信没有返回封面 media_id')
    return data.media_id
  }

  /** 新建草稿，返回草稿 media_id。 */
  async addDraft(article) {
    const data = await this.request('/cgi-bin/draft/add', { body: { articles: [article] } })
    if (!data.media_id) throw new Error('微信没有返回草稿 media_id')
    return data.media_id
  }

  /** 把草稿提交发布，返回 publish_id。 */
  async submit(mediaId) {
    const data = await this.request('/cgi-bin/freepublish/submit', { body: { media_id: mediaId } })
    if (!data.publish_id) throw new Error('微信没有返回 publish_id')
    return data.publish_id
  }

  /** 查发布状态：0 成功、1 发布中、其余是失败或取消。 */
  async publishStatus(publishId) {
    return this.request('/cgi-bin/freepublish/get', { body: { publish_id: publishId } })
  }

  /** 轮询到发布结束。 */
  async waitPublished(publishId, { timeout = 90_000, interval = 2500 } = {}) {
    const started = Date.now()
    for (;;) {
      const data = await this.publishStatus(publishId)
      const status = Number(data.publish_status)
      if (status === 0) return { ok: true, status, articleId: data.article_id ?? '', detail: data }
      if (status !== 1) {
        const detail = data.fail_idx ? `（第 ${data.fail_idx} 篇失败）` : ''
        return { ok: false, status, error: `发布未成功，状态 ${status}${detail}`, detail: data }
      }
      if (Date.now() - started > timeout) return { ok: false, status, pending: true, error: '发布仍在审核中，可稍后到公众号后台查看' }
      await new Promise(resolve => setTimeout(resolve, interval))
    }
  }
}

function mimeOf(filename) {
  const ext = String(filename).toLowerCase().split('.').pop()
  if (ext === 'png') return 'image/png'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  return 'image/jpeg'
}
