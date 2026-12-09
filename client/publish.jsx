// 发布页：多平台登录、统一内容预览、一键推送、发布任务。
import React from 'react'
import { request, toast } from './desk.js'
import { t, useLang } from './i18n.js'
import { Dialog, Icon, IconButton } from './ui.jsx'

const KIND_NAME = { article: '长文章', video: '视频', note: '图文' }
const STATUS_NAME = { draft: '草稿', ready: '待发', published: '已发', idea: '灵感', outline: '大纲' }

const emptyForm = { appid: '', secret: '', author: '', cookie: '' }

function usePublish() {
  const [data, setData] = React.useState(null)
  const [error, setError] = React.useState(null)
  const [busy, setBusy] = React.useState('')

  const load = React.useCallback(async () => {
    try {
      const next = await request('publish/state')
      setData(next)
      setError(null)
      return next
    } catch (err) {
      setError(err.message || String(err))
      return null
    }
  }, [])

  React.useEffect(() => { load() }, [load])

  // 有任务在跑时轮询；任务结束就停
  React.useEffect(() => {
    if (!data?.jobs?.some(row => row.status === 'running')) return
    const id = setInterval(load, 1400)
    return () => clearInterval(id)
  }, [data, load])

  const call = async (key, fn, message) => {
    setBusy(key)
    try {
      const result = await fn()
      if (message) toast(message)
      return result
    } catch (err) {
      toast(err.message || String(err), { error: true })
      return null
    } finally {
      setBusy('')
    }
  }

  return { data, setData, error, busy, call, load }
}

function AccountCard({ account, busy, onLogin, onLogout, onBrowser, onSync }) {
  const ready = account.authorized
  return (
    <article className={`md-pub-account ${ready ? 'is-ready' : ''}`}>
      <header>
        <span className="md-pub-dot" aria-hidden="true" />
        <strong>{account.name}</strong>
        <span className="md-pub-state">{ready ? (account.verified ? t('已连接') : t('待校验')) : t('未登录')}</span>
      </header>
      <p className="md-pub-note">{account.note}</p>
      <div className="md-pub-meta">
        {ready ? <span>{account.detail || t('凭证已保存在本机')}</span> : <span>{account.transport === 'api' ? t('需要 AppID') : t('需要登录 Cookie')}</span>}
        {account.mask ? <span className="md-pub-mask">{account.mask}</span> : null}
      </div>
      <div className="md-pub-actions">
        <button type="button" className="md-btn" onClick={() => onLogin(account)} disabled={Boolean(busy)}>{ready ? t('重新登录') : t('登录')}</button>
        {account.canSync ? <button type="button" className="md-btn is-quiet" onClick={() => onBrowser(account)} disabled={Boolean(busy)}>{t('打开登录窗口')}</button> : null}
        {account.canSync ? <button type="button" className="md-btn is-quiet" onClick={() => onSync(account)} disabled={Boolean(busy)}>{t('读取登录态')}</button> : null}
        {ready ? <button type="button" className="md-btn is-quiet" onClick={() => onLogout(account)} disabled={Boolean(busy)}>{t('退出')}</button> : null}
      </div>
    </article>
  )
}

