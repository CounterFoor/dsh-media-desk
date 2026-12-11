// 各平台创作页的「配方」：登录地址、要检测的 Cookie、填表选择器、发布按钮。
// 平台前端改版时只需要改这里，不用动调度逻辑。
import { cookieSummary } from './accounts.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function firstVisible(tab, selectors, timeout = 30_000) {
  const started = Date.now()
  for (;;) {
    const hit = await tab.find(selectors).catch(() => '')
    if (hit) return hit
    if (Date.now() - started > timeout) return ''
    await sleep(800)
  }
}


/** 等页面上出现某个按钮文字（标签页切换之前先等它渲染出来）。 */
async function waitLabel(tab, wants, timeout = 30_000) {
  const started = Date.now()
  for (;;) {
    const hit = await tab.eval(`(() => {
      const wants = ${JSON.stringify(wants)}
      return [...document.querySelectorAll('div,span,button,[role="button"]')]
        .some(el => wants.includes((el.innerText || '').trim()))
    })()`).catch(() => false)
    if (hit) return true
    if (Date.now() - started > timeout) return false
    await sleep(600)
  }
}

export const RECIPES = {
  zhihu: {
    name: '知乎',
    home: 'https://zhuanlan.zhihu.com/write',
    login: 'https://www.zhihu.com/signin?next=%2Fwrite',
    domain: 'zhihu.com',
    cookieNames: ['z_c0'],
    titleSelectors: ['textarea[placeholder*="标题"]', '.WriteIndex-titleInput textarea', 'input[placeholder*="标题"]', 'textarea'],
    editorSelectors: ['.public-DraftEditor-content', '.RichText', '[contenteditable="true"]'],
    async fill(tab, payload, files, log) {
      const missing = []
      const title = await tab.fillInput(this.titleSelectors, payload.title)
      if (!title) missing.push('标题')
      const editor = await tab.fillEditor(this.editorSelectors, { html: payload.contentHtml, text: payload.title })
      if (!editor) missing.push('正文')
      log?.(`知乎编辑器：标题${title ? '已填' : '未找到'}，正文${editor ? '已填' : '未找到'}`)
      if (payload.topics?.length) log?.(`话题建议：${payload.topics.join('、')}（请在页面上补选）`)
      return { missing }
    },
    async submit(tab, log) {
      log?.('点击知乎「发布」')
      const clicked = await tab.clickText(['发布', '发布文章'])
      if (!clicked) throw new Error('找不到知乎的发布按钮')
      await sleep(1200)
      // 发布确认弹层
      await tab.clickText(['发布', '确定', '确认发布']).catch(() => {})
      await sleep(2500)
      const url = await tab.eval('location.href').catch(() => '')
      return { published: /\/p\/\d+/.test(url), url }
    },
  },

  xhs: {
    name: '小红书',
    home: 'https://creator.xiaohongshu.com/publish/publish?source=official',
    login: 'https://creator.xiaohongshu.com/login',
    domain: 'xiaohongshu.com',
    cookieNames: ['web_session'],
    titleSelectors: ['input[placeholder*="填写标题"]', 'input[placeholder*="标题"]', 'input.d-text'],
    editorSelectors: ['div.tiptap[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', '.ql-editor', 'div[contenteditable="true"]'],
    async fill(tab, payload, files, log) {
      const missing = []
      const isVideo = payload.mode === 'video'
      // 先选图文 / 视频
      const tabLabel = isVideo ? ['上传视频', '视频'] : ['上传图文', '图文']
      await waitLabel(tab, tabLabel, 30_000)
      const switched = await tab.clickText(tabLabel).catch(() => false)
      log?.(switched ? `已切到「${tabLabel[0]}」` : '没找到标签页切换按钮，按当前页面继续')
      await sleep(1500)
      // 只认收图片的入口：停在「上传视频」标签页会把图片传进视频输入框，白跑
      const selector = (await firstVisible(tab, ['input[type=file][accept*="png"]'], 20_000)) ||
        (await firstVisible(tab, ['input[type=file]'], 20_000))
      if (!selector) throw new Error('小红书的文件上传入口没有出现')
      await tab.setFiles(['input[type=file]'], files)
      log?.(isVideo ? '已选择视频文件，等待上传和处理' : `已选择 ${files.length} 张图片`)
      // 图片/视频上传完才会出现标题框和正文编辑器，慢慢等（视频要转码，可能几分钟）
      const startedAt = Date.now()
      let ready = false
      while (Date.now() - startedAt < 300_000) {
        const [titleSelector, editorSelector] = await Promise.all([tab.find(this.titleSelectors), tab.find(this.editorSelectors)])
        if (titleSelector && editorSelector) { ready = true; break }
        if (Date.now() - startedAt > 30_000 && Date.now() - startedAt < 34_000) log?.('等待图片上传完成…')
        await sleep(2000)
      }
      if (!ready) {
        const shot = `${process.env.TEMP || process.env.TMP || '.'}/xhs-upload-timeout.png`
        await tab.screenshot(shot).catch(() => {})
        throw new Error(`上传后 5 分钟仍没等到标题/正文输入框，截图在 ${shot}`)
      }
      // 首次上传图片后小红书会弹「图片可以编辑啦」引导层，挡住按钮，先关掉
      await tab.clickText(['我知道了', '知道了']).catch(() => false)
      await sleep(400)
      const title = await tab.fillInput(this.titleSelectors, payload.title)
      if (!title) missing.push('标题')
      // TipTap 只认富文本：把正文按段落包成 <p>，否则换行会被吞掉
      const paragraphs = String(payload.desc ?? '').split(/\n+/).map(line => line.trim()).filter(Boolean)
      const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const html = paragraphs.map(line => `<p>${escape(line)}</p>`).join('')
      const editor = await tab.fillEditor(this.editorSelectors, { html, text: payload.desc })
      if (!editor) missing.push('正文')
      await sleep(800)
      // 回读一次：编辑器的受控状态可能把刚填的内容清掉
      const state = await tab.eval(`(() => {
        const titleEl = document.querySelector(${JSON.stringify(this.titleSelectors[0])})
        const bodyEl = document.querySelector(${JSON.stringify(this.editorSelectors[0])})
        return { title: String(titleEl?.value || '').trim(), body: String(bodyEl?.innerText || '').trim() }
      })()`).catch(() => ({ title: '', body: '' }))
      if (!state.title) missing.push('标题（回读为空）')
      if (!state.body) missing.push('正文（回读为空）')
      log?.(`小红书：标题 ${state.title ? `已填「${state.title.slice(0, 12)}${state.title.length > 12 ? '…' : ''}」` : '未填上'}，正文 ${state.body ? `${state.body.length} 字` : '未填上'}`)
      return { missing, title: state.title, body: state.body.slice(0, 40) }
    },
    async submit(tab, log, { waitMs = 0, qrPath = '' } = {}) {
      log?.('点击小红书「发布」')
      // 发布按钮在 shadow DOM 里：普通选择器看不见，走 CDP 穿透 + 真实鼠标事件
      const qrShown = () => tab.eval('document.body.innerText.includes("扫码验证")').catch(() => false)
      let url = ''
      let scanned = false
      // 点发布 → 观察 12s：跳走=成功；弹「扫码验证」=风控要求人工扫码，窗口开着等用户扫
      for (let round = 0; round < 3; round += 1) {
        const hit = await tab.clickPierced('ce-btn bg-red', { timeout: round === 0 ? 120_000 : 15_000 })
        if (!hit.clicked) {
          const shot = `${process.env.TEMP || process.env.TMP || '.'}/xhs-submit-timeout.png`
          await tab.screenshot(shot).catch(() => {})
          throw new Error(`等了 2 分钟也没点到「发布」，截图在 ${shot}`)
        }
        log?.(`已点击「发布」（${hit.x},${hit.y}${round ? `，第 ${round + 1} 次` : ''}）`)
        const until = Date.now() + 12_000
        let needScan = false
        while (Date.now() < until) {
          await sleep(1500)
          url = await tab.eval('location.href').catch(() => '')
          if (!url.includes('/publish/publish')) return { published: true, url, scanned }
          if (await qrShown()) { needScan = true; break }
        }
        if (needScan) {
          log?.('小红书要求扫码验证：请在弹出的 Chrome 窗口里用小红书 App 扫码（二维码会自己刷新）')
          if (qrPath) {
            // 把二维码抠出来存成图：窗口可能被挡住，图可以直接发到聊天里让用户扫
            const dataUrl = await tab.eval(`(() => {
              const pick = el => el && el.width > 120 && el.height > 120 ? (el.toDataURL ? el.toDataURL('image/png') : '') : ''
              const canvas = [...document.querySelectorAll('canvas')].map(pick).find(Boolean)
              if (canvas) return canvas
              const img = [...document.querySelectorAll('img')].find(el => /qr|code/i.test(el.src || '') && el.naturalWidth > 120)
              return img ? img.src : ''
            })()`).catch(() => '')
            if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
              const { writeFile } = await import('node:fs/promises')
              await writeFile(qrPath, Buffer.from(dataUrl.split(',')[1], 'base64')).catch(() => {})
              log?.(`二维码已保存：${qrPath}`)
            }
          }
          const qrDeadline = Date.now() + Math.max(90_000, Number(waitMs || 0) * 1000)
          while (Date.now() < qrDeadline) {
            await sleep(3000)
            url = await tab.eval('location.href').catch(() => '')
            if (!url.includes('/publish/publish')) return { published: true, url, scanned: true }
            if (!(await qrShown())) { scanned = true; break }   // 扫完弹层关掉，再点一次
          }
          if (Date.now() >= qrDeadline) return { published: false, url, needScan: true }
        }
        await tab.clickText(['确认发布', '确定']).catch(() => false)
        await sleep(1200)
      }
      return { published: false, url }
    },
  },

  douyin: {
    name: '抖音',
    home: 'https://creator.douyin.com/creator-micro/content/upload',
    login: 'https://creator.douyin.com/',
    domain: 'douyin.com',
    cookieNames: ['sessionid', 'sessionid_ss'],
    titleSelectors: ['input[placeholder*="标题"]', 'input[placeholder*="作品标题"]'],
    editorSelectors: ['.zone-container [contenteditable="true"]', '[contenteditable="true"]', 'textarea[placeholder*="作品描述"]'],
    async fill(tab, payload, files, log) {
      const missing = []
      const selector = await firstVisible(tab, ['input[type=file]'], 45_000)
      if (!selector) throw new Error('抖音的上传入口没有出现')
      await tab.setFiles(['input[type=file]'], files)
      log?.('已选择视频文件，等待上传和处理')
      await sleep(4000)
      // 视频上传完成后进入发布页
      await firstVisible(tab, this.editorSelectors, 240_000)
      const editor = await tab.fillEditor(this.editorSelectors, { text: payload.desc })
      if (!editor) missing.push('作品描述')
      const title = await tab.fillInput(this.titleSelectors, payload.title).catch(() => false)
      log?.(`抖音：文案${editor ? '已填' : '未找到'}${title ? '，标题已填' : ''}`)
      return { missing }
    },
    async submit(tab, log) {
      log?.('点击抖音「发布」')
      const clicked = await tab.clickText(['发布', '立即发布'])
      if (!clicked) throw new Error('找不到抖音的发布按钮')
      await sleep(2500)
      return { published: !(await tab.eval('location.href')).includes('/upload') }
    },
  },
}

/** 从浏览器配置目录里读出来的 Cookie 判断有没有登录。 */
export function loginCookie(platform, cookies) {
  const recipe = RECIPES[platform]
  if (!recipe) return { ready: false, cookie: '', summary: { ready: false, count: 0, present: [] } }
  const jar = {}
  for (const cookie of cookies) jar[cookie.name] = cookie.value
  const summary = cookieSummary(jar, recipe.cookieNames)
  return { ready: summary.ready, cookie: Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; '), summary }
}

/** 登录后尽量读一下昵称，读不到不算失败。 */
export async function profileName(platform, tab) {
  try {
    if (platform === 'zhihu') {
      const me = await tab.eval(`fetch('https://www.zhihu.com/api/v4/me', { credentials: 'include' }).then(r => r.json()).catch(() => null)`)
      if (me?.name) return { name: me.name, avatar: me.avatar_url ?? '' }
    }
    if (platform === 'bilibili') {
      const me = await tab.eval(`fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' }).then(r => r.json()).catch(() => null)`)
      if (me?.data?.uname) return { name: me.data.uname, avatar: me.data.face ?? '' }
    }
  } catch {}
  return { name: '', avatar: '' }
}
