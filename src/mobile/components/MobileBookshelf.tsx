import React, { useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  FilePlus,
  Heart,
  Moon,
  MoreVertical,
  Search,
  Sparkles,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { DocumentRecord } from '../../shared/types'
import { getPdfCover } from '../../renderer/src/engine/bookCover'
import { MobileBottomSheet } from './MobileBottomSheet'

type ShelfScope = 'all' | 'recent' | 'favorites'

interface MobileBookshelfProps {
  docs: DocumentRecord[]
  loading: boolean
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenDoc: (doc: DocumentRecord) => void
  onImport: () => void
  onOpenSample: () => void
  onToggleFavorite: (docId: string, nextFavorite: boolean) => void
  onDeleteDoc: (docId: string) => void
}

const COVER_TINTS: Record<string, string> = {
  pdf: 'linear-gradient(155deg, rgba(190,62,72,0.11), rgba(190,62,72,0.03))',
  md: 'linear-gradient(155deg, rgba(47,94,78,0.13), rgba(47,94,78,0.03))',
  docx: 'linear-gradient(155deg, rgba(47,109,184,0.13), rgba(47,109,184,0.03))',
  txt: 'linear-gradient(155deg, rgba(164,132,74,0.13), rgba(164,132,74,0.03))'
}

const MobileBookCard: React.FC<{
  doc: DocumentRecord
  onOpen: () => void
  onOpenActions: () => void
}> = React.memo(({ doc, onOpen, onOpenActions }) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setCoverUrl(null)

    if (doc.coverId) {
      void window.api
        .readDocumentCover(doc.id, doc.coverId)
        .then((url) => {
          if (active && url) setCoverUrl(url)
        })
        .catch(() => undefined)
    } else if (doc.format === 'pdf') {
      void getPdfCover(doc.id, controller.signal)
        .then((url) => {
          if (active && url) setCoverUrl(url)
        })
        .catch(() => undefined)
    }

    return () => {
      active = false
      controller.abort()
    }
  }, [doc.id, doc.coverId, doc.format])

  const pct = doc.readingPercent ?? 0

  return (
    <div className="m-book-card" onClick={onOpen}>
      <div
        className="m-book-cover"
        style={{ background: COVER_TINTS[doc.format] ?? COVER_TINTS.md }}
      >
        <div className="m-book-cover-spine" />
        {coverUrl && <img src={coverUrl} alt="" loading="lazy" />}
        <span className="m-book-format-badge">{doc.format.toUpperCase()}</span>
        {!coverUrl && <div className="m-book-cover-title">{doc.title}</div>}
        {doc.isFavorite && (
          <span className="m-book-fav-dot" aria-label="已收藏">
            <Heart size={14} fill="currentColor" />
          </span>
        )}
      </div>

      <div className="m-book-meta">
        <div className="m-book-meta-row">
          <div className="m-book-name">{doc.title}</div>
          <button
            type="button"
            className="m-book-more"
            aria-label="更多选项"
            onClick={(e) => {
              e.stopPropagation()
              onOpenActions()
            }}
          >
            <MoreVertical size={17} />
          </button>
        </div>

        <div className="m-book-progress-track">
          <div
            className="m-book-progress-fill"
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        </div>
        <div className="m-book-sub">
          <span>已阅读 {pct}%</span>
          <span>{doc.format === 'pdf' && doc.lastPdfPage > 1 ? `P${doc.lastPdfPage}` : ''}</span>
        </div>
      </div>
    </div>
  )
})

MobileBookCard.displayName = 'MobileBookCard'

