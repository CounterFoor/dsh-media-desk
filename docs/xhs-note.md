# 每日图文：把文本汇总排成小红书图文并定时发布

> 状态：已实现（2.9.2）。需求、设计、规格与验收都在这一页，改实现时请同步改这里。

## 1. 需求

**背景.** 「每日 AI 方面工作汇总摘要」定时任务每天 08:30 把多模态 / VLM / Agent 的进展汇总成一段文本，直接发到微信群。这段文本只在会话里存在，既不落盘也不能变成图文发小红书。

**目标.** 把「已有文本」自动变成小红书可发的 3:4 图文，并按天定时发出。

**用户故事.**

1. 作为日更账号的作者，我每天只需要看一遍卡片的图，确认后发布，不再手动排版。
2. 作为维护者，改文案结构时不用改代码：给一份结构化 JSON 就能控制分页、标题、话题。
3. 作为谨慎的账号持有者，默认流程**不自动点发布**：脚本只把内容填进创作页，我确认后再点。

**非目标.** 不做视频笔记、不做小红书开放接口（没有）；不替代人工审稿；不做多账号矩阵。

## 2. 设计

```
定时任务（08:30）──写──▶ ~/Documents/自媒体工作台/每日AI汇总/YYYY-MM-DD.md
                                   │
定时任务（09:10 图文）──读──────────┘
        │
        ├─ src/publish/note.js   : 纯文本 → {title,pages,desc,tags}（小标题切段、按长度分页）
        ├─ src/publish/cards.js  : 结构 → 封面/内页/尾页的 HTML → 无头浏览器截 1080×1440 PNG
        ├─ src/cli/xhs-note.mjs  : 编排（出图 / --publish 填入 / --submit 发布）
        └─ src/publish/xhs.js    : BrowserBridge + RECIPES.xhs，填标题正文、上传图片、可选点发布
```

**为什么不用生图模型画卡片.** 卡片是排版工作，CSS 更可控、可复现、不烧额度，也不会把中文渲染错。

**为什么发布要另起浏览器.** DSH 的 HTTP 路由都要求 Host/Origin 与登录凭证（`requestRejection`），外部脚本打不通；所以 CLI 直接复用发布模块的 `BrowserBridge`，和界面里点「发布」走同一套选择器配方。

**为什么不点发布也能算打通.** 小红书创作页的草稿可以人工改、可以丢掉；自动点发布一旦选择器漂移，风险是「发出半成品」。默认停在这一步。

## 3. 规格

### 3.1 输入

`--text <file>`：纯文本 / Markdown。识别两种小标题写法：

- 显式：`### 标题`、`【标题】`、`**标题**`、`一、标题`、`1. 标题`；
- 隐式：前后都是空行、≤24 字、不以句号结尾的独立短行。

第一段「只有小标题没有正文」的那一行当整篇标题；否则用第一页小标题。正文按 `BODY_MAX = 170` 字分页（优先在句号/分号处断）。

`--note <note.json>`：结构化输入，字段全部可选但要有 `pages` 或 `text`：

```json
{
  "title": "多模态迎来一次小重构",
  "kicker": "第 345 期 · AI 速览",
  "subtitle": "一句话副标题（可省）",
  "ending": "尾页结语（可省）",
  "tags": ["AI", "多模态", "大模型"],
  "pages": [{ "heading": "Qwen4-VL 放出 1M 上下文版本", "body": "…" }]
}
```

限额：标题 ≤ 20 字、正文 ≤ 900 字、每页 ≤ 170 字、小标题 ≤ 30 字、页数 ≤ 16、话题 ≤ 8 个且每个 ≤ 12 字（与 `LIMITS.xhs` 一致）。

### 3.2 卡片

- 尺寸 **1080×1440**（3:4），PNG，单页约 220–250KB。
- 张数 = 页数 + 2：封面 `01-cover.png`、内页 `02-page.png…`、尾页 `NN-end.png`，文件名顺序就是发布顺序。
- 配色：纸 `#F6F3EC`、墨 `#1F1D19`、朱砂 `#B03A2A`；字体 `Microsoft YaHei / PingFang SC`，全部内联 CSS、无外链资源。
- 封面：栏目 + 日期、kicker、大标题（按字数 108/94/82/74px，`text-wrap:balance`）、副标题、「本期看点」前 3 个小标题、期号水印、话题 chips、「左滑看正文」。
- 内页：强调短线 + 小标题 52px + 正文自适应字号（≤70 字 46px、≤120 字 40px、更长 36px，行高 1.98），内容块在页内垂直居中；右下页码水印。
- **模板**（`--template`）：`journal` 期刊米白（默认）、`tech` 暗色科技、`note` 手帐便签、`bold` 大字报红黑。模板只换配色/底纹/数字字体/装饰（胶带、色块、描边水印），版式骨架不变。样例见 `docs/previews/<模板>-cover.png`、`<模板>-page.png`。
- 模板令牌在 `src/publish/cards.js` 的 `PALETTES`（paper/ink/body/muted/accent/line/soft/grid/numbers/weight/marker/watermark/glow/tape）。
- 尾页：「今天这些事 / 值得三分钟」+ 结语 + 话题 chips + 「关注我，每天一篇 AI 速览」。
- 所有文本走 `escapeHtml`，标题里的 HTML 不会被执行。

