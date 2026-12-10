import React, { useEffect, useState } from 'react'
import { shortFormatLabel } from '../engine/formatLabels'
import { FileText, Heart, Trash2, Upload } from 'lucide-react'
import { SiteNavigation, type SiteSearchHit } from './SiteNavigation'
import type { DocSite, DocumentRecord } from '../../../shared/types'

interface LeftDrawerProps {
  open: boolean
  docs: DocumentRecord[]
  site?: DocSite
  siteFragment: string
  onOpenPage: (id: string, fragment?: string) => void
  onOpenSiteSearchHit?: (hit: SiteSearchHit) => void
  activeDoc: DocumentRecord | null
  onSelectDoc: (doc: DocumentRecord) => void
  onImport: () => void
  onDeleteDoc: (docId: string) => void
  onToggleFavorite: (docId: string, nextFavorite: boolean) => void
}

function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  const day = Math.floor(hour / 24)
  if (day < 30) return `${day} 天前`
  return new Date(ts).toLocaleDateString('zh-CN')
}

export const LeftDrawer: React.FC<LeftDrawerProps> = ({
  open,
  docs,
  activeDoc, site, siteFragment, onOpenPage, onOpenSiteSearchHit,
  onSelectDoc,
  onImport,
  onDeleteDoc,
  onToggleFavorite
}) => {
  const [searchTerm, setSearchTerm] = useState('')
  const [docScope, setDocScope] = useState<'all' | 'recent' | 'favorites'>('all')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  useEffect(() => {
    if (!confirmDeleteId) return
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000)
    return () => window.clearTimeout(timer)
  }, [confirmDeleteId])

  if (activeDoc?.siteId) return <aside className={`drawer drawer-left ${open ? '' : 'collapsed'}`} inert={!open}>
    {open && <SiteNavigation key={`${activeDoc.siteId}:${site?.revision}:${site?.readyCount === site?.pageCount}`} siteId={activeDoc.siteId}
      title={site?.title ?? '站点目录'} readyCount={site?.readyCount ?? 0}
      current={activeDoc.id} fragment={siteFragment} onOpen={onOpenPage} onOpenSearchHit={onOpenSiteSearchHit} />}
  </aside>

  const getOpenedRank = (d: DocumentRecord): number =>
    d.lastOpenedAt ?? (d.lastScrollPos > 0 || d.lastPdfPage > 1 ? d.updatedAt : -1)

  const filteredDocs = docs
    .filter((d) => {
      if (docScope === 'recent' && getOpenedRank(d) < 0) return false
      if (docScope === 'favorites' && !d.isFavorite) return false
      return d.title.toLowerCase().includes(searchTerm.trim().toLowerCase())
    })
    .sort((a, b) => {
      if (docScope === 'recent') {
        return getOpenedRank(b) - getOpenedRank(a) || b.createdAt - a.createdAt
      }
      return 0
    })

  return (
    <aside className={`drawer drawer-left ${open ? '' : 'collapsed'}`} inert={!open}>
      <div className="drawer-tabs reader-documents-title">文档 ({docs.length})</div>
      <div className="drawer-content">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="form-input"
            placeholder="搜索文档…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ padding: '6px 9px', fontSize: 'var(--ui-text-12-5)' }}
          />
          <button className="btn-primary btn-sm" onClick={onImport} style={{ flexShrink: 0 }}>
            <Upload size={13} />
            <span>导入</span>
          </button>
        </div>

        <div className="segmented-control" style={{ width: '100%' }}>
          <button
            className={`segmented-btn ${docScope === 'all' ? 'active' : ''}`}
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={() => setDocScope('all')}
          >
            全部 ({docs.length})
          </button>
          <button
            className={`segmented-btn ${docScope === 'recent' ? 'active' : ''}`}
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={() => setDocScope('recent')}
          >
            最近
          </button>
          <button
            className={`segmented-btn ${docScope === 'favorites' ? 'active' : ''}`}
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={() => setDocScope('favorites')}
          >
            收藏
          </button>
        </div>

        {filteredDocs.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-12-5)', padding: 12 }}>
            {docScope === 'recent'
              ? '暂无最近阅读记录'
              : docScope === 'favorites'
                ? '暂无收藏文档'
                : '暂无文档'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filteredDocs.map((doc) => {
              const isActive = activeDoc?.id === doc.id
              return (
                <div
                  key={doc.id}
                  onClick={() => onSelectDoc(doc)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '9px 10px',
                    borderRadius: 9,
                    cursor: 'pointer',
                    background: isActive ? 'var(--accent-soft)' : 'var(--bg-paper)',
                    border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border-subtle)'}`
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 'var(--ui-text-13)',
                        fontWeight: isActive ? 600 : 500
                      }}
                    >
                      <FileText size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {doc.title}
                      </span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        marginTop: 4,
                        fontSize: 'var(--ui-text-11)',
                        color: 'var(--text-muted)'
                      }}
                    >
                      <span className="format-pill">{shortFormatLabel(doc.format)}</span>
                      <span>
                        {formatRelativeTime(
                          docScope === 'recent' ? (doc.lastOpenedAt ?? doc.updatedAt) : doc.updatedAt
                        )}
                      </span>
                      {doc.readingPercent !== null && (
                        <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                          {doc.readingPercent}%
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                    <button
                      className={`icon-btn ${doc.isFavorite ? 'active' : ''}`}
                      style={{ height: 26, padding: '0 6px' }}
                      title={doc.isFavorite ? '取消收藏' : '收藏'}
                      onClick={(e) => {
                        e.stopPropagation()
                        onToggleFavorite(doc.id, !doc.isFavorite)
                      }}
                    >
                      <Heart size={13} fill={doc.isFavorite ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      className="icon-btn"
                      style={{
                        height: 26,
                        padding: '0 6px',
                        ...(confirmDeleteId === doc.id ? { color: 'var(--danger)' } : {})
                      }}
                      title={confirmDeleteId === doc.id ? '再次点击确认删除，笔记与会话会一并删除' : '从本地库删除'}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (confirmDeleteId !== doc.id) {
                          setConfirmDeleteId(doc.id)
                          return
                        }
                        setConfirmDeleteId(null)
                        onDeleteDoc(doc.id)
                      }}
                    >
                      <Trash2 size={13} />
                      {confirmDeleteId === doc.id && <span>确认删除</span>}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
      </div>
    </aside>
  )
}
