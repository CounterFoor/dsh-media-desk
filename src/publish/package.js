// 发布包：把统一文档和某个平台的成稿落成一个普通文件夹，
// 平台接口不可用或浏览器助手失败时，用户仍然可以复制粘贴完成发布。
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { extname, join, basename } from 'node:path'
import { defaultExportDir } from '../export.js'
import { currentLang, tr } from '../i18n.js'
import { blocksToMarkdown, LIMITS, PLATFORMS, renderHtml } from './model.js'

function slug(title, fallback = 'untitled') {
  const clean = String(title ?? '')
    .replace(/[\\/:*?"<>|\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 48)
  return clean || fallback
}

function stamp(date = new Date()) {
  const two = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
}

/**
 * @param {{doc: object, platform: string, rendered: object, media: import('./media.js').MediaLibrary, exportDir?: string}} options - 文档、平台、渲染结果和素材库。
 * @returns {Promise<{dir: string, files: string[]}>} 发布包目录和文件清单。
 */
export async function exportPackage({ doc, platform, rendered, media, exportDir }) {
  const en = currentLang() === 'en'
  const spec = PLATFORMS[platform]
  const base = exportDir || defaultExportDir()
  const dir = join(base, en ? 'publish' : '发布包', `${platform}-${slug(rendered.payload.title || doc.title)}-${stamp()}`)
  const imagesDir = join(dir, en ? 'images' : '图片')
  await mkdir(imagesDir, { recursive: true })
  const files = []

  // 1. 图片：正文配图和封面都放进来，按出现顺序编号
  const sources = [...new Set([...doc.blocks.filter(block => block.type === 'image').map(block => block.src), doc.cover?.src, ...(doc.media.images ?? []).map(image => image.src)].filter(Boolean))]
  const map = new Map()
  let index = 0
  for (const src of sources) {
    const hit = await media.resolve(src).catch(() => null)
    if (!hit) continue
    index += 1
    const ext = extname(hit.filename) || '.jpg'
    const name = `${String(index).padStart(2, '0')}${ext}`
    await copyFile(hit.path, join(imagesDir, name))
    map.set(src, `${en ? 'images' : '图片'}/${name}`)
    files.push(`${en ? 'images' : '图片'}/${name}`)
  }

  // 2. 正文：按平台写法生成 Markdown / HTML
  const markdown = `# ${doc.title}\n\n${blocksToMarkdown(doc.blocks, { imageUrl: src => map.get(src) ?? src })}\n`
  const mdName = en ? 'content.md' : '正文.md'
  await writeFile(join(dir, mdName), markdown)
  files.push(mdName)

  const htmlName = platform === 'wechat' ? (en ? 'wechat.html' : '公众号.html') : (en ? 'zhihu.html' : '知乎.html')
  if (platform === 'wechat' || platform === 'zhihu') {
    const body = renderHtml(doc.blocks, { platform, imageUrl: src => map.get(src) ?? src })
    const html = `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><title>${doc.title.replace(/</g, '&lt;')}</title></head><body style="max-width:720px;margin:32px auto;padding:0 18px;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;">${body}</body></html>`
    await writeFile(join(dir, htmlName), html)
    files.push(htmlName)
  } else {
    // 视频 / 图文平台：标题、正文、话题分开写，方便复制
    const textName = en ? `${platform}.txt` : `${spec.short}.txt`
    const payload = rendered.payload
    const lines = [
      `${en ? 'Title' : '标题'}：${payload.title ?? ''}`,
      '',
      payload.desc ?? '',
      '',
      `${en ? 'Tags' : '话题'}：${payload.tag ?? payload.topics?.join('、') ?? ''}`,
    ]
    await writeFile(join(dir, textName), lines.join('\n'))
    files.push(textName)
  }

  // 3. 视频 / 封面
  const videoSrc = doc.media.video?.src
  if (videoSrc) {
    const hit = await media.resolve(videoSrc).catch(() => null)
    if (hit) {
      const name = en ? `video${extname(hit.filename) || '.mp4'}` : `视频${extname(hit.filename) || '.mp4'}`
      await copyFile(hit.path, join(dir, name))
      files.push(name)
    }
  }
  if (doc.cover?.src && !map.has(doc.cover.src)) {
    const hit = await media.resolve(doc.cover.src).catch(() => null)
    if (hit) {
      const name = en ? `cover${extname(hit.filename) || '.jpg'}` : `封面${extname(hit.filename) || '.jpg'}`
      await copyFile(hit.path, join(dir, name))
      files.push(name)
    }
  }

  // 4. 统一格式与发布说明
  await writeFile(join(dir, 'content.json'), JSON.stringify(doc, null, 2))
  files.push('content.json')

  const limit = LIMITS[platform]
  const notes = [
    en ? `Platform: ${spec.name}` : `平台：${spec.name}`,
    en ? `Title length: ${rendered.payload.title?.length ?? 0}` : `标题字数：${Array.from(rendered.payload.title ?? '').length}`,
    en ? `Body length: ${rendered.payload.desc?.length ?? rendered.payload.contentHtml?.length ?? 0}` : `正文长度：${Array.from(rendered.payload.desc ?? rendered.payload.contentHtml ?? '').length}`,
    '',
    en ? 'How to publish:' : '发布步骤：',
    platform === 'wechat'
      ? (en ? '1. Open mp.weixin.qq.com → 草稿箱 → 新建图文. 2. Paste wechat.html into a browser and copy the rendered article. 3. Upload images and set the cover.' : '1. 打开 mp.weixin.qq.com → 草稿箱 → 新建图文。2. 用浏览器打开「公众号.html」，全选复制到编辑器。3. 上传配图并设置封面。')
      : platform === 'zhihu'
        ? (en ? '1. Open zhuanlan.zhihu.com/write. 2. Open zhihu.html in a browser and copy the rendered article. 3. Pick topics and publish.' : '1. 打开 zhuanlan.zhihu.com/write。2. 用浏览器打开「知乎.html」，全选复制到编辑器。3. 选择话题后发布。')
        : platform === 'xhs'
          ? (en ? 'Open creator.xiaohongshu.com → publish, upload the images/video, paste title and text.' : '打开 creator.xiaohongshu.com → 发布笔记，上传图片或视频，粘贴标题和正文。')
          : platform === 'douyin'
            ? (en ? 'Open creator.douyin.com → upload video, paste the caption.' : '打开 creator.douyin.com → 上传视频，粘贴文案。')
            : (en ? 'Open member.bilibili.com → upload video, fill title/description/tags, upload cover.' : '打开 member.bilibili.com → 上传视频，填标题、简介和标签，上传封面。'),
    '',
    en ? `Limits: title ${limit.title ?? '-'}, tags ${limit.tags ?? '-'}` : `平台限制：标题 ${limit.title ?? '-'} 字，标签 ${limit.tags ?? '-'} 个`,
  ]
  const readme = en ? 'README.txt' : '发布说明.txt'
  await writeFile(join(dir, readme), notes.join('\n'))
  files.push(readme)

  return { dir, files }
}

export function packageDirName(file) {
  return basename(String(file ?? ''))
}