### 3.3 CLI

```bash
xhs-note --text <正文.md> [--out <目录>] [--template <name>] [--publish] [--probe] [--submit] [--wait-verify <秒>] [--qr <png>]
xhs-note --note <note.json> [--out <目录>] [--template <name>] [--publish] [--probe] [--submit] [--wait-verify <秒>] [--qr <png>]
xhs-note --check        # 浏览器能否打开、小红书是否已登录（只读）
xhs-note --login        # 打开扫码登录，拿到 web_session 即存
```

- 默认输出目录：`~/Documents/自媒体工作台/每日AI汇总-图文/YYYY-MM-DD/`，同时写一份 `note.json` 便于复用结构。
- `--publish`：填入创作页（标题、正文、图片），**不点发布**；`--submit`：填入后点发布（点了会等页面跳走，没跳会重点一次）。
- `--submit` 遇小红书「扫码验证」时的两个开关：`--wait-verify <秒>`（默认 900，最少 90）等扫码多久；`--qr <png>` 把弹层里的二维码存成 PNG。
- `--probe`：只做发布前演练——填完之后找一遍「发布」按钮、确认它不是禁用态，但**不点**，用于验证改版后的选择器还灵不灵。
- `--template`：图片模板，缺省 `journal`（期刊米白）；也可在 `note.json` 里写 `"template": "tech"`。
- `--date`（日期与期号来源）、`--brand`（栏目名）、`--title`（覆盖标题）、`--browser`、`--port`。
- stdout 最后一行是 JSON（`ok/files/published/url/detail`），过程日志在 stderr，便于定时任务里判断成功与否。

### 3.4 发布路径

`NotePublisher(root)`：`root = $DSH_HOME/media-desk`。

1. 用 `publish.json` 里的 `chromePath/chromePort`（默认 9333）启动独立浏览器配置（`<root>/browser-profile`），登录态在那里常驻；
2. 打开 `https://creator.xiaohongshu.com/publish/publish`，点「上传图文/图文」；
3. `DOM.setFileInputFiles` 一次传入全部图片，等标题框出现；
4. 填标题与正文（正文末尾拼 `#话题`）；
5. 关掉首次上传后的「图片可以编辑啦」引导层（点「我知道了」），它会挡住标题框；
6. 只有 `submit` 才点「发布」：**这个按钮在 shadow DOM 里**（`querySelectorAll` 完全看不见，按文字点会误点到左侧导航的「发布笔记」），所以用 CDP `DOM.getDocument({pierce:true})` 穿透找到 `button.ce-btn.bg-red`，取盒模型中心派发 `Input.dispatchMouseEvent` 真实点击；点完等 URL 离开 `/publish/publish`，没跳走就再点一次；
7. 未登录直接报错：「小红书还没有登录，先运行一次 --login 扫码」。

**点发布会遇到扫码风控。** 2026-12-11 实测：点「发布」后小红书弹出「扫码验证」（"为保护账号安全，请使用已登录该账号的「小红书 APP」扫码验证身份"，二维码 1 分钟失效）——CDP 驱动的浏览器被判成可疑设备。为此：

- `--submit` 后自动识别这个弹层并等待扫码：`--wait-verify <秒>`（最少 90 秒，默认 900），扫完自动点「确认发布」并等跳转；
- `--qr <png>` 把弹层里的 canvas 二维码抠成 PNG，便于直接发到聊天里扫；
- 无人值守的场景不要依赖扫码：走「只填不发 + 手机 App 草稿箱一键发布」（见 3.5）。

**实测有效的选择器**（2026-12-11，创作页 SPA）：

| 位置 | 选择器 |
| --- | --- |
| 标题 | `input[placeholder*="填写标题"]`（备用 `input.d-text`，无 maxlength，20 字限制只在服务端） |
| 正文 | `div.tiptap.ProseMirror[contenteditable="true"][role="textbox"]`（TipTap，只认富文本，必须包 `<p>`） |
| 图片入口 | `input[type=file][accept*="png"]`（页面同时有收视频的 file input，别选错） |
| 图片编辑 | 「上传图文」标签页（默认停在「上传视频」） |
| 发布按钮 | `button.ce-btn.bg-red`（**shadow DOM 内**，需 CDP 穿透；同排「暂存离开」是 `ce-btn white`） |

**填完后 `publish()` 会核验**：标题 / 正文任一个回读为空，`filled.missing` 非空，直接返回 `ok:false` + 「自动填入失败：…」，不会假装成功。

