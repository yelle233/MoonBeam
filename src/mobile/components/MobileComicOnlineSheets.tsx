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
import { MOONBEAM_COMICS_TUTORIAL_URL } from '../../shared/docsLinks'
import type {
  ComicCacheProgressEvent,
  ComicCacheStats,
  ComicChapter,
  ComicImportUrlResult,
  ComicManifest,
  ComicSourceSummary
} from '../../shared/types'
import {
  classifyComicError,
  matchComicSourceByUrl,
  stripComicIpcErrorPrefix,
  type ComicErrorKind
} from '../../renderer/src/components/ComicOnlineModals'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileSelect, type MobileSelectGroup } from './MobileSelect'

function isValidHttpUrl(value: string): boolean {
  if (!/^https?:\/\/[^/\\?#\s]/i.test(value)) return false
  try {
    const parsed = new URL(value)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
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

export interface MobileComicUrlImportSheetProps {
  open: boolean
  onClose: () => void
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onNotice?: (message: string) => void
}

export const MobileComicUrlImportSheet: React.FC<MobileComicUrlImportSheetProps> = ({
  open,
  onClose,
  onImported,
  onNotice
}) => {
  const urlInputRef = useRef<HTMLInputElement>(null)
  const isMountedRef = useRef(true)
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

  const effectiveSourceId = effectiveSource?.id ?? null
  const effectiveSourceIdRef = useRef<string | null>(effectiveSourceId)
  effectiveSourceIdRef.current = effectiveSourceId

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const urlPlaceholder =
    selectedSourceId === 'builtin:opds-pse'
      ? 'https://your-server/opds/v1.2/series/42'
      : selectedSourceId === 'builtin:comic-feed'
        ? 'https://example.com/comic/feed.json'
        : selectedSourceId === 'auto'
          ? '粘贴漫画网址'
          : 'https://example.com/manga/...'

  const sourceSelectGroups = useMemo<MobileSelectGroup[]>(() => {
    const groups: MobileSelectGroup[] = [
      { label: '', options: [{ value: 'auto', label: '自动识别' }] }
    ]
    const builtins = sources.filter((s) => s.builtin)
    const plugins = sources.filter((s) => !s.builtin)
    if (builtins.length > 0) {
      groups.push({
        label: '内置图源',
        options: builtins.map((s) => ({ value: s.id, label: s.name }))
      })
    }
    if (plugins.length > 0) {
      groups.push({
        label: '插件图源',
        options: plugins.map((s) => ({ value: s.id, label: s.name }))
      })
    }
    return groups
  }, [sources])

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

  const handleSaveAuth = useCallback(async (): Promise<boolean> => {
    const targetSource = effectiveSource
    if (!targetSource || savingAuth) return false
    const targetSourceId = targetSource.id
    const payload: Record<string, string> = {}
    for (const field of targetSource.authFields) {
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
      const meta = await window.api.saveComicSourceAuth(targetSourceId, payload)
      if (!isMountedRef.current || effectiveSourceIdRef.current !== targetSourceId) return true
      setConfiguredKeys(meta.configuredKeys)
      setAuthDrafts({})
      setAuthNotice('凭据已加密保存')
      return true
    } catch (err) {
      if (isMountedRef.current && effectiveSourceIdRef.current === targetSourceId) {
        setAuthNotice(`保存凭据失败：${stripComicIpcErrorPrefix(err)}`)
      }
      return false
    } finally {
      if (isMountedRef.current) setSavingAuth(false)
    }
  }, [authDrafts, effectiveSource, savingAuth])

  const handleClearAuthField = useCallback(
    async (fieldKey: string): Promise<void> => {
      const targetSource = effectiveSource
      if (!targetSource || savingAuth) return
      const targetSourceId = targetSource.id
      setSavingAuth(true)
      setAuthNotice(null)
      try {
        const meta = await window.api.saveComicSourceAuth(targetSourceId, { [fieldKey]: '' })
        if (!isMountedRef.current || effectiveSourceIdRef.current !== targetSourceId) return
        setConfiguredKeys(meta.configuredKeys)
        setAuthDrafts((prev) => {
          const next = { ...prev }
          delete next[fieldKey]
          return next
        })
        setAuthNotice('已清除该凭据字段')
      } catch (err) {
        if (isMountedRef.current && effectiveSourceIdRef.current === targetSourceId) {
          setAuthNotice(`清除失败：${stripComicIpcErrorPrefix(err)}`)
        }
      } finally {
        if (isMountedRef.current) setSavingAuth(false)
      }
    },
    [effectiveSource, savingAuth]
  )

  const handleSubmit = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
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
      if (effectiveSource && effectiveSource.authFields.length > 0) {
        const pendingAuth: Record<string, string> = {}
        for (const field of effectiveSource.authFields) {
          const val = authDrafts[field.key]
          if (typeof val === 'string' && val.trim().length > 0) {
            pendingAuth[field.key] = val.trim()
          }
        }
        if (Object.keys(pendingAuth).length > 0) {
          const targetSourceId = effectiveSource.id
          const meta = await window.api.saveComicSourceAuth(targetSourceId, pendingAuth)
          if (isMountedRef.current && effectiveSourceIdRef.current === targetSourceId) {
            setConfiguredKeys(meta.configuredKeys)
            setAuthDrafts({})
          }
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

  const trimmedUrl = url.trim()
  const hasAuthFields = Boolean(effectiveSource && effectiveSource.authFields.length > 0)
  const hasDraftAuth = Boolean(
    effectiveSource?.authFields.some((f) => (authDrafts[f.key] ?? '').trim().length > 0)
  )

  return (
    <MobileBottomSheet
      open={open}
      title="导入在线漫画网址"
      tall
      onClose={() => {
        if (!importing && !savingAuth) onClose()
      }}
    >
      <form className="m-comic-online-sheet" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="m-tutorial-link-row">
          <button
            type="button"
            className="m-comic-link-btn"
            onClick={() => void window.api.openExternal(MOONBEAM_COMICS_TUTORIAL_URL)}
          >
            <ExternalLink size={13} aria-hidden="true" />
            <span>查看教程</span>
          </button>
        </div>
        <div className="m-field">
          <label className="m-label" htmlFor="m-comic-import-url">
            漫画地址
          </label>
          <div className="m-link-input-row">
            <Link2 size={15} aria-hidden="true" />
            <input
              id="m-comic-import-url"
              ref={urlInputRef}
              className="m-input"
              type="url"
              inputMode="url"
              value={url}
              disabled={importing || savingAuth}
              placeholder={urlPlaceholder}
              onChange={(e) => {
                setUrl(e.target.value)
                if (errorInfo) setErrorInfo(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
            />
            {url && !importing && !savingAuth && (
              <button
                type="button"
                className="m-icon-btn"
                aria-label="清空网址"
                onClick={() => setUrl('')}
              >
                <X size={15} />
              </button>
            )}
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">漫画图源</label>
          <div
            aria-disabled={importing || sourcesLoading || savingAuth}
            style={
              importing || sourcesLoading || savingAuth
                ? { pointerEvents: 'none', opacity: 0.6 }
                : undefined
            }
          >
            <MobileSelect
              title="选择漫画图源"
              value={selectedSourceId}
              groups={sourceSelectGroups}
              onChange={(nextValue) => {
                if (importing || sourcesLoading || savingAuth) return
                setSelectedSourceId(nextValue)
                if (errorInfo) setErrorInfo(null)
              }}
            />
          </div>
          <span className="m-link-caps" role="status">
            {selectedSourceId !== 'auto' && effectiveSource ? (
              <span className="m-link-cap is-native"><Check size={12} aria-hidden="true" /><span>已指定：{effectiveSource.name}</span></span>
            ) : matchedSource ? (
              <span className="m-link-cap is-native"><Sparkles size={12} aria-hidden="true" /><span>已匹配：{matchedSource.name}</span></span>
            ) : (
              <>
                <span className="m-link-cap is-native" title="支持 OPDS 1.2 + Page Streaming"><Server size={12} aria-hidden="true" /><span>OPDS 1.2</span></span>
                <span className="m-link-cap is-native" title="内置支持 MoonBeam Comic Feed 轻量 JSON 清单"><FileJson size={12} aria-hidden="true" /><span>Comic Feed</span></span>
                <span className="m-link-cap" title="可通过 comics:source 插件扩展其他漫画图源"><Puzzle size={12} aria-hidden="true" /><span>插件扩展</span></span>
              </>
            )}
          </span>
        </div>

        {hasAuthFields && effectiveSource && (
          <div className="m-comic-auth-section">
            <button
              type="button"
              className="m-comic-auth-toggle"
              aria-expanded={authOpen}
              onClick={() => setAuthOpen((prev) => !prev)}
            >
              {authOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <KeyRound size={15} aria-hidden="true" />
              <span className="m-comic-auth-toggle-title">
                {effectiveSource.name} · 凭据设置
              </span>
              {configuredKeys.length > 0 && (
                <span className="m-comic-auth-badge">
                  <Check size={11} aria-hidden="true" />
                  已配置 {configuredKeys.length} 项
                </span>
              )}
            </button>

            {authOpen && (
              <div className="m-comic-auth-panel">
                <div className="m-link-caps">
                  <span className="m-link-cap is-native" title="桌面端由 safeStorage、Android 端由 Keystore 本地加密保存，明文不回显"><Lock size={12} aria-hidden="true" /><span>本地加密</span></span>
                  <span className="m-link-cap" title="仅在与漫画来源同源时发送，跨源重定向自动剥离"><ShieldCheck size={12} aria-hidden="true" /><span>同源隔离</span></span>
                </div>
                {effectiveSource.authFields.map((field) => {
                  const isConfigured = configuredKeys.includes(field.key)
                  const draftValue = authDrafts[field.key] ?? ''
                  const placeholder = isConfigured
                    ? '已配置，留空保持不变'
                    : field.placeholder || ''
                  const fieldInputId = `m-comic-auth-${effectiveSource.id}-${field.key}`

                  return (
                    <div className="m-comic-auth-field" key={field.key}>
                      <div className="m-comic-auth-field-head">
                        <label htmlFor={fieldInputId}>
                          {field.label}
                          {field.required && <span className="m-comic-required-mark">*</span>}
                        </label>
                        {isConfigured && (
                          <div className="m-comic-auth-field-meta">
                            <span className="m-comic-auth-badge">已配置</span>
                            <button
                              type="button"
                              className="m-comic-link-btn is-danger"
                              disabled={savingAuth || importing}
                              onClick={() => void handleClearAuthField(field.key)}
                            >
                              清除
                            </button>
                          </div>
                        )}
                      </div>

                      {field.type === 'textarea' ? (
                        <textarea
                          id={fieldInputId}
                          className="m-textarea m-comic-auth-textarea"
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
                          className="m-input"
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

                <div className="m-comic-auth-actions">
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    disabled={savingAuth || importing || !hasDraftAuth}
                    onClick={() => void handleSaveAuth()}
                  >
                    {savingAuth ? '保存中…' : '保存凭据'}
                  </button>
                  {authNotice && <span className="m-comic-auth-feedback">{authNotice}</span>}
                </div>
              </div>
            )}
          </div>
        )}

        {errorInfo && (
          <div
            className={`m-comic-error-banner is-${errorInfo.kind}`}
            role="alert"
            aria-live="polite"
          >
            <div className="m-comic-error-banner-head">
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
            <p className="m-comic-error-banner-msg">{errorInfo.message}</p>
            {errorInfo.kind === 'challenge' && (
              <div className="m-comic-error-banner-actions">
                <span className="m-comic-error-hint">
                  请先在浏览器打开该站点完成安全验证；如该图源支持 Cookie 凭据，可在上方凭据设置中填入后重试。
                </span>
                {isValidHttpUrl(trimmedUrl) && (
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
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
              <p className="m-comic-error-hint">
                请在上方「漫画图源」选择对应图源后展开「图源凭据设置」配置账号、Token 或 Cookie。
              </p>
            )}
          </div>
        )}

        <div className="m-comic-sheet-note">
          {importing ? (
            <span className="m-link-cap is-native"><RefreshCw size={12} className="m-comic-spin" aria-hidden="true" /><span>解析目录中…</span></span>
          ) : (
            <span className="m-link-caps">
              <span className="m-link-cap" title="翻到对应章节与页面时按需拉取图片"><Zap size={12} aria-hidden="true" /><span>按需加载</span></span>
              <span className="m-link-cap" title="浏览自动落盘，支持按话或全本离线下载"><HardDrive size={12} aria-hidden="true" /><span>离线缓存</span></span>
            </span>
          )}
        </div>

        <div className="m-comic-sheet-footer">
          <button
            type="button"
            className="m-btn m-btn-secondary"
            style={{ flex: 1 }}
            disabled={importing || savingAuth}
            onClick={() => {
              if (!importing && !savingAuth) onClose()
            }}
          >
            取消
          </button>
          <button
            type="submit"
            className="m-btn m-btn-primary"
            style={{ flex: 1 }}
            disabled={importing || savingAuth || !trimmedUrl}
          >
            {importing ? (
              <>
                <RefreshCw size={15} className="m-comic-spin" aria-hidden="true" />
                导入中…
              </>
            ) : (
              <>
                <Globe size={15} aria-hidden="true" />
                导入漫画
              </>
            )}
          </button>
        </div>
      </form>
    </MobileBottomSheet>
  )
}

export interface MobileComicCacheSyncSheetProps {
  open: boolean
  docId: string
  docTitle: string
  initialManifest?: ComicManifest | null
  onClose: () => void
  onManifestUpdated?: (docId: string, manifest: ComicManifest) => void
  onSynced?: (docId: string) => void | Promise<void>
  onNotice?: (message: string) => void
}

export const MobileComicCacheSyncSheet: React.FC<MobileComicCacheSyncSheetProps> = ({
  open,
  docId,
  docTitle,
  initialManifest,
  onClose,
  onManifestUpdated,
  onSynced,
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
      await onSynced?.(targetDocId)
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
    <MobileBottomSheet
      open={open}
      title="在线漫画同步与离线缓存"
      tall
      onClose={onClose}
    >
      <div className="m-comic-online-sheet">
        <div className="m-comic-source-meta-card">
          <div className="m-comic-source-meta-head">
            <strong className="m-comic-source-doc-title" title={docTitle}>
              {docTitle}
            </strong>
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm"
              disabled={busy}
              onClick={() => void handleSyncCatalog()}
            >
              <RefreshCw size={13} className={syncing ? 'm-comic-spin' : undefined} aria-hidden="true" />
              <span>{syncing ? '同步中…' : '同步目录'}</span>
            </button>
          </div>

          {sourceUrl && (
            <div className="m-comic-source-meta-row">
              <span className="m-comic-meta-label">图源</span>
              <span className="m-comic-source-url" title={sourceUrl}>
                {sourceUrl}
              </span>
              {isValidHttpUrl(sourceUrl) && (
                <button
                  type="button"
                  className="m-comic-link-btn"
                  aria-label="在浏览器打开原链接"
                  onClick={() => void window.api.openExternal(sourceUrl).catch(() => undefined)}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          <div className="m-comic-source-meta-stats">
            <span>上次同步：{formatSyncTime(lastSyncedAt)}</span>
            {(manifest?.sourceMeta?.newChapterCount ?? 0) > 0 && (
              <span className="m-comic-source-new-pill">{`新增 +${manifest?.sourceMeta?.newChapterCount} 话`}</span>
            )}
            <span>
              已缓存：{stats ? `${stats.cachedPages} / ${stats.totalPages} 页` : '—'}
              {stats && stats.cachedBytes > 0 ? ` · ${formatByteSize(stats.cachedBytes)}` : ''}
            </span>
          </div>
        </div>

        {statusMessage && (
          <div className="m-comic-status-banner is-success" role="status">
            <Check size={14} aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="m-comic-error-banner is-generic" role="alert">
            <div className="m-comic-error-banner-head">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          </div>
        )}

        {downloading && progress && (
          <div className="m-comic-cache-progress-card" role="status" aria-live="polite">
            <div className="m-comic-cache-progress-head">
              <span>{progressPhaseLabel}</span>
              <span className="m-comic-cache-progress-count">
                {progress.totalPages > 0
                  ? `${progress.completedPages} / ${progress.totalPages} 页`
                  : '准备中…'}
                {progress.failedPages > 0 ? ` · 失败 ${progress.failedPages}` : ''}
              </span>
            </div>
            <progress
              className="m-comic-cache-progress-bar"
              aria-label="离线缓存进度"
              value={progress.totalPages > 0 ? progress.completedPages : undefined}
              max={progress.totalPages > 0 ? progress.totalPages : undefined}
            />
            <div className="m-comic-cache-progress-actions">
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                disabled={cancelling}
                onClick={() => void handleCancelDownload()}
              >
                <X size={13} aria-hidden="true" />
                <span>{cancelling ? '取消中…' : '取消'}</span>
              </button>
            </div>
          </div>
        )}

        <div className="m-comic-chapter-section">
          <div className="m-comic-chapter-toolbar">
            <label className="m-comic-select-all-label">
              <input
                type="checkbox"
                checked={allSelected}
                disabled={chapters.length === 0 || busy}
                onChange={toggleSelectAll}
              />
              <span>
                共 {chapters.length} 话
                {selectedChapterIds.size > 0 ? ` · ${selectedChapterIds.size}` : ''}
              </span>
            </label>

            <div className="m-comic-chapter-bulk-actions">
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                disabled={busy || selectedChapterIds.size === 0}
                onClick={() => void handleDownload(Array.from(selectedChapterIds))}
              >
                <Download size={13} aria-hidden="true" />
                <span>缓存选中章节</span>
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-sm"
                disabled={busy || chapters.length === 0}
                onClick={() => void handleDownload()}
              >
                <Download size={13} aria-hidden="true" />
                <span>缓存全本</span>
              </button>
            </div>
          </div>

          {loading && !manifest ? (
            <div className="m-comic-chapter-empty">正在读取章节目录…</div>
          ) : chapters.length === 0 ? (
            <div className="m-comic-chapter-empty">暂无章节记录</div>
          ) : (
            <ul className="m-comic-chapter-list" aria-label="章节缓存状态列表">
              {chapters.map((chapter) => {
                const isUnloaded = chapter.pagesLoaded === false
                const cachedCount =
                  !isUnloaded && manifest ? getChapterCachedCount(chapter, manifest) : 0
                const fullyCached =
                  !isUnloaded && chapter.pageCount > 0 && cachedCount >= chapter.pageCount
                const checked = selectedChapterIds.has(chapter.id)

                return (
                  <li
                    key={chapter.id}
                    className={`m-comic-chapter-row${checked ? ' is-selected' : ''}`}
                  >
                    <label className="m-comic-chapter-check">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={() => toggleChapter(chapter.id)}
                      />
                      <span className="m-comic-chapter-title" title={chapter.title}>
                        {chapter.title}
                      </span>
                    </label>
                    <span
                      className={`m-comic-chapter-badge${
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

        <div className="m-comic-clear-cache-wrap">
          {confirmClear ? (
            <div className="m-comic-clear-confirm">
              <span className="m-comic-clear-confirm-text">
                确认清理本地图片缓存？
              </span>
              <div className="m-comic-clear-confirm-actions">
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  style={{ flex: 1 }}
                  disabled={clearing}
                  onClick={() => setConfirmClear(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-danger m-btn-sm"
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => void handleClearCache()}
                >
                  {clearing ? '清理中…' : '确认清理'}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="m-btn m-btn-danger"
              style={{ width: '100%' }}
              disabled={busy}
              onClick={() => void handleClearCache()}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>清理离线缓存</span>
            </button>
          )}
        </div>
      </div>
    </MobileBottomSheet>
  )
}
