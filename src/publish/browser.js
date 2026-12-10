// 本机浏览器助手：用一个独立的 Chrome 配置目录打开平台创作页，
// 通过 DevTools 协议填标题、正文和文件。登录一次后 Cookie 会留在配置目录里。
// 知乎 / 小红书 / 抖音没有可用的开放发布接口，这条路是它们的通用通道。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const CANDIDATES = {
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'],
}

export function findBrowser(preferred = '') {
  if (preferred && existsSync(preferred)) return preferred
  for (const path of CANDIDATES[process.platform] ?? CANDIDATES.linux) if (existsSync(path)) return path
  return ''
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** 一个 DevTools 标签页会话。 */
class Tab {
  constructor(info, socket) {
    this.id = info.id
    this.url = info.url
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.events = new Map()
    this.closed = false
    socket.addEventListener('message', event => {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id)
        this.pending.delete(message.id)
        if (message.error) reject(new Error(`${message.error.message || '浏览器命令失败'}${message.error.data ? `：${message.error.data}` : ''}`))
        else resolve(message.result ?? {})
      } else if (message.method) {
        for (const fn of this.events.get(message.method) ?? []) fn(message.params)
      }
    })
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('浏览器标签页已关闭'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error(`浏览器命令超时：${method}`))
      }, 60_000)
    })
  }

  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, new Set())
    this.events.get(method).add(fn)
    return () => this.events.get(method)?.delete(fn)
  }

  /** 执行页面里的 JS，返回可序列化的值。 */
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本执行失败')
    return result.result?.value
  }

  async waitFor(expression, { timeout = 30_000, label = '页面元素' } = {}) {
    const started = Date.now()
    for (;;) {
      const value = await this.eval(expression).catch(() => null)
      if (value) return value
      if (Date.now() - started > timeout) throw new Error(`等待${label}超时，页面可能改版了`)
      await sleep(600)
    }
  }

  async goto(url) {
    await this.send('Page.enable')
    await this.send('Page.navigate', { url })
    await this.waitFor('document.readyState === "complete"', { timeout: 40_000, label: '页面加载' })
  }

  /** 按 CSS 选择器列表逐个尝试，返回命中的那个。 */
  async find(selectors) {
    return this.eval(`(() => {
      const list = ${JSON.stringify(selectors)}
      for (const selector of list) {
        try {
          const el = document.querySelector(selector)
          if (el) return selector
        } catch {}
      }
      return ''
    })()`)
  }

  /** 给 input/textarea 赋值，React 受控组件也能收到。 */
  async fillInput(selectors, text) {
    const selector = await this.find(selectors)
    if (!selector) return false
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      el.focus()
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      if (setter) setter.call(el, ${JSON.stringify(String(text ?? ''))})
      else el.value = ${JSON.stringify(String(text ?? ''))}
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      el.blur()
      return true
    })()`)
    return Boolean(ok)
  }

  /** 富文本编辑器：全选清空后插入 HTML 或纯文本。 */
  async fillEditor(selectors, { html = '', text = '' } = {}) {
    const selector = await this.find(selectors)
    if (!selector) return false
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      el.focus()
      document.execCommand('selectAll', false, null)
      document.execCommand('delete', false, null)
      const content = ${JSON.stringify(html || '')}
      if (content) {
        const inserted = document.execCommand('insertHTML', false, content)
        if (inserted) return true
      }
      return document.execCommand('insertText', false, ${JSON.stringify(text || '')})
    })()`)
    if (ok) return true
    // 兜底：用 CDP 输入事件插入纯文本
    await this.click(selector)
    await this.send('Input.insertText', { text: text || '' })
    return true
  }

  async click(selector) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    })()`)
    return Boolean(ok)
  }

  /** 按按钮文字点击（平台按钮没有稳定选择器时用）。 */
  async clickText(texts, { tag = 'button' } = {}) {
    const ok = await this.eval(`(() => {
      const wants = ${JSON.stringify(texts)}
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(tag + ', [role="button"], span, div')}))
      const label = el => (el.innerText || el.textContent || '').trim()
      // 先找完全一致的，再退到包含：避免「图文」先命中别处的更长标签
      const hit = nodes.find(el => wants.includes(label(el))) ||
        nodes.find(el => {
          const text = label(el)
          if (!text || text.length > 20) return false
          return wants.some(want => text.includes(want))
        })
      if (!hit) return false
      hit.scrollIntoView({ block: 'center' })
      hit.click()
      return true
    })()`)
    return Boolean(ok)
  }

  /**
   * 小红书这类站的发布按钮藏在 shadow DOM 里，`querySelectorAll` 根本看不见，
   * 只能用 CDP 的 DOM.getDocument({pierce:true}) 穿透找到节点，再按盒模型中心派发真实鼠标事件。
   */
  async findPierced(needle, { skipDisabled = true } = {}) {
    await this.send('DOM.enable')
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true })
    const nodes = []
    const walk = node => {
      if (!node) return
      if (Array.isArray(node.children)) node.children.forEach(walk)
      if (Array.isArray(node.shadowRoots)) node.shadowRoots.forEach(walk)
      if (node.contentDocument) walk(node.contentDocument)
      if (node.localName) nodes.push(node)
    }
    walk(root)
    for (const node of nodes) {
      const attrs = (node.attributes || []).join(' ')
      if (!attrs.includes(needle)) continue
      if (skipDisabled && /aria-disabled true| disabled/.test(attrs)) continue
      const { model } = await this.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId }).catch(() => ({ model: null }))
      if (!model) continue
      const box = model.border
      const width = box[2] - box[0]
      const height = box[5] - box[1]
      if (width < 24 || height < 16) continue
      if (box[1] < 0 || box[1] > 4000) continue
      return { box, width, height, localName: node.localName, attrs }
    }
    return null
  }

  /** 找到（可穿透 shadow DOM 的）节点并派发真实鼠标点击；找不到就轮询到超时。 */
  async clickPierced(needle, { timeout = 120_000, pollMs = 2000, skipDisabled = true } = {}) {
    const started = Date.now()
    for (;;) {
      const hit = await this.findPierced(needle, { skipDisabled }).catch(() => null)
      if (hit) {
        const x = Math.round((hit.box[0] + hit.box[4]) / 2)
        const y = Math.round((hit.box[1] + hit.box[5]) / 2)
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
        return { clicked: true, x, y, needle, localName: hit.localName }
      }
      if (Date.now() - started > timeout) return { clicked: false, needle }
      await new Promise(resolve => setTimeout(resolve, pollMs))
    }
  }

  /** 把本地文件塞进 <input type=file>。 */
  async setFiles(selectors, files) {
    const selector = await this.find(selectors)
    if (!selector) throw new Error('页面上找不到上传文件的入口，平台可能改版了')
    // 用 objectId 而不是 DOM.querySelector 的 nodeId：后者在 SPA 里会指到已卸载的旧节点，
    // Chrome 会报「Node is not a file input element」。
    const { result } = await this.send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
      returnByValue: false,
    })
    if (!result?.objectId) throw new Error('上传入口还没有出现，请稍后重试')
    await this.send('DOM.setFileInputFiles', { files, objectId: result.objectId }).catch(async () => {
      // 拿到后台节点再试一次，兼容老版本 Chrome
      const described = await this.send('DOM.describeNode', { objectId: result.objectId }).catch(() => null)
      const backendNodeId = described?.node?.backendNodeId
      if (!backendNodeId) throw new Error('浏览器不接受这个上传入口')
      await this.send('DOM.setFileInputFiles', { files, backendNodeId })
    })
    return true
  }

  /** 读某个域名下的 Cookie。 */
  async cookies(domains) {
    try {
      const { cookies } = await this.send('Storage.getCookies', {})
      return (cookies ?? []).filter(cookie => domains.some(domain => String(cookie.domain).includes(domain)))
    } catch {
      try {
        const { cookies } = await this.send('Network.getCookies', { urls: domains.map(domain => `https://${domain}`) })
        return cookies ?? []
      } catch {
        return []
      }
    }
  }

  async screenshot(file) {
    try {
      const shot = await this.send('Page.captureScreenshot', { format: 'png' })
      if (!shot.data) return ''
      const { writeFile } = await import('node:fs/promises')
      await writeFile(file, Buffer.from(shot.data, 'base64'))
      return file
    } catch {
      return ''
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    try { this.socket.close() } catch {}
  }
}

