import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileJson,
  Globe,
  HardDrive,
  KeyRound,
  Link2,
  Lock,
  Puzzle,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  Zap
} from 'lucide-react'
import { MOONBEAM_COMICS_TUTORIAL_URL } from '../../../shared/docsLinks'
import type {
  ComicCacheProgressEvent,
  ComicCacheStats,
  ComicChapter,
  ComicImportUrlResult,
  ComicManifest,
  ComicSourceSummary
} from '../../../shared/types'
import { SelectMenu } from './SelectMenu'

export function stripComicIpcErrorPrefix(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/^Error invoking remote method '[^']+': (?:[A-Za-z0-9_]*Error: )?/, '')
    .trim()
}

export type ComicErrorKind = 'challenge' | 'auth' | 'generic'

export function classifyComicError(error: unknown): { kind: ComicErrorKind; message: string } {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : ''
  const message = stripComicIpcErrorPrefix(error) || '操作失败，请稍后重试'

  if (
    code === 'ERR_CHALLENGE_REQUIRED' ||
    /ERR_CHALLENGE_REQUIRED|Cloudflare|人机验证|安全验证|验证码挑战|hCaptcha|reCAPTCHA/i.test(message)
  ) {
    return { kind: 'challenge', message }
  }
  if (
    code === 'ERR_AUTH_REQUIRED' ||
    /ERR_AUTH_REQUIRED|认证失败|HTTP 401|HTTP 403|未授权|需要登录/i.test(message)
  ) {
    return { kind: 'auth', message }
  }
  return { kind: 'generic', message }
}

