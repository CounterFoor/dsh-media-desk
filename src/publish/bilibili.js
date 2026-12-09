// B站网页投稿接口：查登录态、上传视频文件、传封面、提交稿件。
// 这是创作者后台在用的接口，需要真实的 SESSDATA + bili_jct，提交后进入审核。
import { open, readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { cookieValue } from './accounts.js'

const API = 'https://api.bilibili.com'
const MEMBER = 'https://member.bilibili.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const HEADERS = {
  'user-agent': UA,
  referer: 'https://member.bilibili.com/platform/upload/video/frame',
  origin: MEMBER,
  accept: 'application/json, text/plain, */*',
}

async function readJson(res) {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`B站接口返回了非 JSON 内容（HTTP ${res.status}）：${text.slice(0, 120)}`)
  }
}

function assertCode(data, where) {
  if (!data || typeof data.code !== 'number') throw new Error(`${where}：B站返回格式不对`)
  if (data.code !== 0) throw new Error(`${where}：${data.message || 'B站接口报错'}（code ${data.code}）`)
  return data.data ?? data.result ?? {}
}

function formatSize(bytes) {
  if (bytes > 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export class BilibiliClient {
  /** @param {{cookie: string}} options - 浏览器里复制的 B站 Cookie。 */
  constructor({ cookie }) {
    this.cookie = String(cookie ?? '').trim()
    this.csrf = cookieValue(this.cookie, ['bili_jct'])
  }

  headers(extra = {}) {
    return { ...HEADERS, cookie: this.cookie, ...extra }
  }

  /** 登录校验，顺便拿昵称和头像。 */
  async check() {
    const res = await fetch(`${API}/x/web-interface/nav`, { headers: this.headers(), signal: AbortSignal.timeout(20_000) })
    const data = await readJson(res)
    if (data.code !== 0) throw new Error(`B站登录校验失败：${data.message || `code ${data.code}`}`)
    if (!data.data?.isLogin) throw new Error('B站 Cookie 已失效，请重新登录后复制 SESSDATA')
    return { ok: true, info: { name: data.data.uname ?? '', avatar: data.data.face ?? '', mid: data.data.mid ?? null } }
  }

  /** 预上传：拿到上传地址、鉴权头和分片大小。 */
  async preupload(file) {
    const info = await stat(file)
    const name = encodeURIComponent(basename(file))
    const url = `${MEMBER}/preupload?name=${name}&size=${info.size}&r=upos&profile=${encodeURIComponent('ugcfx/bda2')}&ssl=0&version=2.14.0&build=2140000`
    const res = await fetch(url, { headers: this.headers(), signal: AbortSignal.timeout(30_000) })
    const data = await readJson(res)
    if (!data.OK || !data.auth || !data.endpoint || !data.upos_uri) throw new Error(`B站预上传失败：${data.message || '没有拿到上传地址'}`)
    return { ...data, size: info.size, filename: basename(file) }
  }

  /**
   * 上传视频文件。100MB 以内一次 PUT，更大的按 B站给的分片大小分片。
   * @returns {Promise<{filename: string, size: number}>} 上传完成的文件信息。
   */
  async uploadFile(file, onProgress = () => {}) {
    const pre = await this.preupload(file)
    const path = String(pre.upos_uri).replace(/^upos:\/\//, '')
    const base = `https:${pre.endpoint}/${path}`
    const chunkSize = Number(pre.chunk_size) || 8 * 1024 * 1024
    const single = pre.size <= 100 * 1024 * 1024
    if (single) {
      const buffer = await readFile(file)
      const res = await fetch(base, {
        method: 'PUT',
        headers: { 'x-upos-auth': pre.auth, 'content-type': 'application/octet-stream', 'user-agent': UA },
        body: buffer,
        signal: AbortSignal.timeout(10 * 60_000),
      })
      if (!res.ok) throw new Error(`B站上传失败（HTTP ${res.status}），请检查网络后重试`)
      onProgress(75, `已上传 ${formatSize(pre.size)}`)
      return { filename: String(pre.upos_uri).split('/').pop(), size: pre.size }
    }

    const uploadId = await this.initUpload(base, pre.auth)
    const handle = await open(file, 'r')
    let parts = 0
    try {
      let offset = 0
      for (;;) {
        const length = Math.min(chunkSize, pre.size - offset)
        if (length <= 0) break
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        if (!bytesRead) break
        parts += 1
        const url = uploadId
          ? `${base}?partNumber=${parts}&uploadId=${encodeURIComponent(uploadId)}`
          : `${base}?partNumber=${parts}`
        const res = await fetch(url, {
          method: 'PUT',
          headers: { 'x-upos-auth': pre.auth, 'content-type': 'application/octet-stream', 'user-agent': UA },
          body: buffer.subarray(0, bytesRead),
          signal: AbortSignal.timeout(10 * 60_000),
        })
        if (!res.ok) throw new Error(`B站上传分片 ${parts} 失败（HTTP ${res.status}）`)
        offset += bytesRead
        onProgress(Math.min(72, Math.round(offset / pre.size * 72)), `上传视频 ${formatSize(offset)} / ${formatSize(pre.size)}`)
      }
    } finally {
      await handle.close()
    }
    if (uploadId) await this.finishUpload(base, pre, uploadId, parts)
    onProgress(75, `已上传 ${formatSize(pre.size)}`)
    return { filename: String(pre.upos_uri).split('/').pop(), size: pre.size }
  }

  /** 合并分片。部分环境不需要这步，失败也不阻塞投稿。 */
  async finishUpload(base, pre, uploadId, chunks) {
    const query = `output=json&name=${encodeURIComponent(pre.filename)}&profile=${encodeURIComponent('ugcfx/bda2')}&uploadId=${encodeURIComponent(uploadId)}&biz_id=${encodeURIComponent(pre.biz_id ?? '')}&chunks=${chunks}`
    try {
      await fetch(`${base}?${query}`, {
        method: 'POST',
        headers: { 'x-upos-auth': pre.auth, 'content-type': 'application/octet-stream', 'user-agent': UA },
        signal: AbortSignal.timeout(5 * 60_000),
      })
    } catch {
      // 有些机房在上传完最后一个分片时就自动合并了
    }
  }

  /** 分片上传前先申请 uploadId；服务端不接受就退回单次 PUT。 */
  async initUpload(base, auth) {
    try {
      const res = await fetch(`${base}?uploads`, {
        method: 'POST',
        headers: { 'x-upos-auth': auth, 'content-type': 'application/octet-stream', 'user-agent': UA },
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) return ''
      const data = await readJson(res)
      return data.upload_id ?? data.uploadId ?? ''
    } catch {
      return ''
    }
  }

  /** 上传封面，返回 B站图床地址。 */
  async uploadCover(file) {
    if (!this.csrf) throw new Error('Cookie 里没有 bili_jct，无法上传封面')
    const buffer = await readFile(file)
    const form = new FormData()
    form.append('cover', new Blob([buffer], { type: imageMime(file) }), basename(file))
    const res = await fetch(`${MEMBER}/x/vu/web/cover/up?csrf=${encodeURIComponent(this.csrf)}`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
      signal: AbortSignal.timeout(60_000),
    })
    const data = assertCode(await readJson(res), '上传封面')
    const url = data.url || data.cover
    if (!url) throw new Error('B站没有返回封面地址')
    return url
  }

  /** 提交稿件，返回 aid / bvid。 */
  async submit({ title, desc, tag, tid = 21, filename, cover = '', duration = 0 }) {
    if (!this.csrf) throw new Error('Cookie 里没有 bili_jct，无法提交投稿')
    const body = {
      title,
      copyright: 1,
      tid: Number(tid) || 21,
      tag,
      desc,
      source: '',
      cover,
      videos: [{ filename, title: filename, desc: '' }],
      no_reprint: 1,
      open_elec: 0,
      duration: Math.max(0, Math.round(Number(duration) || 0)),
    }
    const res = await fetch(`${MEMBER}/x/vu/web/add/v3?csrf=${encodeURIComponent(this.csrf)}&t=${Date.now()}`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    const data = assertCode(await readJson(res), '提交投稿')
    return { aid: data.aid ?? null, bvid: data.bvid ?? null }
  }
}

function imageMime(file) {
  const ext = String(file).toLowerCase().split('.').pop()
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  return 'image/jpeg'
}