function LoginDialog({ account, busy, onClose, onSave, onBrowser, onSync }) {
  useLang()
  const [form, setForm] = React.useState({ ...emptyForm, author: account.author ?? '' })
  const wechat = account.id === 'wechat'
  const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }))
  const submit = async event => {
    event.preventDefault()
    const payload = wechat ? { appid: form.appid.trim(), secret: form.secret.trim(), author: form.author.trim() } : { cookie: form.cookie.trim() }
    const ok = await onSave(account, payload)
    if (ok) onClose()
  }
  return (
    <Dialog title={t('登录 {name}', { name: account.name })} onClose={onClose} width={540}>
      <form className="md-form" onSubmit={submit}>
        {wechat ? (
          <>
            <label className="md-field"><span>{t('公众号 AppID')}</span><input value={form.appid} onChange={e => set('appid', e.target.value)} placeholder="wx..." autoFocus required /></label>
            <label className="md-field"><span>{t('AppSecret')}</span><input type="password" value={form.secret} onChange={e => set('secret', e.target.value)} placeholder={account.authorized ? t('留空表示不修改') : ''} required={!account.authorized} /></label>
            <label className="md-field"><span>{t('文章作者名')}</span><input value={form.author} onChange={e => set('author', e.target.value)} maxLength={16} placeholder={t('可选，公众号正文里显示的作者')} /></label>
            <small className="md-pub-hint">{t('在公众号后台「设置与开发 → 基本配置」里可以拿到 AppID 和 AppSecret；需要把本机 IP 加入白名单。密钥只保存在本机。')}</small>
          </>
        ) : (
          <>
            <label className="md-field">
              <span>{t('登录 Cookie')}</span>
              <textarea rows={4} value={form.cookie} onChange={e => set('cookie', e.target.value)} placeholder={account.id === 'bilibili' ? 'SESSDATA=...; bili_jct=...' : '逐段粘贴浏览器里复制的 Cookie'} required={!account.authorized} />
              <small className="md-pub-hint">{t('也可以先点「打开登录窗口」登录，再点「读取登录态」自动填。Cookie 只保存在本机，不会回传。')}</small>
            </label>
            <div className="md-pub-row">
              <button type="button" className="md-btn is-quiet" onClick={() => onBrowser(account)} disabled={Boolean(busy)}>{t('打开登录窗口')}</button>
              <button type="button" className="md-btn is-quiet" onClick={() => onSync(account)} disabled={Boolean(busy)}>{t('读取登录态')}</button>
            </div>
          </>
        )}
        <div className="md-form-foot">
          <button type="button" className="md-btn is-quiet" onClick={onClose}>{t('取消')}</button>
          <button type="submit" className="md-btn" disabled={Boolean(busy)}>{busy ? t('正在验证…') : t('保存并验证')}</button>
        </div>
      </form>
    </Dialog>
  )
}