function isValidHttpUrl(value: string): boolean {
  if (!/^https?:\/\/[^/\\?#\s]/i.test(value)) return false
  try {
    const parsed = new URL(value)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

export function matchComicSourceByUrl(
  rawUrl: string,
  sources: readonly ComicSourceSummary[]
): ComicSourceSummary | null {
  const trimmed = rawUrl.trim()
  if (!isValidHttpUrl(trimmed)) return null

  const ordered = [
    ...sources.filter((s) => !s.builtin),
    ...sources.filter((s) => s.builtin)
  ]
  for (const source of ordered) {
    for (const pattern of source.urlPatterns) {
      try {
        if (new RegExp(pattern, 'i').test(trimmed)) {
          return source
        }
      } catch {
        // skip malformed regex patterns
      }
    }
  }
  return null
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatSyncTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '尚未同步'
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return '刚刚'
  }
}

function getChapterCachedCount(chapter: ComicChapter, manifest: ComicManifest): number {
  if (typeof chapter.cachedCount === 'number' && Number.isFinite(chapter.cachedCount)) {
    return chapter.cachedCount
  }
  let count = 0
  for (const page of manifest.pages) {
    if (page.chapterId !== chapter.id) continue
    if (page.locator.kind !== 'remote' || page.locator.cachedFile) {
      count += 1
    }
  }
  return count
}

export interface ComicUrlImportModalProps {
  open: boolean
  onClose: () => void
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onNotice?: (message: string) => void
}

export const ComicUrlImportModal: React.FC<ComicUrlImportModalProps> = ({
  open,
  onClose,
  onImported,
  onNotice
}) => {
  const urlInputRef = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [sources, setSources] = useState<ComicSourceSummary[]>([])
  const [sourcesLoading, setSourcesLoading] = useState(false)
  const [selectedSourceId, setSelectedSourceId] = useState<string>('auto')
  const [authOpen, setAuthOpen] = useState(false)
  const [configuredKeys, setConfiguredKeys] = useState<string[]>([])
  const [authDrafts, setAuthDrafts] = useState<Record<string, string>>({})
  const [savingAuth, setSavingAuth] = useState(false)
  const [authNotice, setAuthNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [errorInfo, setErrorInfo] = useState<{ kind: ComicErrorKind; message: string } | null>(null)

  const matchedSource = useMemo(() => matchComicSourceByUrl(url, sources), [url, sources])
  const effectiveSource = useMemo<ComicSourceSummary | null>(() => {
    if (selectedSourceId !== 'auto') {
      return sources.find((s) => s.id === selectedSourceId) ?? null
    }
    return matchedSource
  }, [matchedSource, selectedSourceId, sources])
  const urlPlaceholder =
    selectedSourceId === 'builtin:opds-pse'
      ? 'https://your-server/opds/v1.2/series/42'
      : selectedSourceId === 'builtin:comic-feed'
        ? 'https://example.com/comic/feed.json'
        : selectedSourceId === 'auto'
          ? '粘贴漫画网址'
          : 'https://example.com/manga/...'

  const effectiveSourceId = effectiveSource?.id ?? null

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setErrorInfo(null)
    setAuthNotice(null)
    setAuthDrafts({})
    setImporting(false)
    setSourcesLoading(true)

    void window.api
      .listComicSources()
      .then((list) => {
        if (!cancelled) setSources(list)
      })
      .catch(() => {
        if (!cancelled) setSources([])
      })
      .finally(() => {
        if (!cancelled) setSourcesLoading(false)
      })

    requestAnimationFrame(() => urlInputRef.current?.focus())
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    if (!open || !effectiveSourceId) {
      setConfiguredKeys([])
      setAuthDrafts({})
      setAuthNotice(null)
      return
    }
    let cancelled = false
    setAuthDrafts({})
    setAuthNotice(null)

    void window.api
      .getComicSourceAuthMeta(effectiveSourceId)
      .then((meta) => {
        if (!cancelled) setConfiguredKeys(meta.configuredKeys)
      })
      .catch(() => {
        if (!cancelled) setConfiguredKeys([])
      })
    return () => {
      cancelled = true
    }
  }, [open, effectiveSourceId])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape' && !importing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [importing, onClose, open])

  const handleSaveAuth = useCallback(async (): Promise<boolean> => {
    if (!effectiveSource || savingAuth) return false
    const payload: Record<string, string> = {}
    for (const field of effectiveSource.authFields) {
      const val = authDrafts[field.key]
      if (typeof val === 'string' && val.trim().length > 0) {
        payload[field.key] = val.trim()
      }
    }
    if (Object.keys(payload).length === 0) {
      setAuthNotice('请输入需要保存的凭据字段')
      return false
    }
    setSavingAuth(true)
    setAuthNotice(null)
    try {
      const meta = await window.api.saveComicSourceAuth(effectiveSource.id, payload)
      setConfiguredKeys(meta.configuredKeys)
      setAuthDrafts({})
      setAuthNotice('凭据已加密保存')
      return true
    } catch (err) {
      setAuthNotice(`保存凭据失败：${stripComicIpcErrorPrefix(err)}`)
      return false
    } finally {
      setSavingAuth(false)
    }
  }, [authDrafts, effectiveSource, savingAuth])

  const handleClearAuthField = useCallback(
    async (fieldKey: string): Promise<void> => {
      if (!effectiveSource || savingAuth) return
      setSavingAuth(true)
      setAuthNotice(null)
      try {
        const meta = await window.api.saveComicSourceAuth(effectiveSource.id, { [fieldKey]: '' })
        setConfiguredKeys(meta.configuredKeys)
        setAuthDrafts((prev) => {
          const next = { ...prev }
          delete next[fieldKey]
          return next
        })
        setAuthNotice('已清除该凭据字段')
      } catch (err) {
        setAuthNotice(`清除失败：${stripComicIpcErrorPrefix(err)}`)
      } finally {
        setSavingAuth(false)
      }
    },
    [effectiveSource, savingAuth]
  )

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (importing || savingAuth) return

    const trimmed = url.trim()
    if (!isValidHttpUrl(trimmed)) {
      setErrorInfo({ kind: 'generic', message: '请输入有效的 http:// 或 https:// 漫画网址' })
      urlInputRef.current?.focus()
      return
    }

    setErrorInfo(null)
    setImporting(true)

    try {
      // Auto-save any freshly entered credential fields before importing
      if (effectiveSource && effectiveSource.authFields.length > 0) {
        const pendingAuth: Record<string, string> = {}
        for (const field of effectiveSource.authFields) {
          const val = authDrafts[field.key]
          if (typeof val === 'string' && val.trim().length > 0) {
            pendingAuth[field.key] = val.trim()
          }
        }
        if (Object.keys(pendingAuth).length > 0) {
          const meta = await window.api.saveComicSourceAuth(effectiveSource.id, pendingAuth)
          setConfiguredKeys(meta.configuredKeys)
          setAuthDrafts({})
        }
      }

      const explicitSourceId = selectedSourceId === 'auto' ? undefined : selectedSourceId
      const result = await window.api.importComicUrl(trimmed, explicitSourceId)
      setUrl('')
      setAuthDrafts({})
      setErrorInfo(null)
      await onImported(result)
      onClose()
    } catch (err) {
      const classified = classifyComicError(err)
      setErrorInfo(classified)
      if (classified.kind === 'auth' && effectiveSource && effectiveSource.authFields.length > 0) {
        setAuthOpen(true)
      }
    } finally {
      setImporting(false)
    }
  }

  if (!open) return null

  const trimmedUrl = url.trim()
  const hasAuthFields = Boolean(effectiveSource && effectiveSource.authFields.length > 0)
  const hasDraftAuth = Boolean(
    effectiveSource?.authFields.some((f) => (authDrafts[f.key] ?? '').trim().length > 0)
  )

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !importing) onClose()
      }}
    >
      <div
        className="modal-panel comic-modal-panel comic-url-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="comic-url-import-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="comic-modal-title-row">
            <Globe size={17} aria-hidden="true" />
            <h2 id="comic-url-import-title" className="comic-modal-title">
              导入在线漫画网址
            </h2>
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
            <button
              type="button"
              className="icon-btn"
              disabled={importing}
              onClick={onClose}
              aria-label="关闭"
              title="关闭"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <form className="comic-modal-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
          <div className="modal-body comic-modal-body comic-url-modal-body">
            <div className="comic-field">
              <label htmlFor="comic-import-url-input">漫画地址</label>
              <div className="comic-url-input-wrap">
                <Link2 size={14} className="comic-url-input-icon" aria-hidden="true" />
                <input
                  id="comic-import-url-input"
                  ref={urlInputRef}
                  className="form-input"
                  type="url"
                  value={url}
                  disabled={importing || savingAuth}
                  placeholder={urlPlaceholder}
                  onChange={(e) => {
                    setUrl(e.target.value)
                    if (errorInfo) setErrorInfo(null)
                  }}
                />
              </div>
            </div>

            <div className="comic-field">
              <span className="comic-field-label">漫画图源</span>
              <SelectMenu
                variant="form"
                className="comic-source-select"
                label="漫画图源"
                title="选择漫画图源或使用自动识别"
                value={selectedSourceId}
                disabled={importing || sourcesLoading}
                options={[
                  { value: 'auto', label: '自动识别' },
                  ...sources.map((source) => ({
                    value: source.id,
                    label: source.name,
                    group: source.builtin ? '内置图源' : '插件图源'
                  }))
                ]}
                onChange={(nextValue) => {
                  setSelectedSourceId(nextValue)
                  if (errorInfo) setErrorInfo(null)
                }}
              />

              <span className="comic-caps" role="status">
                {selectedSourceId !== 'auto' && effectiveSource ? (
                  <span className="comic-cap is-native"><Check size={12} aria-hidden="true" /><span>已指定：{effectiveSource.name}</span></span>
                ) : matchedSource ? (
                  <span className="comic-cap is-native"><Sparkles size={12} aria-hidden="true" /><span>已匹配：{matchedSource.name}</span></span>
                ) : (
                  <>
                    <span className="comic-cap is-native" title="支持 OPDS 1.2 + Page Streaming"><Server size={12} aria-hidden="true" /><span>OPDS 1.2</span></span>
                    <span className="comic-cap is-native" title="内置支持 MoonBeam Comic Feed 轻量 JSON 清单"><FileJson size={12} aria-hidden="true" /><span>Comic Feed</span></span>
                    <span className="comic-cap" title="可通过 comics:source 插件扩展其他漫画图源"><Puzzle size={12} aria-hidden="true" /><span>插件扩展</span></span>
                  </>
                )}
              </span>
            </div>

            {hasAuthFields && effectiveSource && (
              <div className="comic-auth-section">
                <button
                  type="button"
                  className="comic-auth-toggle"
                  aria-expanded={authOpen}
                  onClick={() => setAuthOpen((prev) => !prev)}
                >
                  {authOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <KeyRound size={14} aria-hidden="true" />
                  <span>{effectiveSource.name} · 凭据设置</span>
                  {configuredKeys.length > 0 && (
                    <span className="comic-auth-badge">
                      <Check size={11} aria-hidden="true" />
                      已配置 {configuredKeys.length} 项
                    </span>
                  )}
                </button>

                {authOpen && (
                  <div className="comic-auth-panel">
                    <div className="comic-caps">
                      <span className="comic-cap is-native" title="桌面端由 safeStorage、Android 端由 Keystore 本地加密保存，明文不回显"><Lock size={12} aria-hidden="true" /><span>本地加密</span></span>
                      <span className="comic-cap" title="仅在与漫画来源同源时发送，跨源重定向自动剥离"><ShieldCheck size={12} aria-hidden="true" /><span>同源隔离</span></span>
                    </div>
                    {effectiveSource.authFields.map((field) => {
                      const isConfigured = configuredKeys.includes(field.key)
                      const draftValue = authDrafts[field.key] ?? ''
                      const placeholder = isConfigured
                        ? '已配置，留空保持不变'
                        : field.placeholder || ''
                      const fieldInputId = `comic-auth-${effectiveSource.id}-${field.key}`

                      return (
                        <div className="comic-auth-field" key={field.key}>
                          <div className="comic-auth-field-head">
                            <label htmlFor={fieldInputId}>
                              {field.label}
                              {field.required && <span className="comic-required-mark">*</span>}
                            </label>
                            <div className="comic-auth-field-meta">
                              {isConfigured && (
                                <>
                                  <span className="comic-auth-badge">已配置</span>
                                  <button
                                    type="button"
                                    className="comic-link-btn is-danger"
                                    disabled={savingAuth || importing}
                                    onClick={() => void handleClearAuthField(field.key)}
                                  >
                                    清除
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {field.type === 'textarea' ? (
                            <textarea
                              id={fieldInputId}
                              className="form-input comic-auth-textarea"
                              rows={2}
                              value={draftValue}
                              placeholder={placeholder}
                              disabled={savingAuth || importing}
                              autoComplete="off"
                              onChange={(e) => {
                                setAuthDrafts((prev) => ({ ...prev, [field.key]: e.target.value }))
                                setAuthNotice(null)
                              }}
                            />
                          ) : (
                            <input
                              id={fieldInputId}
                              className="form-input"
                              type={field.type === 'password' || field.secret ? 'password' : 'text'}
                              value={draftValue}
                              placeholder={placeholder}
                              disabled={savingAuth || importing}
                              autoComplete="off"
                              onChange={(e) => {
                                setAuthDrafts((prev) => ({ ...prev, [field.key]: e.target.value }))
                                setAuthNotice(null)
                              }}
                            />
                          )}
                        </div>
                      )
                    })}

                    <div className="comic-auth-actions">
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={savingAuth || importing || !hasDraftAuth}
                        onClick={() => void handleSaveAuth()}
                      >
                        {savingAuth ? '保存中…' : '保存凭据'}
                      </button>
                      {authNotice && <span className="comic-auth-feedback">{authNotice}</span>}
                    </div>
                  </div>
                )}
              </div>
            )}

            {errorInfo && (
              <div
                className={`comic-error-banner is-${errorInfo.kind}`}
                role="alert"
                aria-live="polite"
              >
                <div className="comic-error-banner-head">
                  {errorInfo.kind === 'challenge' ? (
                    <ShieldAlert size={16} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={16} aria-hidden="true" />
                  )}
                  <strong>
                    {errorInfo.kind === 'challenge'
                      ? '需要通过站点人机验证'
                      : errorInfo.kind === 'auth'
                        ? '需要图源认证凭据'
                        : '导入失败'}
                  </strong>
                </div>
                <p className="comic-error-banner-msg">{errorInfo.message}</p>
                {errorInfo.kind === 'challenge' && (
                  <div className="comic-error-banner-actions">
                    <span className="comic-error-hint">
                      请先在浏览器打开该站点完成安全验证；如该图源支持 Cookie 凭据，可在上方凭据设置中填入后重试。
                    </span>
                    {isValidHttpUrl(trimmedUrl) && (
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => {
                          void window.api.openExternal(trimmedUrl).catch(() => {
                            onNotice?.('无法打开外部浏览器')
                          })
                        }}
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        在浏览器打开
                      </button>
                    )}
                  </div>
                )}
                {errorInfo.kind === 'auth' && !hasAuthFields && (
                  <p className="comic-error-hint">
                    请在上方「漫画图源」下拉框选择对应图源后展开「图源凭据设置」配置账号、Token 或 Cookie。
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <span className="comic-modal-footer-note">
              {importing ? (
                <span className="comic-cap is-native"><RefreshCw size={12} className="comic-spin" aria-hidden="true" /><span>解析目录中…</span></span>
              ) : (
                <span className="comic-caps">
                  <span className="comic-cap" title="翻到对应章节与页面时按需拉取图片"><Zap size={12} aria-hidden="true" /><span>按需加载</span></span>
                  <span className="comic-cap" title="浏览自动落盘，支持按话或全本离线下载"><HardDrive size={12} aria-hidden="true" /><span>离线缓存</span></span>
                </span>
              )}
            </span>
            <div className="modal-footer-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={importing}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={importing || savingAuth || !trimmedUrl}
              >
                {importing ? (
                  <>
                    <RefreshCw size={14} className="comic-spin" aria-hidden="true" />
                    导入中…
                  </>
                ) : (
                  '导入漫画'
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

export interface ComicCacheSyncModalProps {
  open: boolean
  docId: string
  docTitle: string
  initialManifest?: ComicManifest | null
  onClose: () => void
  onManifestUpdated?: (docId: string, manifest: ComicManifest) => void
  onNotice?: (message: string) => void
}

export const ComicCacheSyncModal: React.FC<ComicCacheSyncModalProps> = ({
  open,
  docId,
  docTitle,
  initialManifest,
  onClose,
  onManifestUpdated,
  onNotice
}) => {
  const initialManifestRef = useRef<ComicManifest | null>(initialManifest ?? null)
  initialManifestRef.current = initialManifest ?? null
  const isMountedRef = useRef(true)
  const activeDocIdRef = useRef(docId)
  activeDocIdRef.current = docId
  const refreshEpochRef = useRef(0)
  const [manifest, setManifest] = useState<ComicManifest | null>(initialManifest ?? null)
  const [stats, setStats] = useState<ComicCacheStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [selectedChapterIds, setSelectedChapterIds] = useState<Set<string>>(() => new Set())
  const [progress, setProgress] = useState<ComicCacheProgressEvent | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      refreshEpochRef.current += 1
    }
  }, [])

  const refreshState = useCallback(async () => {
    const targetDocId = docId
    const epoch = ++refreshEpochRef.current
    const [freshManifest, freshStats] = await Promise.all([
      window.api.readComicManifest(targetDocId),
      window.api.getComicCacheStats(targetDocId)
    ])
    if (
      !isMountedRef.current ||
      activeDocIdRef.current !== targetDocId ||
      refreshEpochRef.current !== epoch
    ) {
      return null
    }
    setManifest(freshManifest)
    setStats(freshStats)
    return { freshManifest, freshStats }
  }, [docId])

  useEffect(() => {
    if (!open) {
      refreshEpochRef.current += 1
      return
    }
    let cancelled = false
    setManifest(initialManifestRef.current)
    setStats(null)
    setSyncing(false)
    setDownloading(false)
    setCancelling(false)
    setClearing(false)
    setStatusMessage(null)
    setErrorMessage(null)
    setConfirmClear(false)
    setProgress(null)
    setSelectedChapterIds(new Set())
    setLoading(true)

    void refreshState()
      .catch((err) => {
        if (!cancelled && isMountedRef.current && activeDocIdRef.current === docId) {
          setErrorMessage(stripComicIpcErrorPrefix(err))
        }
      })
      .finally(() => {
        if (!cancelled && isMountedRef.current && activeDocIdRef.current === docId) {
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
      refreshEpochRef.current += 1
    }
  }, [docId, open, refreshState])

  useEffect(() => {
    if (!open) return
    const unsub = window.api.onComicCacheProgress((ev) => {
      if (ev.docId !== docId) return
      setProgress(ev)
      if (ev.phase === 'expanding' || ev.phase === 'downloading') {
        setDownloading(true)
      } else {
        setDownloading(false)
        setCancelling(false)
        void refreshState()
          .then((res) => {
            if (res && isMountedRef.current && activeDocIdRef.current === docId) {
              onManifestUpdated?.(docId, res.freshManifest)
            }
          })
          .catch(() => undefined)
      }
    })
    return () => {
      unsub()
    }
  }, [docId, onManifestUpdated, open, refreshState])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, open])

  const handleSyncCatalog = async (): Promise<void> => {
    if (syncing || downloading || clearing) return
    const targetDocId = docId
    refreshEpochRef.current += 1
    setSyncing(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const res = await window.api.syncComicSource(targetDocId)
      const freshStats = await window.api.getComicCacheStats(targetDocId)
      onManifestUpdated?.(targetDocId, res.manifest)
      const msg =
        res.addedChapters > 0
          ? `同步完成 · 新增 ${res.addedChapters} 话 · 共 ${res.totalChapters} 话`
          : `目录已是最新 · 共 ${res.totalChapters} 话`
      onNotice?.(msg)
      if (!isMountedRef.current || activeDocIdRef.current !== targetDocId) return
      refreshEpochRef.current += 1
      setManifest(res.manifest)
      setStats(freshStats)
      setStatusMessage(msg)
    } catch (err) {
      if (!isMountedRef.current || activeDocIdRef.current !== targetDocId) return
      setErrorMessage(`同步目录失败：${stripComicIpcErrorPrefix(err)}`)
    } finally {
      if (isMountedRef.current && activeDocIdRef.current === targetDocId) setSyncing(false)
    }
  }

  const handleDownload = async (chapterIds?: string[]): Promise<void> => {
    if (downloading || syncing || clearing) return
    const targetDocId = docId
    refreshEpochRef.current += 1
    setDownloading(true)
    setCancelling(false)
    setErrorMessage(null)
    setStatusMessage(null)
    setProgress({
      docId: targetDocId,
      phase: 'expanding',
      completedPages: 0,
      totalPages: 0,
      failedPages: 0
    })
    try {
      const res = await window.api.downloadComicChapters(targetDocId, chapterIds)
      const freshStats = await window.api.getComicCacheStats(targetDocId)
      onManifestUpdated?.(targetDocId, res.manifest)
      const msg = res.cancelled
        ? `已取消缓存 · 本次已缓存 ${res.cached} 页`
        : res.failed > 0
          ? `缓存完成：成功 ${res.cached} 页，失败 ${res.failed} 页`
          : `离线缓存完成 · 本次写入 ${res.cached} 页`
      onNotice?.(msg)
      if (!isMountedRef.current || activeDocIdRef.current !== targetDocId) return
      refreshEpochRef.current += 1
      setManifest(res.manifest)
      setStats(freshStats)
      setStatusMessage(msg)
    } catch (err) {
      if (!isMountedRef.current || activeDocIdRef.current !== targetDocId) return
      setErrorMessage(`离线缓存失败：${stripComicIpcErrorPrefix(err)}`)
    } finally {
      if (isMountedRef.current && activeDocIdRef.current === targetDocId) {
        setDownloading(false)
        setCancelling(false)
      }
    }
  }

  const handleCancelDownload = async (): Promise<void> => {
    if (!downloading || cancelling) return
    setCancelling(true)
    try {
      await window.api.cancelComicDownload(docId)
    } catch {
      // ignore cancel errors
    }
  }

  const handleClearCache = async (): Promise<void> => {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    if (clearing || downloading || syncing) return
    const targetDocId = docId
    refreshEpochRef.current += 1
    setClearing(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const clearedStats = await window.api.clearComicCache(targetDocId)
      const freshManifest = await window.api.readComicManifest(targetDocId)
      onManifestUpdated?.(targetDocId, freshManifest)
      const msg = '已清理离线缓存'
      onNotice?.(msg)
      if (!isMountedRef.current || activeDocIdRef.current !== targetDocId) return
      refreshEpochRef.current += 1
      setStats(clearedStats)
      setManifest(freshManifest)
      setConfirmClear(false)
      setProgress(null)
      setStatusMessage(msg)
    } catch (err) {
      if (!isMountedRef.current || activeDocIdRef.current !== targetDocId) return
      setErrorMessage(`清理缓存失败：${stripComicIpcErrorPrefix(err)}`)
    } finally {
      if (isMountedRef.current && activeDocIdRef.current === targetDocId) setClearing(false)
    }
  }

  if (!open) return null

  const chapters = manifest?.chapters ?? []
  const allSelected = chapters.length > 0 && selectedChapterIds.size === chapters.length
  const sourceUrl = manifest?.sourceMeta?.sourceUrl ?? ''
  const lastSyncedAt = manifest?.sourceMeta?.lastSyncedAt
  const busy = syncing || downloading || clearing

  const toggleChapter = (chapterId: string): void => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev)
      if (next.has(chapterId)) next.delete(chapterId)
      else next.add(chapterId)
      return next
    })
  }

  const toggleSelectAll = (): void => {
    if (allSelected) {
      setSelectedChapterIds(new Set())
    } else {
      setSelectedChapterIds(new Set(chapters.map((ch) => ch.id)))
    }
  }

  const progressPhaseLabel =
    progress?.phase === 'expanding'
      ? '正在展开章节列表…'
      : progress?.phase === 'downloading'
        ? '正在下载离线图片…'
        : progress?.phase === 'cancelled'
          ? '已取消缓存'
          : progress?.phase === 'error'
            ? progress.error || '缓存中断'
            : '缓存完成'

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal-panel comic-modal-panel comic-cache-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="comic-cache-sync-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="comic-modal-title-row">
            <Download size={17} aria-hidden="true" />
            <h2 id="comic-cache-sync-title" className="comic-modal-title">
              在线漫画同步与离线缓存
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭"
            title="关闭"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body comic-modal-body">
          <div className="comic-source-meta-card">
            <div className="comic-source-meta-head">
              <strong className="comic-source-doc-title" title={docTitle}>
                {docTitle}
              </strong>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void handleSyncCatalog()}
              >
                <RefreshCw size={13} className={syncing ? 'comic-spin' : undefined} aria-hidden="true" />
                {syncing ? '同步中…' : '同步目录'}
              </button>
            </div>

            {sourceUrl && (
              <div className="comic-source-meta-row">
                <span className="comic-meta-label">图源网址</span>
                <span className="comic-source-url" title={sourceUrl}>
                  {sourceUrl}
                </span>
                <button
                  type="button"
                  className="comic-link-btn"
                  title="在浏览器打开原链接"
                  onClick={() => void window.api.openExternal(sourceUrl).catch(() => undefined)}
                >
                  <ExternalLink size={12} aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="comic-source-meta-stats">
              <span>上次同步：{formatSyncTime(lastSyncedAt)}</span>
              {(manifest?.sourceMeta?.newChapterCount ?? 0) > 0 && (
                <span className="comic-source-new-pill">{`新增 +${manifest?.sourceMeta?.newChapterCount} 话`}</span>
              )}
              <span>
                已缓存：{stats ? `${stats.cachedPages} / ${stats.totalPages} 页` : '—'}
                {stats && stats.cachedBytes > 0 ? ` · ${formatByteSize(stats.cachedBytes)}` : ''}
              </span>
            </div>
          </div>

          {statusMessage && (
            <div className="comic-status-banner is-success" role="status">
              <Check size={14} aria-hidden="true" />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div className="comic-error-banner is-generic" role="alert">
              <div className="comic-error-banner-head">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
            </div>
          )}

          {downloading && progress && (
            <div className="comic-cache-progress-card" role="status" aria-live="polite">
              <div className="comic-cache-progress-head">
                <span>{progressPhaseLabel}</span>
                <span className="comic-cache-progress-count">
                  {progress.totalPages > 0
                    ? `${progress.completedPages} / ${progress.totalPages} 页`
                    : '准备中…'}
                  {progress.failedPages > 0 ? ` · 失败 ${progress.failedPages}` : ''}
                </span>
              </div>
              <progress
                className="comic-cache-progress-bar"
                aria-label="离线缓存进度"
                value={progress.totalPages > 0 ? progress.completedPages : undefined}
                max={progress.totalPages > 0 ? progress.totalPages : undefined}
              />
              <div className="comic-cache-progress-actions">
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={cancelling}
                  onClick={() => void handleCancelDownload()}
                >
                  <X size={13} aria-hidden="true" />
                  {cancelling ? '取消中…' : '取消'}
                </button>
              </div>
            </div>
          )}

          <div className="comic-chapter-section">
            <div className="comic-chapter-toolbar">
              <label className="comic-select-all-label">
                <input
                  type="checkbox"
                  checked={allSelected}
                  disabled={chapters.length === 0 || busy}
                  onChange={toggleSelectAll}
                />
                <span>
                  共 {chapters.length} 话
                  {selectedChapterIds.size > 0 ? ` · ${selectedChapterIds.size} 话` : ''}
                </span>
              </label>

              <div className="comic-chapter-bulk-actions">
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={busy || selectedChapterIds.size === 0}
                  onClick={() => void handleDownload(Array.from(selectedChapterIds))}
                >
                  <Download size={13} aria-hidden="true" />
                  缓存选中章节
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={busy || chapters.length === 0}
                  onClick={() => void handleDownload()}
                >
                  <Download size={13} aria-hidden="true" />
                  缓存全本
                </button>
              </div>
            </div>

            {loading && !manifest ? (
              <div className="comic-chapter-empty">正在读取章节目录…</div>
            ) : chapters.length === 0 ? (
              <div className="comic-chapter-empty">暂无章节记录</div>
            ) : (
              <ul className="comic-chapter-list" aria-label="章节缓存状态列表">
                {chapters.map((chapter) => {
                  const isUnloaded = chapter.pagesLoaded === false
                  const cachedCount = !isUnloaded && manifest ? getChapterCachedCount(chapter, manifest) : 0
                  const fullyCached = !isUnloaded && chapter.pageCount > 0 && cachedCount >= chapter.pageCount
                  const checked = selectedChapterIds.has(chapter.id)

                  return (
                    <li
                      key={chapter.id}
                      className={`comic-chapter-row${checked ? ' is-selected' : ''}`}
                    >
                      <label className="comic-chapter-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={() => toggleChapter(chapter.id)}
                        />
                        <span className="comic-chapter-title" title={chapter.title}>
                          {chapter.title}
                        </span>
                      </label>
                      <span
                        className={`comic-chapter-badge${
                          isUnloaded ? ' is-unloaded' : fullyCached ? ' is-cached' : ''
                        }`}
                      >
                        {isUnloaded ? '未展开' : `已缓存 ${cachedCount}/${chapter.pageCount} 页`}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="modal-footer comic-cache-modal-footer">
          <div className="comic-clear-cache-wrap">
            {confirmClear ? (
              <>
                <span className="comic-clear-confirm-text">确认清理本地图片缓存？</span>
                <button
                  type="button"
                  className="btn-secondary btn-sm is-danger"
                  disabled={busy}
                  onClick={() => void handleClearCache()}
                >
                  {clearing ? '清理中…' : '确认清理'}
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={clearing}
                  onClick={() => setConfirmClear(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn-secondary btn-sm is-danger"
                disabled={busy}
                onClick={() => void handleClearCache()}
              >
                <Trash2 size={13} aria-hidden="true" />
                清理离线缓存
              </button>
            )}
          </div>
          <div className="modal-footer-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