**正文排版.** `normalizeNote` 生成的 `desc` 是编号列表（`1. 小标题` + 换行 + 正文段），填进编辑器时每行包一个 `<p>`，小红书才会保留分段。

### 3.5 定时编排

两个 DSH 定时任务，都投递到固定的发布会话（保证有上下文、能看到失败）：

| 时间 | 任务 | 动作 |
| --- | --- | --- |
| 08:30 | 每日 AI 汇总 | 写完发群，并把定稿写到 `~/Documents/自媒体工作台/每日AI汇总/YYYY-MM-DD.md` |
| 08:30 | 小红书图文 | 等当天 md 落盘（≤30 分钟）→ 校验格式 → `--template journal --publish`（只填不发）→ 写 `<out>/filled.json` → 站内通知「去手机草稿箱点发布」 |

为什么拆两步：汇总可能晚点、可能改稿；图文任务只读文件，文本一改重跑一遍就行，不用重跑整条汇总。

**为什么是「只填不发」。** 小红书对自动化浏览器要求手机扫码验证，扫码必须有人在场，做不到无人值守；而填进创作页的内容会同步到账号草稿箱，手机上点一下就能发。人在电脑前时，回一句「现在发」，再跑 `--publish --submit --wait-verify 900 --qr tmp-qr.png`，把二维码发到聊天里扫即可自动完成发布。08:30 这类「生成与发布同一分钟」的排法，必须让发布任务**等文件**而不是固定延时。

### 3.7 本机已配置的每日编排

| 时间 | 任务 | 动作 |
| --- | --- | --- |
| 08:30 | 每日 AI 汇总（原任务） | 汇总当天进展并写入 `每日AI汇总/<日期>.md` |
| 08:30 | `每日 08:30 生成小红书图文并填入草稿`（每日重复） | 等稿件 ≤30 分钟 → 校验 → `--template journal --publish` → 写 `<out>/filled.json` → 站内通知 |
| 手动 | 现场发布 | 用户说「现在发」时跑 `--publish --submit --wait-verify 900 --qr tmp-qr.png`，把二维码发聊天里扫 |

- 判重靠 `<out>/filled.json`；只有 `--submit` 真正发出并跳转成功才写 `published.json`。
- 原来 09:10 的兜底任务已删除：它和 08:30 都会填草稿，重复触发会建出两份草稿。
- 小红书登录态过期时任务只通知「需要扫码」，不会硬发。

## 4. 失败与回退

| 现象 | 处理 |
| --- | --- |
| `--check` 报未登录 | `--login` 扫码；登录态存在 `<root>/browser-profile`，一般不会每周都要扫 |
| 创作页改版、找不到输入框 | 改 `src/publish/recipes.js` 的 `RECIPES.xhs`，界面的发布面板同样受益 |
| 图片被裁 | 卡片固定 3:4、1080×1440，小红书会压缩但不裁 |
| 想只导出不发 | 去掉 `--publish`，图在输出目录里，手动传 |
| 定时任务跑失败 | 会话里会贴出 CLI 的 `{ok:false,error}`，按报错修；第二天照常 |
| 点发布后弹「扫码验证」 | 不是 bug，是风控；`--wait-verify` 等扫码，或改走「只填不发 + 手机草稿箱发布」 |
| `Node is not a file input element` | 老写法用 `DOM.querySelector` 的 `nodeId`，SPA 里节点会卸载失效；现在用 `Runtime.evaluate` 的 `objectId`（失败再退 `backendNodeId`） |
| 标签页停在 `about:blank` | `/json/new?url=` 在新版 Chrome 里被当成整串 URL；`open()` 现在 openTab 之后再显式 `goto` |
| 「标题未找到」但页面明明有输入框 | 正文/标题是异步挂载的，点标签页前要等按钮渲染出来（`waitLabel`），上传后最多等 5 分钟 |

**两条已经建好的定时任务**：`schedule-bc5dcc53…`（08:30 汇总 + 落盘）、`schedule-c6026e86…`（09:10 图文 + 填入 + `de_channel_send` 站内通知）。

## 5. 验收

- [x] 纯文本 → 卡片：标题、副标题、看点、页数、期号、话题正确（`test/note.test.js`、`test/cards.test.js`，16 例）。
- [x] 卡片渲染为 1080×1440 PNG，无外链资源、无字体缺字。
- [x] `--check` 能报告登录态；`--publish` 能把 5 张图 + 标题正文填进创作页（不点发布）。
- [x] `--submit` 只在显式给出时点发布。
- [x] `--submit` 能识别「扫码验证」弹层并等待扫码，`--qr` 可导出二维码 PNG（2026-12-11 实机验证到弹层；扫码未被系统识别，故日常改为只填不发）。
- [x] README（中/英）有入口，本文件记录需求/设计/规格。