export class BrowserBridge {
  /**
   * @param {string} root - 插件数据目录，浏览器配置放在 `<root>/browser-profile`。
   */
  constructor(root) {
    this.root = root
    this.port = 9333
    this.chromePath = ''
    this.proc = null
    this.tabs = new Map()
  }

  profileDir() {
    return join(this.root, 'browser-profile')
  }

  async status() {
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/version`, { signal: AbortSignal.timeout(1500) })
      const data = await res.json()
      return { running: true, port: this.port, browser: String(data.Browser ?? ''), path: findBrowser(this.chromePath) }
    } catch {
      return { running: false, port: this.port, browser: '', path: findBrowser(this.chromePath) }
    }
  }

  async ensure() {
    const status = await this.status()
    if (status.running) return status
    const exe = findBrowser(this.chromePath)
    if (!exe) throw new Error('没有找到 Chrome 或 Edge，请先安装，或在发布设置里指定浏览器路径')
    await mkdir(this.profileDir(), { recursive: true })
    const args = [
      `--remote-debugging-port=${this.port}`,
      `--user-data-dir=${this.profileDir()}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,MediaRouter',
      '--window-size=1280,920',
      'about:blank',
    ]
    this.proc = spawn(exe, args, { detached: true, stdio: 'ignore' })
    this.proc.unref()
    const started = Date.now()
    while (Date.now() - started < 25_000) {
      const probe = await this.status()
      if (probe.running) return probe
      await sleep(500)
    }
    throw new Error('浏览器没有在 25 秒内启动。请检查端口是否被占用，或手动打开 Chrome 后重试')
  }

  /** 新开一个标签页并连上它的 DevTools。 */
  async openTab(url) {
    await this.ensure()
    let info
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
      info = await res.json()
    } catch {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent(url)}`)
      info = await res.json()
    }
    if (!info?.webSocketDebuggerUrl) throw new Error('浏览器没有返回标签页调试地址')
    const socket = new WebSocket(info.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new Error('连接浏览器失败')), { once: true })
      setTimeout(() => reject(new Error('连接浏览器超时')), 10_000)
    })
    const tab = new Tab(info, socket)
    await tab.send('Runtime.enable').catch(() => {})
    this.tabs.set(info.id, tab)
    return tab
  }

  /** 打开一个页面（用于登录或手动发布），返回标签页。 */
  async open(url) {
    const tab = await this.openTab(url)
    // Chrome 的 /json/new 对 ?url= 的处理不稳定（新版会把整串当 URL），显式再导航一次
    if (url && /^https?:/i.test(url)) await tab.goto(url).catch(() => {})
    return tab
  }

  /** 浏览器启动时创建的空白标签页没必要留着。 */
  async closeOldTabs() {
    for (const [id, tab] of this.tabs) {
      if (tab.closed) { this.tabs.delete(id); continue }
    }
  }

  async shutdown() {
    for (const tab of this.tabs.values()) tab.close()
    this.tabs.clear()
    try { await fetch(`http://127.0.0.1:${this.port}/json/close/${[...this.tabs.keys()][0] ?? ''}`) } catch {}
  }
}
