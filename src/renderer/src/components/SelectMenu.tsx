import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'

interface Choice<T extends string> {
  value: T
  label: string
  group?: string
}

interface SelectMenuProps<T extends string> {
  label: string
  title: string
  value: T
  icon?: ReactNode
  placeholder?: string
  options: Choice<T>[]
  disabled?: boolean
  onChange: (value: T) => void
}

/** A select-only combobox. DOM focus stays on the trigger while browsing. */
export function SelectMenu<T extends string>({ label, title, value, icon, options, placeholder, disabled, onChange }: SelectMenuProps<T>) {
  const listId = useId()
  const root = useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const unavailable = disabled || options.length === 0
  const open = !unavailable && cursor !== null
  const selected = options.find((item) => item.value === value)
  const active = options.find((item) => item.value === cursor) ?? options[0]
  const activeId = active ? `${listId}-${options.indexOf(active)}` : undefined

  useEffect(() => {
    if (!open || !activeId) return
    document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])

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
  }
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Tab') {
      setCursor(null)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!open) show()
      else if (active) {
        const next = options.indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1)
        setCursor(options[Math.max(0, Math.min(next, options.length - 1))].value)
      }
    } else if (open && (event.key === 'Home' || event.key === 'End')) {
      setCursor((event.key === 'Home' ? options[0] : options.at(-1))?.value ?? '')
    } else if (open && (event.key === 'Enter' || event.key === ' ')) {
      if (active) choose(active)
      else setCursor(null)
    } else if (open && event.key === 'Escape') {
      setCursor(null)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className="select-menu" ref={root}>
      <button type="button" className="select-menu-trigger" role="combobox" aria-label={label}
        aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={open ? activeId : undefined}
        title={title} disabled={unavailable} onKeyDown={onKeyDown} onClick={() => open ? setCursor(null) : show()}>
        {icon}
        <span>{selected?.label ?? placeholder}</span><ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div id={listId} role="listbox" aria-label={label} className="select-menu-list">
          {options.map((item, index) => (
            <Fragment key={item.value}>
              {item.group && item.group !== options[index - 1]?.group && (
                <div className="select-menu-group" aria-hidden="true">{item.group}</div>
              )}
              <div id={`${listId}-${index}`} role="option" aria-selected={item.value === value}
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