export const MobileBookshelf: React.FC<MobileBookshelfProps> = ({
  docs,
  loading,
  theme,
  onToggleTheme,
  onOpenDoc,
  onImport,
  onOpenSample,
  onToggleFavorite,
  onDeleteDoc
}) => {
  const [scope, setScope] = useState<ShelfScope>('all')
  const [query, setQuery] = useState('')
  const [menuDoc, setMenuDoc] = useState<DocumentRecord | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = docs
    if (scope === 'favorites') {
      list = list.filter((d) => d.isFavorite)
    } else if (scope === 'recent') {
      list = [...list]
        .filter((d) => d.lastOpenedAt !== null)
        .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    }
    if (q) {
      list = list.filter(
        (d) => d.title.toLowerCase().includes(q) || d.format.toLowerCase().includes(q)
      )
    }
    return list
  }, [docs, scope, query])

  return (
    <div>
      <header className="m-shelf-header">
        <div className="m-shelf-title-row">
          <div className="m-brand">
            <h1>MoonBeam</h1>
          </div>
          <button
            type="button"
            className="m-icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? '切换浅色' : '切换深色'}
          >
            {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
          </button>
        </div>

        <div className="m-search-box">
          <Search size={16} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文档…"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="m-pill-row">
          <button
            type="button"
            className={`m-pill ${scope === 'all' ? 'active' : ''}`}
            onClick={() => setScope('all')}
          >
            全部 ({docs.length})
          </button>
          <button
            type="button"
            className={`m-pill ${scope === 'recent' ? 'active' : ''}`}
            onClick={() => setScope('recent')}
          >
            最近
          </button>
          <button
            type="button"
            className={`m-pill ${scope === 'favorites' ? 'active' : ''}`}
            onClick={() => setScope('favorites')}
          >
            <Heart size={13} />
            收藏
          </button>
        </div>
      </header>

      {loading ? (
        <div className="m-empty">
          <p>正在加载书架…</p>
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="m-empty">
          <BookOpen size={42} strokeWidth={1.5} color="var(--accent)" />
          <h2>{docs.length === 0 ? '书架还是空的' : '没有匹配的文档'}</h2>
          <p>
            {docs.length === 0
              ? '支持 PDF、Markdown、Word 与 TXT 文件'
              : '换个关键词或切换上方分组试试。'}
          </p>
          {docs.length === 0 && (
            <div className="m-btn-row">
              <button type="button" className="m-btn m-btn-primary" onClick={onImport}>
                <FilePlus size={17} />
                导入文档
              </button>
              <button type="button" className="m-btn m-btn-secondary" onClick={onOpenSample}>
                <Sparkles size={17} />
                打开示例文档
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="m-shelf-grid">
          {filteredDocs.map((doc) => (
            <MobileBookCard
              key={doc.id}
              doc={doc}
              onOpen={() => onOpenDoc(doc)}
              onOpenActions={() => {
                setConfirmDelete(false)
                setMenuDoc(doc)
              }}
            />
          ))}
        </div>
      )}

      <button type="button" className="m-fab" onClick={onImport}>
        <FilePlus size={19} />
        <span>导入文档</span>
      </button>

      <MobileBottomSheet
        open={menuDoc !== null}
        title={menuDoc?.title ?? ''}
        onClose={() => {
          setMenuDoc(null)
          setConfirmDelete(false)
        }}
      >
        {menuDoc && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                onToggleFavorite(menuDoc.id, !menuDoc.isFavorite)
                setMenuDoc(null)
              }}
            >
              <Heart size={18} fill={menuDoc.isFavorite ? 'currentColor' : 'none'} />
              <span>{menuDoc.isFavorite ? '取消收藏' : '收藏'}</span>
            </button>

            {!confirmDelete ? (
              <button
                type="button"
                className="m-btn m-btn-danger"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={18} />
                <span>删除文档</span>
              </button>
            ) : (
              <div className="m-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13.5, color: 'var(--danger)', fontWeight: 600 }}>
                  确认删除《{menuDoc.title}》？
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="m-btn m-btn-danger m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      const targetId = menuDoc.id
                      setMenuDoc(null)
                      setConfirmDelete(false)
                      onDeleteDoc(targetId)
                    }}
                  >
                    确认删除
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </MobileBottomSheet>
    </div>
  )
}
