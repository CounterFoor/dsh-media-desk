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
    titleSelectors: ['input[placeholder*="标题"]', '.d-text input', 'input[placeholder*="填写标题"]'],
    editorSelectors: ['.ql-editor', '.d-text [contenteditable="true"]', 'div[contenteditable="true"]'],
    async fill(tab, payload, files, log) {
      const missing = []
      const isVideo = payload.mode === 'video'
      // 先选图文 / 视频
      const tabLabel = isVideo ? ['上传视频', '视频'] : ['上传图文', '图文']
      await tab.clickText(tabLabel).catch(() => {})
      await sleep(1500)
      const selector = await firstVisible(tab, ['input[type=file]'], 45_000)
      if (!selector) throw new Error('小红书的文件上传入口没有出现')
      await tab.setFiles(['input[type=file]'], files)
      log?.(isVideo ? '已选择视频文件，等待上传和处理' : `已选择 ${files.length} 张图片`)
      // 视频要等转码，标题框出现说明进入编辑页
      await firstVisible(tab, this.titleSelectors, 180_000)
      const title = await tab.fillInput(this.titleSelectors, payload.title)
      if (!title) missing.push('标题')
      const editor = await tab.fillEditor(this.editorSelectors, { text: payload.desc })
      if (!editor) missing.push('正文')
      log?.(`小红书：标题${title ? '已填' : '未找到'}，正文${editor ? '已填' : '未找到'}`)
      return { missing }
    },
    async submit(tab, log) {
      log?.('点击小红书「发布」')
      const clicked = await tab.clickText(['发布笔记', '发布'])
      if (!clicked) throw new Error('找不到小红书的发布按钮')
      await sleep(2500)
      return { published: !(await tab.eval('location.href')).includes('/publish/publish') }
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
