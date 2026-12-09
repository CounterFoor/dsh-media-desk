// 发布账号与推送设置的本地存储。密钥只留在本机，接口只回掩码和状态。
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const VERSION = 1

function emptyData() {
  return {
    version: VERSION,
    accounts: {},
    settings: { author: '', autoSubmit: false, exportDir: '', chromePath: '', chromePort: 9333 },
  }
}

/** 解析浏览器里复制出来的 Cookie 字符串。 */
export function parseCookie(input) {
  const jar = {}
  for (const part of String(input ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
    if (key) jar[key] = value
  }
  return jar
}

/** Cookie 对象拼回请求头。 */
export function cookieString(jar) {
  if (typeof jar === 'string') return jar.trim()
  return Object.entries(jar ?? {}).map(([key, value]) => `${key}=${value}`).join('; ')
}

/** 从 Cookie 里取某个名字的值。 */
export function cookieValue(jar, names) {
  const cookies = typeof jar === 'string' ? parseCookie(jar) : jar ?? {}
  for (const name of names) if (cookies[name]) return cookies[name]
  return ''
}

/** 只报「有没有」，不把 Cookie 本体送回浏览器。 */
export function cookieSummary(jar, names) {
  const cookies = typeof jar === 'string' ? parseCookie(jar) : jar ?? {}
  const present = names.filter(name => Boolean(cookies[name]))
  return { count: Object.keys(cookies).length, present, ready: present.length > 0 }
}

export class Accounts {
  /** @param {string} root - `$DSH_HOME/media-desk` 目录。 */
  constructor(root) {
    this.root = root
    this.path = join(root, 'publish.json')
    this.data = null
    this.pending = null
  }

  async read() {
    if (this.data) return this.data
    if (this.pending) return this.pending
    this.pending = (async () => {
      let data = null
      try {
        const raw = JSON.parse(await readFile(this.path, 'utf8'))
        if (raw && typeof raw === 'object') data = raw
      } catch {
        data = null
      }
      this.data = { ...emptyData(), ...data, accounts: { ...(data?.accounts ?? {}) }, settings: { ...emptyData().settings, ...(data?.settings ?? {}) } }
      this.pending = null
      return this.data
    })()
    return this.pending
  }

  async save() {
    const data = await this.read()
    await mkdir(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    await rename(tmp, this.path)
    // Windows 上 mode 不生效，但仍然尝试收紧权限
    await chmod(this.path, 0o600).catch(() => {})
  }

  /** 读一个平台的账号记录。 */
  async get(platform) {
    const data = await this.read()
    return data.accounts[platform] ?? null
  }

  /** 合并写入一个平台的账号记录。 */
  async set(platform, patch) {
    const data = await this.read()
    const before = data.accounts[platform] ?? {}
    data.accounts[platform] = { ...before, ...patch, updatedAt: new Date().toISOString() }
    await this.save()
    return data.accounts[platform]
  }

  async remove(platform) {
    const data = await this.read()
    delete data.accounts[platform]
    await this.save()
  }

  async settings() {
    return (await this.read()).settings
  }

  async updateSettings(patch) {
    const data = await this.read()
    data.settings = { ...data.settings, ...patch }
    await this.save()
    return data.settings
  }
}
