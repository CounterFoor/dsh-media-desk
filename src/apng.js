/**
 * 动效 PNG（APNG）编解码。
 *
 * 浏览器能给的是逐帧截图（普通 PNG），而 APNG 是唯一一种「放进 <img> 就能自己动」的格式：
 * 不用 ffmpeg、不用 <video>、下载下来在微信/飞书里也能直接播放。所以动效走这条路。
 *
 * 编码只做最保守的一档：8 位 RGBA、每帧全画幅、filter 0、blend/dispose 都是最直接的覆盖。
 * 体积比优化过的 APNG 大一些，但每一帧都不依赖前后帧，解码器不会画出叠影。
 */

import { deflateSync, inflateSync } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }

let crcTable = null

/** CRC32，PNG 每个块尾巴都要。 */
function crc32(buffer) {
  if (!crcTable) {
    crcTable = new Int32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c
    }
  }
  let crc = -1
  for (let i = 0; i < buffer.length; i += 1) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

const write32 = (value) => {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value >>> 0, 0)
  return buffer
}

/**
 * 解出一张 PNG 的像素。只认 8 位、不交错——Chrome 截图就是这个规格。
 * @param {Buffer} buffer - PNG 文件内容。
 * @returns {{width: number, height: number, data: Buffer}} RGBA 像素，每像素 4 字节。
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw Object.assign(new Error('这不是 PNG'), { permanent: true })
  }
  let offset = 8
  let header = null
  const parts = []
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('latin1', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        color: data[9],
        interlace: data[12],
      }
    } else if (type === 'IDAT') parts.push(data)
    else if (type === 'IEND') break
  }
  if (!header) throw Object.assign(new Error('PNG 缺少头信息'), { permanent: true })
  if (header.depth !== 8 || header.interlace !== 0 || !CHANNELS[header.color]) {
    throw Object.assign(new Error(`暂不支持这种 PNG（深度 ${header.depth}、颜色 ${header.color}）`), { permanent: true })
  }
  const channels = CHANNELS[header.color]
  const { width, height } = header
  const stride = width * channels
  const raw = inflateSync(Buffer.concat(parts))
  const out = Buffer.alloc(width * height * 4)
  const line = Buffer.alloc(stride)
  const prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const start = y * (stride + 1)
    const filter = raw[start]
    raw.copy(line, 0, start + 1, start + 1 + stride)
    unfilter(filter, line, prev, channels)
    for (let x = 0; x < width; x += 1) {
      const at = y * width * 4 + x * 4
      const from = x * channels
      if (channels === 4) {
        out[at] = line[from]
        out[at + 1] = line[from + 1]
        out[at + 2] = line[from + 2]
        out[at + 3] = line[from + 3]
      } else if (channels === 3) {
        out[at] = line[from]
        out[at + 1] = line[from + 1]
        out[at + 2] = line[from + 2]
        out[at + 3] = 255
      } else if (channels === 2) {
        out[at] = line[from]
        out[at + 1] = line[from]
        out[at + 2] = line[from]
        out[at + 3] = line[from + 1]
      } else {
        out[at] = line[from]
        out[at + 1] = line[from]
        out[at + 2] = line[from]
        out[at + 3] = 255
      }
    }
    line.copy(prev)
  }
  return { width, height, data: out }
}

function unfilter(filter, line, prev, bpp) {
  for (let i = 0; i < line.length; i += 1) {
    const left = i >= bpp ? line[i - bpp] : 0
    const up = prev[i]
    const corner = i >= bpp ? prev[i - bpp] : 0
    if (filter === 1) line[i] = (line[i] + left) & 0xff
    else if (filter === 2) line[i] = (line[i] + up) & 0xff
    else if (filter === 3) line[i] = (line[i] + ((left + up) >> 1)) & 0xff
    else if (filter === 4) {
      const guess = left + up - corner
      const dl = Math.abs(guess - left)
      const du = Math.abs(guess - up)
      const dc = Math.abs(guess - corner)
      line[i] = (line[i] + (dl <= du && dl <= dc ? left : du <= dc ? up : corner)) & 0xff
    }
  }
}

/**
 * 给每行像素挑一个最省的过滤方式。动效图多是平涂和大渐变，
 * 逐行比一下 Sub / Up 的残差，体积通常能砍掉一半以上。
 * @returns {Buffer} 带过滤字节的扫描线。
 */
