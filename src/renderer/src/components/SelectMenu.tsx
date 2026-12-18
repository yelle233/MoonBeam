import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Check, ChevronDown, Search, X } from 'lucide-react'

interface Choice<T extends string> {
  value: T
  label: string
  group?: string
  keywords?: string
}

interface SelectMenuProps<T extends string> {
  label: string
  title: string
  value: T
  icon?: ReactNode
  placeholder?: string
  options: Choice<T>[]
  disabled?: boolean
  className?: string
  variant?: 'compact' | 'form'
  searchable?: boolean
  searchPlaceholder?: string
  onChange: (value: T) => void
}

/** A select-only combobox. DOM focus stays on the trigger while browsing, or moves to the search field when searchable. */
export function SelectMenu<T extends string>({
  label,
  title,
  value,
  icon,
  options,
  placeholder,
  disabled,
  className,
  variant,
  searchable = false,
  searchPlaceholder = '搜索',
  onChange
}: SelectMenuProps<T>) {
  const listId = useId()
  const root = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const unavailable = disabled || options.length === 0
  const open = !unavailable && cursor !== null
  const [openUp, setOpenUp] = useState(false)

  // Flip upward when the space below the trigger (within the viewport and the
  // nearest scrollable ancestor) is too small for the list.
  useLayoutEffect(() => {
    if (!open) {
      setOpenUp(false)
      return
    }
    const el = root.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    let spaceBelow = window.innerHeight - rect.bottom
    let spaceAbove = rect.top
    let ancestor = el.parentElement
    while (ancestor) {
      const style = window.getComputedStyle(ancestor)
      if (/(auto|scroll)/.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight) {
        const ancestorRect = ancestor.getBoundingClientRect()
        spaceBelow = Math.min(spaceBelow, ancestorRect.bottom - rect.bottom)
        spaceAbove = Math.min(spaceAbove, rect.top - ancestorRect.top)
        break
      }
      ancestor = ancestor.parentElement
    }
    setOpenUp(spaceBelow < 190 && spaceAbove > spaceBelow)
  }, [open])

  const selected = options.find((item) => item.value === value)
  const needle = query.trim().toLowerCase()
  const visibleOptions =
    searchable && needle
      ? options.filter((item) => `${item.label} ${item.group ?? ''} ${item.keywords ?? ''}`.toLowerCase().includes(needle))
      : options
  const active = visibleOptions.find((item) => item.value === cursor) ?? visibleOptions[0]
  const activeId = active ? `${listId}-${options.indexOf(active)}` : undefined

  useEffect(() => {
    if (!open || !activeId) return
    document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    if (searchable) searchRef.current?.focus()
  }, [open, searchable])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setCursor(null)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  function show(): void {
    setCursor((selected ?? options[0])?.value ?? '')
  }
  function choose(item: Choice<T>): void {
    setCursor(null)
    if (item.value !== value) onChange(item.value)
    triggerRef.current?.focus()
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>, fromSearch = false): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Tab') {
      setCursor(null)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!open) show()
      else if (active) {
        const next = visibleOptions.indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1)
        setCursor(visibleOptions[Math.max(0, Math.min(next, visibleOptions.length - 1))].value)
      }
    } else if (open && !fromSearch && (event.key === 'Home' || event.key === 'End')) {
      setCursor((event.key === 'Home' ? visibleOptions[0] : visibleOptions.at(-1))?.value ?? '')
    } else if (open && (event.key === 'Enter' || (!fromSearch && event.key === ' '))) {
      if (active) choose(active)
      else setCursor(null)
    } else if (open && event.key === 'Escape') {
      setCursor(null)
      if (fromSearch) triggerRef.current?.focus()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className={`select-menu${variant === 'form' ? ' is-form' : ''}${className ? ` ${className}` : ''}`} ref={root}>
      <button type="button" className="select-menu-trigger" role="combobox" aria-label={label} ref={triggerRef}
        aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={open ? activeId : undefined}
        title={title} disabled={unavailable} onKeyDown={(event) => onKeyDown(event)} onClick={() => open ? setCursor(null) : show()}>
        {icon}
        <span>{selected?.label ?? placeholder}</span><ChevronDown size={13} aria-hidden="true" className="select-menu-chevron" />
      </button>
      {open && (
        <div id={listId} role="listbox" aria-label={label} className={`select-menu-list${openUp ? ' is-up' : ''}`}>
          {searchable && (
            <div className="select-menu-search">
              <Search size={13} aria-hidden="true" />
              <input ref={searchRef} type="search" value={query} placeholder={searchPlaceholder} aria-label={searchPlaceholder}
                autoComplete="off" aria-activedescendant={activeId} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => onKeyDown(event, true)} />
              {query && (
                <button type="button" className="select-menu-search-clear" aria-label="清空搜索"
                  onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(''); searchRef.current?.focus() }}>
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {visibleOptions.length === 0 && <div className="select-menu-empty">无匹配选项</div>}
          {visibleOptions.map((item, index) => (
            <Fragment key={item.value}>
              {item.group && item.group !== visibleOptions[index - 1]?.group && (
                <div className="select-menu-group" aria-hidden="true">{item.group}</div>
              )}
              <div id={`${listId}-${options.indexOf(item)}`} role="option" aria-selected={item.value === value}
                aria-label={item.group ? `${item.group}：${item.label}` : undefined}
                data-active={item === active || undefined} className="select-menu-option"
                onMouseDown={(event) => event.preventDefault()} onClick={() => choose(item)}>
                <span>{item.label}</span>{item.value === value && <Check size={13} aria-hidden="true" />}
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