function PreviewBlock({ platform, preview }) {
  const [open, setOpen] = React.useState(false)
  if (!preview) return <div className="md-pub-platform"><span>{t(platform.name)}</span><span className="md-pub-badge">{t('准备中…')}</span></div>
  const validation = preview.validation ?? {}
  const stats = validation.stats ?? {}
  const rich = platform.id === 'wechat' || platform.id === 'zhihu'
  return (
    <div className={`md-pub-platform ${validation.ok ? 'is-ok' : 'is-bad'}`}>
      <button type="button" className="md-pub-platform-head" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        <Icon name={open ? 'chevD' : 'chevR'} size={13} />
        <span>{t(platform.name)}</span>
        <span className={`md-pub-badge ${validation.ok ? 'is-ok' : 'is-bad'}`}>{validation.ok ? t('可发布') : t('需调整')}</span>
        <span className="md-pub-stats">{t('标题 {n}', { n: stats.titleLength ?? 0 })} · {t('正文 {n}', { n: stats.bodyLength ?? 0 })}{stats.images ? ` · ${t('图 {n}', { n: stats.images })}` : ''}</span>
      </button>
      {open ? (
        <div className="md-pub-preview">
          {validation.errors?.length ? <ul className="md-pub-issues is-bad">{validation.errors.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
          {validation.warnings?.length ? <ul className="md-pub-issues">{validation.warnings.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
          {preview.notes?.length ? <ul className="md-pub-issues is-muted">{preview.notes.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
          {rich ? (
            <div className="md-pub-rich" dangerouslySetInnerHTML={{ __html: preview.payload.contentHtml ?? '' }} />
          ) : (
            <pre className="md-pub-text">{preview.payload.desc ?? preview.payload.title ?? ''}</pre>
          )}
        </div>
      ) : null}
    </div>
  )
}

function JobCard({ job }) {
  const [open, setOpen] = React.useState(false)
  const tone = job.status === 'done' ? 'is-ok' : job.status === 'partial' ? 'is-warn' : job.status === 'error' ? 'is-bad' : ''
  return (
    <article className={`md-pub-job ${tone}`}>
      <header>
        <strong>{job.title}</strong>
        <span className={`md-pub-badge ${tone}`}>{job.status === 'running' ? t('推送中…') : job.status === 'done' ? t('完成') : job.status === 'partial' ? t('部分完成') : job.status === 'error' ? t('失败') : job.status}</span>
        <button type="button" className="md-btn is-quiet" onClick={() => setOpen(value => !value)}>{open ? t('收起') : t('详情')}</button>
      </header>
      <div className="md-pub-targets">
        {job.targets.map(target => (
          <span key={target.platform} className={`md-pub-target is-${target.status}`} title={target.detail}>
            {target.name} · {target.status === 'ok' ? t('已推送') : target.status === 'ready' ? t('待确认') : target.status === 'running' ? t('进行中') : target.status === 'queued' ? t('排队') : target.status === 'error' ? t('失败') : t('已取消')}
            {target.url ? <a href={target.url} target="_blank" rel="noreferrer"><Icon name="upRight" size={11} /></a> : null}
          </span>
        ))}
      </div>
      {open ? (
        <div className="md-pub-job-detail">
          {job.targets.map(target => target.detail ? <p key={target.platform}><b>{target.name}</b>：{target.detail}</p> : null)}
          {job.log?.length ? <pre className="md-pub-log">{job.log.map(line => `[${new Date(line.at).toLocaleTimeString()}] ${line.platform}: ${line.message}`).join('\n')}</pre> : null}
        </div>
      ) : null}
    </article>
  )
}

export function PublishView() {
  useLang()
  const { data, setData, error, busy, call, load } = usePublish()
  const [selected, setSelected] = React.useState('')
  const [checked, setChecked] = React.useState({})
  const [previews, setPreviews] = React.useState({})
  const [login, setLogin] = React.useState(null)
  const [autoSubmit, setAutoSubmit] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [form, setForm] = React.useState({ author: '', exportDir: '', chromePath: '' })

  const library = data?.library ?? []
  const current = library.find(item => item.id === selected) ?? null
  const platforms = data?.platforms ?? []
  const allowed = current ? (platforms.filter(platform => platform.accepts?.includes(current.kind))) : []
  const checkedIds = allowed.filter(platform => checked[platform.id]).map(platform => platform.id)

  // 默认选中第一条可发布内容
  React.useEffect(() => {
    if (selected || !library.length) return
    setSelected(library[0].id)
  }, [library, selected])

  // 换了内容后，默认勾选已登录的平台；一个都没登录就先勾第一个
  const authSig = (data?.platforms ?? []).map(platform => `${platform.id}:${platform.authorized ? 1 : 0}`).join(',')
  React.useEffect(() => {
    if (!current) return
    const next = {}
    const targets = platforms.filter(platform => platform.accepts?.includes(current.kind))
    for (const platform of targets) next[platform.id] = Boolean(platform.authorized)
    if (!targets.some(platform => next[platform.id]) && targets[0]) next[targets[0].id] = true
    setChecked(next)
    setPreviews({})
  }, [current?.id, authSig])

  // 拉每个平台的预览和校验
  React.useEffect(() => {
    if (!current) return
    let live = true
    const targets = platforms.filter(platform => platform.accepts?.includes(current.kind))
    for (const platform of targets) {
      request('publish/preview', { itemId: current.id, platform: platform.id })
        .then(preview => { if (live) setPreviews(prev => ({ ...prev, [platform.id]: preview })) })
        .catch(() => {})
    }
    return () => { live = false }
  }, [current?.id])

  React.useEffect(() => {
    if (!data) return
    setAutoSubmit(Boolean(data.settings?.autoSubmit))
    setForm({ author: data.settings?.author ?? '', exportDir: data.settings?.exportDir ?? '', chromePath: data.settings?.chromePath ?? '' })
  }, [data?.settings])

  const saveLogin = async (account, payload) => {
    const next = await call(`login-${account.id}`, () => request('publish/login', { platform: account.id, ...payload }), t('{name} 已登录', { name: account.name }))
    if (next) { setData(next); setLogin(null); return true }
    return false
  }
  const browserOpen = async account => {
    const result = await call(`browser-${account.id}`, () => request('publish/browser.open', { platform: account.id }), null)
    if (result) toast(t('浏览器已打开，请完成登录后再点「读取登录态」'))
  }
  const browserSync = async account => {
    const next = await call(`sync-${account.id}`, () => request('publish/browser.sync', { platform: account.id }), t('{name} 登录态已读取', { name: account.name }))
    if (next) setData(next)
  }
  const logout = async account => {
    const next = await call(`logout-${account.id}`, () => request('publish/logout', { platform: account.id }), t('已退出 {name}', { name: account.name }))
    if (next) setData(next)
  }
  const push = async () => {
    if (!current) return toast(t('先选一条内容'), { error: true })
    if (!checkedIds.length) return toast(t('至少选一个平台'), { error: true })
    const result = await call('push', () => request('publish/push', { itemId: current.id, platforms: checkedIds, options: { autoSubmit } }))
    if (result?.job) {
      toast(t('已开始推送，完成后会显示在下方'))
      load()
    }
  }
  const packageOne = async platform => {
    if (!current) return
    const result = await call(`package-${platform.id}`, () => request('publish/package', { itemId: current.id, platform: platform.id }), t('发布包已生成'))
    if (result?.dir) toast(t('已打开：{dir}', { dir: result.dir }))
  }
  const saveSettings = async event => {
    event.preventDefault()
    const next = await call('settings', () => request('publish/settings', { ...form, autoSubmit }), t('推送设置已保存'))
    if (next) setData(next)
  }

  if (error && !data) return <div className="md-page md-publish"><p className="md-muted">{t('发布页加载失败：{error}', { error })}</p><button type="button" className="md-btn" onClick={load}>{t('重试')}</button></div>
  if (!data) return <div className="md-page md-publish"><div className="md-loading"><span className="md-shimmer">{t('正在连接各个平台…')}</span></div></div>

  return (
    <div className="md-page md-publish">
      <header className="md-page-head">
        <div>
          <h1>{t('发布')}</h1>
          <p className="md-page-sub">{t('一处写好，按平台规则自动转换，再推送到公众号、知乎、小红书、抖音和 B 站。')}</p>
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" className="md-btn is-quiet" onClick={() => setSettingsOpen(value => !value)}><Icon name="gear" size={14} />{t('推送设置')}</button>
        <IconButton icon="refresh" label={t('刷新')} onClick={load} />
      </header>

      {settingsOpen ? (
        <form className="md-panel md-pub-settings" onSubmit={saveSettings}>
          <header><h2>{t('推送设置')}</h2></header>
          <div className="md-pub-settings-grid">
            <label className="md-field"><span>{t('默认作者名')}</span><input value={form.author} onChange={e => setForm(prev => ({ ...prev, author: e.target.value }))} placeholder={t('公众号和知乎正文里的作者')} /></label>
            <label className="md-field"><span>{t('发布包目录')}</span><input value={form.exportDir} onChange={e => setForm(prev => ({ ...prev, exportDir: e.target.value }))} placeholder={data.settings?.defaultExportDir} /></label>
            <label className="md-field"><span>{t('浏览器路径（可选）')}</span><input value={form.chromePath} onChange={e => setForm(prev => ({ ...prev, chromePath: e.target.value }))} placeholder="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" /></label>
            <label className="md-pub-check-line"><input type="checkbox" checked={autoSubmit} onChange={e => setAutoSubmit(e.target.checked)} /><span>{t('浏览器助手填完后自动点发布（实验性）')}</span><small>{t('默认只把内容填进浏览器，由你确认后手动发布。')}</small></label>
          </div>
          <div className="md-form-foot">
            <button type="button" className="md-btn is-quiet" onClick={() => request('publish/browser.shutdown').then(load).catch(() => {})}>{t('关闭登录浏览器')}</button>
            <button type="submit" className="md-btn" disabled={Boolean(busy)}>{t('保存')}</button>
          </div>
        </form>
      ) : null}

      <section>
        <div className="md-section-head"><h2>{t('账号')}</h2><span className="md-page-sub">{t('密钥只保存在本机；公众号走官方接口，其余平台用本机浏览器助手。')}</span></div>
        <div className="md-pub-accounts">
          {platforms.map(account => (
            <AccountCard key={account.id} account={account} busy={busy} onLogin={setLogin} onLogout={logout} onBrowser={browserOpen} onSync={browserSync} />
          ))}
        </div>
      </section>

      <section>
        <div className="md-section-head"><h2>{t('选择内容并推送')}</h2><span className="md-page-sub">{t('长文章可推公众号和知乎；视频可推抖音、B 站和小红书；图文可推小红书。')}</span></div>
        {!library.length ? <div className="md-empty"><div className="md-empty-title">{t('还没有可发布的内容')}</div>{t('先在「内容」里写一篇成稿，或上传一个视频。')}</div> : (
          <div className="md-pub-grid">
            <aside className="md-pub-library">
              {library.map(item => (
                <button type="button" key={item.id} className={`md-pub-item ${item.id === selected ? 'is-on' : ''}`} onClick={() => setSelected(item.id)}>
                  <span className={`md-pub-kind is-${item.kind}`}>{t(KIND_NAME[item.kind] ?? item.kind)}</span>
                  <strong>{item.title || t('未命名')}</strong>
                  <small>{t(STATUS_NAME[item.status] ?? item.status)} · {item.platforms?.map(id => platforms.find(p => p.id === id)?.short).filter(Boolean).join(' / ')}</small>
                </button>
              ))}
            </aside>
            <div className="md-pub-work">
              {current ? (
                <>
                  <header className="md-pub-work-head">
                    <div>
                      <strong>{current.title}</strong>
                      <p>{t('统一格式会按每个平台重新排版：标题长度、正文结构、图片数量和标签都会自动适配。')}</p>
                    </div>
                  </header>
                  <div className="md-pub-platforms">
                    {allowed.map(platform => (
                      <div key={platform.id} className="md-pub-platform-row">
                        <label className="md-pub-check">
                          <input type="checkbox" checked={Boolean(checked[platform.id])} onChange={e => setChecked(prev => ({ ...prev, [platform.id]: e.target.checked }))} />
                          <span>{t(platform.name)}</span>
                          <small>{platform.transport === 'api' ? t('接口推送') : t('浏览器填写')} · {platform.authorized ? t('已登录') : t('未登录，会导出发布包')}</small>
                        </label>
                        <button type="button" className="md-btn is-quiet" onClick={() => packageOne(platform)} disabled={Boolean(busy)}>{t('导出发布包')}</button>
                        <PreviewBlock platform={platform} preview={previews[platform.id]} />
                      </div>
                    ))}
                  </div>
                  <div className="md-pub-submit">
                    <span className="md-pub-hint">{t('已选 {n} 个平台', { n: checkedIds.length })}</span>
                    <button type="button" className="md-btn is-primary" onClick={push} disabled={Boolean(busy) || !checkedIds.length}>
                      <Icon name="send" size={15} />{busy === 'push' ? t('正在推送…') : t('推送到选中的平台')}
                    </button>
                  </div>
                </>
              ) : <div className="md-empty">{t('从左边选一条内容')}</div>}
            </div>
          </div>
        )}
      </section>

      <section>
        <div className="md-section-head"><h2>{t('推送任务')}</h2><span className="md-page-sub">{t('浏览器助手推送时，内容会填进打开的创作页，默认停下来等你确认。')}</span></div>
        {!data.jobs?.length ? <div className="md-empty">{t('还没有推送任务')}</div> : <div className="md-pub-jobs">{data.jobs.map(row => <JobCard key={row.id} job={row} />)}</div>}
      </section>

      {login ? (
        <LoginDialog
          account={login}
          busy={busy}
          onClose={() => setLogin(null)}
          onSave={saveLogin}
          onBrowser={browserOpen}
          onSync={browserSync}
        />
      ) : null}
    </div>
  )
}