function filterScanlines(pixels, width, height) {
  const bpp = 4
  const stride = width * bpp
  const out = Buffer.alloc(height * (stride + 1))
  const candidates = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride))
  for (let y = 0; y < height; y += 1) {
    const at = y * stride
    let best = 0
    let bestCost = Infinity
    for (const filter of [0, 1, 2, 3, 4]) {
      const target = candidates[filter]
      let cost = 0
      for (let i = 0; i < stride; i += 1) {
        const raw = pixels[at + i]
        const left = i >= bpp ? pixels[at + i - bpp] : 0
        const up = y > 0 ? pixels[at + i - stride] : 0
        const corner = y > 0 && i >= bpp ? pixels[at + i - stride - bpp] : 0
        let value = raw
        if (filter === 1) value = raw - left
        else if (filter === 2) value = raw - up
        else if (filter === 3) value = raw - ((left + up) >> 1)
        else if (filter === 4) {
          const guess = left + up - corner
          const dl = Math.abs(guess - left)
          const du = Math.abs(guess - up)
          const dc = Math.abs(guess - corner)
          value = raw - (dl <= du && dl <= dc ? left : du <= dc ? up : corner)
        }
        value &= 0xff
        target[i] = value
        cost += value < 128 ? value : 256 - value
      }
      if (cost < bestCost) {
        bestCost = cost
        best = filter
      }
    }
    out[y * (stride + 1)] = best
    candidates[best].copy(out, y * (stride + 1) + 1)
  }
  return out
}

/**
 * 把若干帧 RGBA 拼成一张会循环的 APNG。
 * @param {Array<{data: Buffer, width: number, height: number}>} frames - 同尺寸的帧。
 * @param {{delayMs?: number, loops?: number}} [options] - 每帧停留毫秒；0 表示无限循环。
 * @returns {Buffer} 一张 .png 文件（浏览器会当动图播）。
 */
export function encodeApng(frames, { delayMs = 250, loops = 0 } = {}) {
  if (!Array.isArray(frames) || !frames.length) throw Object.assign(new Error('没有可以动的帧'), { permanent: true })
  const { width, height } = frames[0]
  const delayNum = Math.max(1, Math.round(delayMs))
  const parts = [SIGNATURE]
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  parts.push(chunk('IHDR', header))
  const control = Buffer.concat([write32(frames.length), write32(loops)])
  parts.push(chunk('acTL', control))
  let sequence = 0
  frames.forEach((frame, index) => {
    if (frame.width !== width || frame.height !== height) throw Object.assign(new Error('帧尺寸不一致'), { permanent: true })
    const compressed = deflateSync(filterScanlines(frame.data, width, height), { level: 6 })
    const frameControl = Buffer.alloc(26)
    frameControl.writeUInt32BE(sequence++, 0)
    frameControl.writeUInt32BE(width, 4)
    frameControl.writeUInt32BE(height, 8)
    frameControl.writeUInt32BE(0, 12)
    frameControl.writeUInt32BE(0, 16)
    frameControl.writeUInt16BE(delayNum, 20)
    frameControl.writeUInt16BE(1000, 22)
    frameControl[24] = 0
    frameControl[25] = 0
    if (index === 0) {
      parts.push(chunk('fcTL', frameControl))
      parts.push(chunk('IDAT', compressed))
    } else {
      parts.push(chunk('fcTL', frameControl))
      parts.push(chunk('fdAT', Buffer.concat([write32(sequence++), compressed])))
    }
  })
  parts.push(chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(parts)
}
