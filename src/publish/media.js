// 把 store 里的素材地址（media-desk/files/...、media-desk/assets/...、http 图片）
// 落到本地路径，供上传和打包使用。
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

const MAX_DOWNLOAD = 200 * 1024 * 1024

function hashName(src, ext) {
  return `${createHash('sha1').update(String(src)).digest('hex').slice(0, 16)}${ext || '.bin'}`
}

function extFromUrl(url) {
  try {
    const path = new URL(url).pathname
    const ext = extname(path).toLowerCase()
    return ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.mov'].includes(ext) ? ext : '.jpg'
  } catch {
    return '.jpg'
  }
}

export class MediaLibrary {
  /**
   * @param {{root: string, filesDir: string, assetsDir: string}} options - 数据目录、上传目录、插件素材目录。
   */
  constructor({ root, filesDir, assetsDir }) {
    this.root = root
    this.filesDir = filesDir
    this.assetsDir = assetsDir
    this.cacheDir = join(root, 'publish-cache')
    this.downloaded = new Map()
  }

  /** 解析一个素材地址，返回本地文件信息；解析不了就返回 null。 */
  async resolve(src) {
    const value = String(src ?? '').trim()
    if (!value) return null
    const file = /^media-desk\/files\/([\w.-]+)$/.exec(value)
    if (file) return { path: join(this.filesDir, file[1]), filename: file[1], remote: false }
    const asset = /^media-desk\/assets\/([\w.-]+)$/.exec(value)
    if (asset) return { path: join(this.assetsDir, asset[1]), filename: asset[1], remote: false }
    if (/^https?:\/\//i.test(value)) return this.download(value)
    if (/^data:image\//i.test(value)) return this.writeData(value)
    return null
  }

  async download(url) {
    if (this.downloaded.has(url)) return this.downloaded.get(url)
    await mkdir(this.cacheDir, { recursive: true })
    const filename = hashName(url, extFromUrl(url))
    const path = join(this.cacheDir, filename)
    try {
      const info = await stat(path)
      if (info.size > 0) {
        const hit = { path, filename, remote: true }
        this.downloaded.set(url, hit)
        return hit
      }
    } catch {}
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'Mozilla/5.0' } })
    if (!res.ok) throw new Error(`下载素材失败（HTTP ${res.status}）：${url}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > MAX_DOWNLOAD) throw new Error('素材超过 200MB，无法自动下载')
    await writeFile(path, buffer)
    const hit = { path, filename, remote: true }
    this.downloaded.set(url, hit)
    return hit
  }

  async writeData(dataUrl) {
    const match = /^data:image\/(\w+);base64,(.+)$/is.exec(String(dataUrl))
    if (!match) return null
    await mkdir(this.cacheDir, { recursive: true })
    const ext = match[1] === 'jpeg' ? '.jpg' : `.${match[1]}`
    const filename = hashName(dataUrl, ext)
    const path = join(this.cacheDir, filename)
    await writeFile(path, Buffer.from(match[2], 'base64'))
    return { path, filename, remote: true }
  }

  async read(src) {
    const hit = await this.resolve(src)
    if (!hit) return null
    return { ...hit, buffer: await readFile(hit.path) }
  }

  async copyTo(src, dir, name) {
    const hit = await this.resolve(src)
    if (!hit) throw new Error(`找不到素材：${src}`)
    await mkdir(dir, { recursive: true })
    const target = join(dir, name || hit.filename)
    await copyFile(hit.path, target)
    return target
  }

  async size(src) {
    const hit = await this.resolve(src)
    if (!hit) return 0
    try { return (await stat(hit.path)).size } catch { return 0 }
  }

  /** 给用户看的文件名。 */
  static label(file) {
    return basename(String(file ?? ''))
  }
}
