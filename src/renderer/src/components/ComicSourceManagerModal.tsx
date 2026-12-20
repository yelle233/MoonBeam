import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, ChevronDown, Code2, Download, ExternalLink, FileJson, Globe, Library, Link2, Loader2, Plus, Settings2, SlidersHorizontal, Sparkles, Trash2, X } from 'lucide-react'
import { MOONBEAM_COMICS_TUTORIAL_URL } from '../../../shared/docsLinks'
import { parseCustomHeadersText } from '../../../shared/comics/customHeaders'
import { SAMPLE_JSON_COMIC_SOURCE_TEMPLATE } from '../../../shared/comics/customSourceCompiler'
import type {
  ComicSourceSummary,
  CustomComicSourceRecord,
  OpdsLibraryInput,
  OpdsLibraryRecord,
  SuwayomiAuthMode,
  SuwayomiServerInput,
  SuwayomiServerRecord
} from '../../../shared/types'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'

export type SourceManagerAddKind = 'suwayomi' | 'opds' | 'custom'
type ManagerTab = 'list' | 'add'
type ImportMode = 'url' | 'code'

export interface ComicSourceManagerModalProps {
  open: boolean
  onClose: () => void
  initialTab?: ManagerTab
  initialAddKind?: SourceManagerAddKind
  editingSuwayomi?: SuwayomiServerRecord | null
  editingOpds?: OpdsLibraryRecord | null
  suwayomiServers: SuwayomiServerRecord[]
  opdsLibraries: OpdsLibraryRecord[]
  customSources: CustomComicSourceRecord[]
  nonCustomDiscoverSources: ComicSourceSummary[]
  onChanged: (selectTargetId?: string) => Promise<void>
}

const AUTH_MODE_CHOICES: Array<{ value: SuwayomiAuthMode; label: string; badge: string }> = [
  { value: 'none', label: '无认证', badge: '无认证' },
  { value: 'basic', label: 'Basic Auth', badge: 'Basic' },
  { value: 'bearer', label: 'Bearer Token', badge: 'Bearer' },
    { value: 'ui_login', label: 'UI 登录', badge: 'UI 登录' }
]

const ADD_KIND_CHOICES: Array<{ value: SourceManagerAddKind; label: string }> = [
  { value: 'suwayomi', label: 'Suwayomi' },
  { value: 'opds', label: 'OPDS 书库' },
  { value: 'custom', label: '自定义规则' }
]

function splitLangs(text: string): string[] {
  return text.split(',').map((lang) => lang.trim()).filter(Boolean)
}

function parseHeadersJson(text: string): string | undefined {
  const trimmed = text.trim()
  return trimmed ? JSON.stringify(parseCustomHeadersText(trimmed)) : undefined
}

function clearingFor(keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.filter((key) => key !== 'customHeadersJson').map((key) => [key, '']))
}

