import React, { useMemo, useState } from 'react'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import { MobileBottomSheet } from './MobileBottomSheet'

export interface MobileSelectOption {
  value: string
  label: string
  subtitle?: string
  keywords?: string
  previewText?: string
  previewFontFamily?: string
}

export interface MobileSelectGroup {
  label: string
  options: MobileSelectOption[]
}

interface MobileSelectProps {
  title: string
  value: string
  options?: MobileSelectOption[]
  groups?: MobileSelectGroup[]
  placeholder?: string
  variant?: 'input' | 'pill'
  searchable?: boolean
  searchPlaceholder?: string
  disabled?: boolean
  onChange: (value: string) => void
}

export const MobileSelect: React.FC<MobileSelectProps> = ({
  title,
  value,
  options,
  groups,
  placeholder = '请选择…',
  variant = 'input',
  searchable,
  searchPlaceholder = '搜索选项…',
  disabled = false,
  onChange
}) => {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const normalizedGroups = useMemo<MobileSelectGroup[]>(() => {
    if (groups && groups.length > 0) return groups.filter((g) => g.options.length > 0)
    return [{ label: '', options: options ?? [] }]
  }, [groups, options])

  const totalCount = useMemo(
    () => normalizedGroups.reduce((sum, g) => sum + g.options.length, 0),
    [normalizedGroups]
  )

  const selectedOption = useMemo(() => {
    for (const g of normalizedGroups) {
      const hit = g.options.find((o) => o.value === value)
      if (hit) return hit
    }
    return null
  }, [normalizedGroups, value])

  const shouldSearch = searchable ?? totalCount > 8

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return normalizedGroups
    return normalizedGroups
      .map((g) => {
        const groupHit = g.label.toLowerCase().includes(q)
        return {
          ...g,
          options: g.options.filter(
            (o) =>
              groupHit ||
              o.label.toLowerCase().includes(q) ||
              (o.subtitle?.toLowerCase().includes(q) ?? false) ||
              (o.keywords?.toLowerCase().includes(q) ?? false) ||
              o.value.toLowerCase().includes(q)
          )
        }
      })
      .filter((g) => g.options.length > 0)
  }, [normalizedGroups, query])

  const handleClose = (): void => {
    setOpen(false)
    setQuery('')
  }

  return (
    <>
      <button
        type="button"
        className={`m-select-trigger ${variant === 'pill' ? 'is-pill' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => { if (!disabled) setOpen(true) }}
      >
        <span
          className="m-select-trigger-label"
          style={selectedOption?.previewFontFamily ? { fontFamily: selectedOption.previewFontFamily } : undefined}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown size={variant === 'pill' ? 14 : 17} className="m-select-trigger-chevron" />
      </button>

      <MobileBottomSheet open={open} title={title} tall={totalCount > 10} backPriority={60} onClose={handleClose}>
        {shouldSearch && (
          <div className="m-search-box" style={{ marginBottom: 12 }}>
            <Search size={15} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="清空搜索">
                <X size={15} />
              </button>
            )}
          </div>
        )}

        {filteredGroups.length === 0 ? (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '20px 0', fontSize: 13.5 }}>
            无匹配选项
          </div>
        ) : (
          <div className="m-select-list" role="listbox" aria-label={title}>
            {filteredGroups.map((group, gi) => (
              <div key={group.label || `g-${gi}`} className="m-select-group">
                {group.label && <div className="m-select-group-title">{group.label}</div>}
                {group.options.map((opt) => {
                  const active = opt.value === value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`m-select-option ${active ? 'active' : ''}`}
                      onClick={() => {
                        onChange(opt.value)
                        handleClose()
                      }}
                    >
                      <div className="m-select-option-text">
                        <span className="m-select-option-label">{opt.label}</span>
                        {opt.subtitle && (
                          <span className="m-select-option-sub">{opt.subtitle}</span>
                        )}
                        {opt.previewText && (
                          <span
                            className="m-select-option-preview"
                            style={opt.previewFontFamily ? { fontFamily: opt.previewFontFamily } : undefined}
                          >
                            {opt.previewText}
                          </span>
                        )}
                      </div>
                      {active && <Check size={17} className="m-select-option-check" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </MobileBottomSheet>
    </>
  )
}