export function ComicSourceManagerModal({
  open,
  onClose,
  initialTab,
  initialAddKind,
  editingSuwayomi,
  editingOpds,
  suwayomiServers,
  opdsLibraries,
  customSources,
  nonCustomDiscoverSources,
  onChanged
}: ComicSourceManagerModalProps) {
  const [tab, setTab] = useState<ManagerTab>('list')
  const [addKind, setAddKind] = useState<SourceManagerAddKind>('suwayomi')
  const [editS, setEditS] = useState<SuwayomiServerRecord | null>(null)
  const [editO, setEditO] = useState<OpdsLibraryRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [sName, setSName] = useState('')
  const [sUrl, setSUrl] = useState('')
  const [sMode, setSMode] = useState<SuwayomiAuthMode>('none')
  const [sUser, setSUser] = useState('')
  const [sPass, setSPass] = useState('')
  const [sToken, setSToken] = useState('')
  const [sLangs, setSLangs] = useState('')
  const [sHeaders, setSHeaders] = useState('')
  const [sClearAuth, setSClearAuth] = useState(false)
  const [sClearHeaders, setSClearHeaders] = useState(false)
  const [sAdvOpen, setSAdvOpen] = useState(false)
  const [sTest, setSTest] = useState<string | null>(null)

  const [oName, setOName] = useState('')
  const [oUrl, setOUrl] = useState('')
  const [oUser, setOUser] = useState('')
  const [oPass, setOPass] = useState('')
  const [oApiKey, setOApiKey] = useState('')
  const [oHeaders, setOHeaders] = useState('')
  const [oClear, setOClear] = useState(false)
  const [oAdvOpen, setOAdvOpen] = useState(false)

  const [importMode, setImportMode] = useState<ImportMode>('url')
  const [subUrl, setSubUrl] = useState('')
  const [ruleDraft, setRuleDraft] = useState('')

  const [invalid, setInvalid] = useState<Record<string, boolean>>({})
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setInvalid({})
    setError(null)
  }, [tab, addKind])
  useEffect(() => {
    setInvalid((prev) => ({
      ...prev,
      sName: sName.trim() ? false : prev.sName,
      sUrl: sUrl.trim() ? false : prev.sUrl,
      oName: oName.trim() ? false : prev.oName,
      oUrl: oUrl.trim() ? false : prev.oUrl,
      subUrl: subUrl.trim() ? false : prev.subUrl,
      ruleDraft: ruleDraft.trim() ? false : prev.ruleDraft
    }))
  }, [sName, sUrl, oName, oUrl, subUrl, ruleDraft])

  function requireFields(fields: Array<[string, string, boolean]>, message?: string): boolean {
    const missing = fields.filter(([, , ok]) => !ok)
    if (missing.length === 0) return true
    setInvalid(Object.fromEntries(missing.map(([key]) => [key, true])))
    setError(message ?? `请填写${missing.map(([, label]) => label).join('和')}`)
    bodyRef.current?.querySelector<HTMLElement>(`[data-field="${missing[0][0]}"]`)?.focus()
    return false
  }

  const total = suwayomiServers.length + opdsLibraries.length + customSources.length + nonCustomDiscoverSources.length

  function fillSuwayomi(rec: SuwayomiServerRecord | null): void {
    setSName(rec?.name ?? '')
    setSUrl(rec?.serverUrl ?? '')
    setSMode(rec?.authMode ?? 'none')
    setSUser('')
    setSPass('')
    setSToken('')
    setSLangs(rec?.defaultLangs?.join(', ') ?? '')
    setSHeaders('')
    setSClearAuth(false)
    setSClearHeaders(false)
    setSAdvOpen(Boolean(rec && (rec.authMode !== 'none' || rec.defaultLangs?.length || rec.configuredAuthKeys.includes('customHeadersJson'))))
    setSTest(null)
  }

  function fillOpds(rec: OpdsLibraryRecord | null): void {
    setOName(rec?.name ?? '')
    setOUrl(rec?.catalogUrl ?? '')
    setOUser('')
    setOPass('')
    setOApiKey('')
    setOHeaders('')
    setOClear(false)
    setOAdvOpen(Boolean(rec && rec.configuredAuthKeys.length > 0))
  }

  useEffect(() => {
    if (!open) return
    const nextS = editingSuwayomi ?? null
    const nextO = editingOpds ?? null
    setError(null)
    setNotice(null)
    setTab(nextS || nextO ? 'add' : initialTab ?? 'list')
    setAddKind(nextS ? 'suwayomi' : nextO ? 'opds' : initialAddKind ?? 'suwayomi')
    setEditS(nextS)
    setEditO(nextO)
    fillSuwayomi(nextS)
    fillOpds(nextO)
    setSubUrl('')
    setRuleDraft('')
    setImportMode('url')
    // Only the open transition and explicit inputs should reset the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, initialAddKind, editingSuwayomi, editingOpds])

  if (!open) return null

  const errorText = (err: unknown): string => stripComicIpcErrorPrefix(err)

  async function runAction(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  function openAddFor(kind: SourceManagerAddKind): void {
    setEditS(null)
    setEditO(null)
    setAddKind(kind)
    fillSuwayomi(null)
    fillOpds(null)
    setError(null)
    setTab('add')
  }

  function editSuwayomi(srv: SuwayomiServerRecord): void {
    setEditS(srv)
    setEditO(null)
    setAddKind('suwayomi')
    fillSuwayomi(srv)
    setError(null)
    setTab('add')
  }

  function editOpds(lib: OpdsLibraryRecord): void {
    setEditO(lib)
    setEditS(null)
    setAddKind('opds')
    fillOpds(lib)
    setError(null)
    setTab('add')
  }

  function cancelEdit(): void {
    setEditS(null)
    setEditO(null)
    setError(null)
    setTab('list')
  }

  function suwayomiAuth(): Record<string, string> {
    const auth: Record<string, string> = {}
    if (sMode === 'basic' || sMode === 'ui_login') {
      if (sUser.trim()) auth.username = sUser.trim()
      if (sPass) auth.password = sPass
    }
    if (sMode === 'bearer' && sToken.trim()) auth.apiKey = sToken.trim()
    const headers = parseHeadersJson(sHeaders)
    if (headers) auth.customHeadersJson = headers
    if (sClearHeaders) auth.customHeadersJson = ''
    if (sClearAuth) Object.assign(auth, clearingFor(editS?.configuredAuthKeys ?? []))
    return auth
  }

  function suwayomiInput(): SuwayomiServerInput {
    return {
      ...(editS ? { id: editS.id } : {}),
      name: sName.trim(),
      serverUrl: sUrl.trim(),
      authMode: sMode,
      defaultLangs: splitLangs(sLangs),
      auth: suwayomiAuth()
    }
  }

  function opdsAuth(): Record<string, string> {
    const auth: Record<string, string> = {}
    if (oUser.trim()) auth.username = oUser.trim()
    if (oPass) auth.password = oPass
    if (oApiKey.trim()) auth.xApiKey = oApiKey.trim()
    const headers = parseHeadersJson(oHeaders)
    if (headers) auth.customHeadersJson = headers
    if (oClear) Object.assign(auth, clearingFor(editO?.configuredAuthKeys ?? []))
    return auth
  }


  async function testSuwayomi(): Promise<void> {
    if (!requireFields([['sUrl', '服务器地址', !!sUrl.trim()]])) return
    await runAction(async () => {
      setSTest(null)
      const res = await window.api.testSuwayomiServer(suwayomiInput())
      setSTest(`连接成功 · ${res.version} · ${res.sourceCount} 个子源`)
    })
  }

  async function saveSuwayomi(): Promise<void> {
    if (!requireFields([['sName', '名称', !!sName.trim()], ['sUrl', '服务器地址', !!sUrl.trim()]])) return
    await runAction(async () => {
      const saved = await window.api.saveSuwayomiServer(suwayomiInput())
      await onChanged(`suwayomi:${saved.id}`)
      onClose()
    })
  }

  async function saveOpds(): Promise<void> {
    if (!requireFields([['oName', '名称', !!oName.trim()], ['oUrl', '目录地址', !!oUrl.trim()]])) return
    await runAction(async () => {
      const input: OpdsLibraryInput = {
        ...(editO ? { id: editO.id } : {}),
        name: oName.trim(),
        catalogUrl: oUrl.trim(),
        auth: opdsAuth()
      }
      const saved = await window.api.saveOpdsLibrary(input)
      await onChanged(`opds:${saved.id}`)
      onClose()
    })
  }

  async function importSubscription(): Promise<void> {
    if (!requireFields([['subUrl', '订阅链接', !!subUrl.trim()]])) return
    await runAction(async () => {
      const res = await window.api.importCustomComicSourcesFromUrl(subUrl.trim())
      if (res.imported.length === 0 && res.updated.length === 0) {
        setError(
          res.skipped.length > 0
            ? `未导入图源 · 跳过 ${res.skipped.length} 条：${res.skipped[0].reason}`
            : '订阅链接中未包含任何有效图源'
        )
        return
      }
      setSubUrl('')
      setNotice(`已导入 ${res.imported.length} · 更新 ${res.updated.length}`)
      await onChanged(res.imported[0]?.id ?? res.updated[0]?.id)
      setTab('list')
    })
  }

  async function importRule(): Promise<void> {
    if (!requireFields([['ruleDraft', '规则代码', !!ruleDraft.trim()]], '请粘贴规则代码')) return
    await runAction(async () => {
      const res = await window.api.importCustomComicSourcesFromJson(ruleDraft.trim())
      if (res.imported.length === 0 && res.updated.length === 0 && res.skipped.length > 0) {
        setError(res.skipped[0].reason)
        return
      }
      setRuleDraft('')
      setNotice(`已保存 ${res.imported.length + res.updated.length} 个图源`)
      await onChanged(res.imported[0]?.id ?? res.updated[0]?.id)
      setTab('list')
    })
  }

  async function toggleCustom(src: CustomComicSourceRecord): Promise<void> {
    await runAction(async () => {
      await window.api.toggleCustomComicSource(src.id, !src.enabled)
      await onChanged()
    })
  }

  async function deleteCustom(src: CustomComicSourceRecord): Promise<void> {
    await runAction(async () => {
      await window.api.deleteCustomComicSource(src.id)
      await onChanged()
    })
  }

  async function deleteSuwayomi(srv: SuwayomiServerRecord): Promise<void> {
    await runAction(async () => {
      await window.api.deleteSuwayomiServer(srv.id)
      await onChanged()
    })
  }

  async function deleteOpds(lib: OpdsLibraryRecord): Promise<void> {
    await runAction(async () => {
      await window.api.deleteOpdsLibrary(lib.id)
      await onChanged()
    })
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div className="modal-panel comic-modal-panel comic-source-manager-panel" role="dialog" aria-modal="true">
        <div className="modal-header">
          <div className="comic-modal-title-row">
            <Settings2 size={16} aria-hidden="true" />
            <h2 className="comic-modal-title">漫画图源</h2>
          </div>
          <div className="comic-modal-header-actions">
            <button
              type="button"
              className="comic-link-btn"
              onClick={() => void window.api.openExternal(MOONBEAM_COMICS_TUTORIAL_URL)}
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>查看教程</span>
            </button>
            <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="comic-source-manager-body" ref={bodyRef}>
          <div className="segmented-control comic-source-manager-tabs" role="tablist" aria-label="图源操作">
            <button type="button" role="tab" aria-selected={tab === 'list'} className={`segmented-btn${tab === 'list' ? ' active' : ''}`} onClick={() => setTab('list')}>
              <span>已添加</span><span className="comic-discover-count-pill">{total}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'add'}
              className={`segmented-btn${tab === 'add' ? ' active' : ''}`}
              onClick={() => setTab('add')}
            >
              {editS || editO ? '编辑' : '添加'}
            </button>
          </div>

          {busy && <div className="comic-loading-bar" role="progressbar" aria-label="处理中" />}
          {error && (
            <div className="comic-error-banner is-error" role="alert">
              <p className="comic-error-banner-msg"><AlertCircle size={13} aria-hidden="true" /><span>{error}</span></p>
            </div>
          )}
          {notice && tab === 'list' && <p className="comic-source-empty-hint">{notice}</p>}

          {tab === 'list' ? (
            <div className="comic-source-list">
              {suwayomiServers.length > 0 && (
                <>
                  <p className="comic-source-group-title">Suwayomi 服务器</p>
                  {suwayomiServers.map((srv) => (
                    <div key={srv.id} className="comic-source-row">
                      <span className="comic-source-avatar" aria-hidden="true"><Globe size={15} /></span>
                      <div className="comic-source-row-meta">
                        <div className="comic-source-row-title">
                          <strong>{srv.name}</strong>
                          <span className="comic-cap">{AUTH_MODE_CHOICES.find((c) => c.value === srv.authMode)?.badge ?? srv.authMode}</span>
                        </div>
                        <span>{srv.serverUrl}</span>
                      </div>
                      <div className="comic-source-row-actions">
                        <button type="button" className="btn-secondary btn-sm" aria-label={`编辑 ${srv.name}`} disabled={busy} onClick={() => editSuwayomi(srv)}>编辑</button>
                        <button type="button" className="btn-secondary btn-sm" aria-label={`删除 ${srv.name}`} disabled={busy} onClick={() => void deleteSuwayomi(srv)}>
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {opdsLibraries.length > 0 && (
                <>
                  <p className="comic-source-group-title">OPDS 书库</p>
                  {opdsLibraries.map((lib) => (
                    <div key={lib.id} className="comic-source-row">
                      <span className="comic-source-avatar" aria-hidden="true"><Library size={15} /></span>
                      <div className="comic-source-row-meta">
                        <div className="comic-source-row-title">
                          <strong>{lib.name}</strong>
                          {lib.configuredAuthKeys.length > 0 && <span className="comic-cap is-native">已保存凭据</span>}
                        </div>
                        <span>{lib.catalogUrl}</span>
                      </div>
                      <div className="comic-source-row-actions">
                        <button type="button" className="btn-secondary btn-sm" aria-label={`编辑 ${lib.name}`} disabled={busy} onClick={() => editOpds(lib)}>编辑</button>
                        <button type="button" className="btn-secondary btn-sm" aria-label={`删除 ${lib.name}`} disabled={busy} onClick={() => void deleteOpds(lib)}>
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {nonCustomDiscoverSources.length > 0 && (
                <>
                  <p className="comic-source-group-title">插件图源</p>
                  {nonCustomDiscoverSources.map((src) => (
                    <div key={src.id} className="comic-source-row">
                      <span className="comic-source-avatar" aria-hidden="true"><Globe size={15} /></span>
                      <div className="comic-source-row-meta">
                        <div className="comic-source-row-title">
                          <strong>{src.name}</strong>
                          <span className={`comic-cap${src.builtin ? ' is-native' : ''}`}>{src.builtin ? '内置' : '插件'}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {customSources.length > 0 && (
                <>
                  <p className="comic-source-group-title">自定义规则</p>
                  {customSources.map((src) => (
                    <div key={src.id} className="comic-source-row">
                      <span className="comic-source-avatar" aria-hidden="true">
                        {src.kind === 'js' ? <Code2 size={15} /> : <FileJson size={15} />}
                      </span>
                      <div className="comic-source-row-meta">
                        <div className="comic-source-row-title">
                          <strong>{src.name}</strong>
                          <span className="comic-cap">{src.kind.toUpperCase()}</span>
                        </div>
                        <span>{src.urlPatterns[0]}</span>
                      </div>
                      <div className="comic-source-row-actions">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={src.enabled}
                          aria-label={`${src.enabled ? '停用' : '启用'}图源 ${src.name}`}
                          disabled={busy}
                          className={`mb-switch${src.enabled ? ' is-checked' : ''}`}
                          onClick={() => void toggleCustom(src)}
                        >
                          <span className="mb-switch-thumb" />
                        </button>
                        <button type="button" className="btn-secondary btn-sm" aria-label={`删除图源 ${src.name}`} disabled={busy} onClick={() => void deleteCustom(src)}>
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}

              {total === 0 && (
                <>
                  <p className="comic-source-empty-hint">未配置漫画源</p>
                  <button type="button" className="comic-source-add-cta" onClick={() => openAddFor('suwayomi')}>
                    <Plus size={15} aria-hidden="true" />
                    <span>添加漫画源</span>
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="comic-source-section">
              {!editS && !editO && (
                <div className="segmented-control comic-source-import-mode" role="tablist" aria-label="添加类型">
                  {ADD_KIND_CHOICES.map((choice) => (
                    <button
                      key={choice.value}
                      type="button"
                      role="tab"
                      aria-selected={addKind === choice.value}
                      className={`segmented-btn${addKind === choice.value ? ' active' : ''}`}
                      onClick={() => setAddKind(choice.value)}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}

              {addKind === 'suwayomi' && (
                <div className="comic-source-section">
                  <label className="opds-field">
                    <span>名称<i className="comic-req-dot" aria-hidden="true" /></span>
                    <input className={`form-input${invalid.sName ? ' is-invalid' : ''}`} data-field="sName" aria-invalid={invalid.sName || undefined} value={sName} placeholder="我的 Suwayomi" onChange={(e) => setSName(e.target.value)} />
                  </label>
                  <label className="opds-field">
                    <span>服务器地址<i className="comic-req-dot" aria-hidden="true" /></span>
                    <input className={`form-input${invalid.sUrl ? ' is-invalid' : ''}`} data-field="sUrl" aria-invalid={invalid.sUrl || undefined} value={sUrl} placeholder="http://localhost:4567" onChange={(e) => setSUrl(e.target.value)} />
                  </label>
                  <button type="button" className="comic-adv-toggle" aria-expanded={sAdvOpen} onClick={() => setSAdvOpen((v) => !v)}>
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>高级设置</span>
                    {editS && (editS.authMode !== 'none' || editS.configuredAuthKeys.length > 0) && <i className="comic-adv-dot" aria-label="已配置" />}
                    <ChevronDown size={14} className={`comic-adv-chevron${sAdvOpen ? ' is-open' : ''}`} aria-hidden="true" />
                  </button>
                  {sAdvOpen && (
                    <div className="comic-source-section">
                      <div className="segmented-control comic-source-import-mode" role="radiogroup" aria-label="鉴权方式">
                        {AUTH_MODE_CHOICES.map((choice) => (
                          <button
                            key={choice.value}
                            type="button"
                            role="radio"
                            aria-checked={sMode === choice.value}
                            className={`segmented-btn${sMode === choice.value ? ' active' : ''}`}
                            onClick={() => setSMode(choice.value)}
                          >
                            {choice.label}
                          </button>
                        ))}
                      </div>
                      {(sMode === 'basic' || sMode === 'ui_login') && (
                        <>
                          <label className="opds-field">
                            <span>用户名{editS?.configuredAuthKeys.includes('username') && <em className="comic-cap is-native">已保存</em>}</span>
                            <input className="form-input" value={sUser} onChange={(e) => setSUser(e.target.value)} />
                          </label>
                          <label className="opds-field">
                            <span>密码{editS?.configuredAuthKeys.includes('password') && <em className="comic-cap is-native">已保存</em>}</span>
                            <input className="form-input" type="password" value={sPass} placeholder={editS?.configuredAuthKeys.includes('password') ? '留空保持不变' : ''} onChange={(e) => setSPass(e.target.value)} />
                          </label>
                        </>
                      )}
                      {sMode === 'bearer' && (
                        <label className="opds-field">
                          <span>Bearer Token{editS?.configuredAuthKeys.includes('apiKey') && <em className="comic-cap is-native">已保存</em>}</span>
                          <input className="form-input" type="password" value={sToken} placeholder={editS?.configuredAuthKeys.includes('apiKey') ? '留空保持不变' : ''} onChange={(e) => setSToken(e.target.value)} />
                        </label>
                      )}
                      <label className="opds-field">
                        <span>默认语言</span>
                        <input className="form-input" value={sLangs} placeholder="zh, en" onChange={(e) => setSLangs(e.target.value)} />
                      </label>
                      <label className="opds-field">
                        <span>自定义请求头{editS?.configuredAuthKeys.includes('customHeadersJson') && <em className="comic-cap is-native">已保存</em>}</span>
                        <textarea className="form-input comic-source-textarea" rows={3} value={sHeaders} placeholder="X-Custom-Header: value" onChange={(e) => setSHeaders(e.target.value)} />
                      </label>
                      {editS && (
                        <label className="comic-source-inline-form">
                          <input type="checkbox" checked={sClearAuth} onChange={(e) => setSClearAuth(e.target.checked)} /> 清空已保存凭据
                        </label>
                      )}
                      {editS?.configuredAuthKeys.includes('customHeadersJson') && (
                        <label className="comic-source-inline-form">
                          <input type="checkbox" checked={sClearHeaders} onChange={(e) => setSClearHeaders(e.target.checked)} /> 清空已保存自定义请求头
                        </label>
                      )}
                    </div>
                  )}
                  {sTest && <p className="comic-test-ok"><CheckCircle2 size={14} aria-hidden="true" /><span>{sTest}</span></p>}
                  <div className="opds-form-actions">
                    <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void testSuwayomi()}>
                      测试连接
                    </button>
                    <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void saveSuwayomi()}>
                      {busy ? <Loader2 size={13} className="comic-spin" aria-hidden="true" /> : null} 保存
                    </button>
                  </div>
                </div>
              )}

              {addKind === 'opds' && (
                <div className="comic-source-section">
                  <label className="opds-field">
                    <span>名称<i className="comic-req-dot" aria-hidden="true" /></span>
                    <input className={`form-input${invalid.oName ? ' is-invalid' : ''}`} data-field="oName" aria-invalid={invalid.oName || undefined} value={oName} placeholder="我的 OPDS 书库" onChange={(e) => setOName(e.target.value)} />
                  </label>
                  <label className="opds-field">
                    <span>OPDS 目录地址<i className="comic-req-dot" aria-hidden="true" /></span>
                    <input className={`form-input${invalid.oUrl ? ' is-invalid' : ''}`} data-field="oUrl" aria-invalid={invalid.oUrl || undefined} value={oUrl} placeholder="https://example.com/opds/v1.2/catalog" onChange={(e) => setOUrl(e.target.value)} />
                  </label>
                  <button type="button" className="comic-adv-toggle" aria-expanded={oAdvOpen} onClick={() => setOAdvOpen((v) => !v)}>
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>高级设置</span>
                    {editO && editO.configuredAuthKeys.length > 0 && <i className="comic-adv-dot" aria-label="已配置" />}
                    <ChevronDown size={14} className={`comic-adv-chevron${oAdvOpen ? ' is-open' : ''}`} aria-hidden="true" />
                  </button>
                  {oAdvOpen && (
                    <div className="comic-source-section">
                      <label className="opds-field">
                        <span>用户名{editO?.configuredAuthKeys.includes('username') && <em className="comic-cap is-native">已保存</em>}</span>
                        <input className="form-input" value={oUser} onChange={(e) => setOUser(e.target.value)} />
                      </label>
                      <label className="opds-field">
                        <span>密码{editO?.configuredAuthKeys.includes('password') && <em className="comic-cap is-native">已保存</em>}</span>
                        <input className="form-input" type="password" value={oPass} placeholder={editO?.configuredAuthKeys.includes('password') ? '留空保持不变' : ''} onChange={(e) => setOPass(e.target.value)} />
                      </label>
                      <label className="opds-field">
                        <span>X-API-Key{editO?.configuredAuthKeys.includes('xApiKey') && <em className="comic-cap is-native">已保存</em>}</span>
                        <input className="form-input" type="password" value={oApiKey} placeholder={editO?.configuredAuthKeys.includes('xApiKey') ? '留空保持不变' : ''} onChange={(e) => setOApiKey(e.target.value)} />
                      </label>
                      <label className="opds-field">
                        <span>自定义请求头{editO?.configuredAuthKeys.includes('customHeadersJson') && <em className="comic-cap is-native">已保存</em>}</span>
                        <textarea className="form-input comic-source-textarea" rows={3} value={oHeaders} placeholder="X-Custom-Header: value" onChange={(e) => setOHeaders(e.target.value)} />
                      </label>
                      {editO && editO.configuredAuthKeys.length > 0 && (
                        <label className="comic-source-inline-form">
                          <input type="checkbox" checked={oClear} onChange={(e) => setOClear(e.target.checked)} /> 清空已保存凭据
                        </label>
                      )}
                    </div>
                  )}
                  <div className="opds-form-actions">
                    <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void saveOpds()}>
                      {busy ? <Loader2 size={13} className="comic-spin" aria-hidden="true" /> : null} 保存
                    </button>
                  </div>
                </div>
              )}

              {addKind === 'custom' && (
                <div className="comic-source-section">
                  <div className="segmented-control comic-source-import-mode" role="tablist" aria-label="导入方式">
                    <button type="button" role="tab" aria-selected={importMode === 'url'} className={`segmented-btn${importMode === 'url' ? ' active' : ''}`} onClick={() => setImportMode('url')}>
                      <Link2 size={13} aria-hidden="true" /> 订阅链接
                    </button>
                    <button type="button" role="tab" aria-selected={importMode === 'code'} className={`segmented-btn${importMode === 'code' ? ' active' : ''}`} onClick={() => setImportMode('code')}>
                      <Code2 size={13} aria-hidden="true" /> 规则代码
                    </button>
                  </div>
                  {importMode === 'url' ? (
                    <div className="comic-source-inline-form">
                      <input className={`form-input${invalid.subUrl ? ' is-invalid' : ''}`} data-field="subUrl" aria-invalid={invalid.subUrl || undefined} type="url" placeholder="https://example.com/sources.json" value={subUrl} onChange={(e) => setSubUrl(e.target.value)} />
                      <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void importSubscription()}>
                        <Download size={13} aria-hidden="true" /> 导入
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="comic-source-section-head">
                        <div className="comic-caps">
                          <span className="comic-cap"><FileJson size={12} aria-hidden="true" /><span>JSON</span></span>
                          <span className="comic-cap"><Code2 size={12} aria-hidden="true" /><span>JS</span></span>
                        </div>
                        <button type="button" className="comic-link-btn" onClick={() => setRuleDraft(SAMPLE_JSON_COMIC_SOURCE_TEMPLATE)}>
                          <Sparkles size={12} aria-hidden="true" /> 示例模板
                        </button>
                      </div>
                      <textarea rows={7} data-field="ruleDraft" aria-invalid={invalid.ruleDraft || undefined} className={`form-input comic-source-textarea${invalid.ruleDraft ? ' is-invalid' : ''}`} placeholder="粘贴 JSON 或 JS 图源规则" value={ruleDraft} onChange={(e) => setRuleDraft(e.target.value)} />
                      <div className="opds-form-actions">
                        <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void importRule()}>
                          <Plus size={13} aria-hidden="true" /> 保存
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {(editS || editO) && (
                <div className="opds-form-actions">
                  <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={cancelEdit}>取消编辑</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
