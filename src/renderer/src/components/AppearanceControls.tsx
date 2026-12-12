import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronDown,
  Highlighter,
  Moon,
  MoveHorizontal,
  Pipette,
  RotateCcw,
  ScrollText,
  Sun,
  Underline,
  X
} from 'lucide-react'
import {
  ACCENT_PRESETS,
  computeAccentTokens,
  DEFAULT_APPEARANCE,
  FONT_PRESETS,
  getPaperPalette,
  PAPER_BG_PRESETS,
  resolveFontStack,
  UI_FONT_SCALE_RANGE
} from '../../../shared/appearance'
import type { AppSettings } from '../../../shared/types'

export type AppearanceSettings = Pick<
  AppSettings,
  'theme' | 'pdfLayoutMode' | 'flowLayoutMode' | keyof typeof DEFAULT_APPEARANCE
>

interface AppearanceControlsProps {
  settings: AppearanceSettings
  onChange: (patch: Partial<AppearanceSettings>) => void
}

const rangeControls = [
  { field: 'paperWidth', label: '纸宽', min: 640, max: 1400, step: 20, decimals: 0 },
  { field: 'paperMarginX', label: '边距', min: 16, max: 96, step: 2, decimals: 0 },
  { field: 'fontSize', label: '正文字号', min: 14.5, max: 20, step: 0.5, decimals: 1 },
  { field: 'uiFontScale', label: '界面字号', ...UI_FONT_SCALE_RANGE, step: 1, decimals: 0 }
] as const

const themeOptions = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon }
] as const

const pdfLayoutOptions = [
  { value: 'scroll', label: '连续', icon: ScrollText },
  { value: 'paged', label: '单页', icon: BookOpen }
] as const

const markStyleOptions = [
  { value: 'highlight', label: '荧光', icon: Highlighter },
  { value: 'underline', label: '下划线', icon: Underline }
] as const

interface FontChoicesProps {
  label: string
  choices: readonly { id: string; label: string }[]
  value: string
  localFonts: string[]
  onChange: (value: string) => void
}

function FontChoices({ label, choices, value, localFonts, onChange }: FontChoicesProps) {
  const [open, setOpen] = useState(false)
  const [filterText, setFilterText] = useState<string | null>(null)
  const comboRef = useRef<HTMLDivElement>(null)
  const isPreset = choices.some((choice) => choice.id === value)
  const customValue = isPreset ? '' : value
  const query = (filterText ?? '').trim().toLowerCase()
  const visibleFonts = query
    ? localFonts.filter((family) => family.toLowerCase().includes(query))
    : localFonts

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !comboRef.current?.contains(event.target)) {
        setOpen(false)
        setFilterText(null)
      }
    }
    window.addEventListener('pointerdown', handlePointerDown)
    return () => window.removeEventListener('pointerdown', handlePointerDown)
  }, [open])

  const commitText = (next: string): void => {
    const trimmed = next.trim()
    if (trimmed !== customValue) onChange(trimmed)
    setFilterText(null)
    setOpen(false)
  }

  return (
    <div className="font-group-card" role="group" aria-label={label}>
      <span className="appearance-row-label">{label}</span>
      <div className="font-tile-row">
        {choices.map((choice) => (
          <button
            key={choice.id}
            type="button"
            className={`font-tile${value === choice.id ? ' active' : ''}`}
            aria-pressed={value === choice.id}
            title={FONT_PRESETS.find((font) => font.id === choice.id)?.label}
            onClick={() => {
              setFilterText(null)
              setOpen(false)
              onChange(choice.id)
            }}
          >
            <span className="font-tile-aa" style={{ fontFamily: resolveFontStack(choice.id, 'ui') }} aria-hidden="true">Aa</span>
            <span className="font-tile-name">{choice.label}</span>
          </button>
        ))}
      </div>
      <div
        className="font-combobox"
        ref={comboRef}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
            setFilterText(null)
          }
        }}
      >
        <input
          className="form-input font-custom-input font-combobox-input"
          aria-label={`自定义${label}`}
          value={filterText ?? customValue}
          onFocus={() => {
            setFilterText(null)
            setOpen(true)
          }}
          onChange={(event) => {
            setFilterText(event.target.value)
            if (!open) setOpen(true)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commitText(event.currentTarget.value)
            }
          }}
          placeholder="其他本机字体…"
        />
        <div className="font-combobox-actions">
          {(customValue || filterText) && (
            <button
              type="button"
              className="font-combobox-btn"
              title="清除自定义字体"
              aria-label="清除自定义字体"
              onClick={() => {
                setFilterText(null)
                setOpen(false)
                onChange('')
              }}
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="font-combobox-btn"
            title="选择本机字体"
            aria-label="展开字体列表"
            aria-expanded={open}
            onClick={() => {
              setFilterText(null)
              setOpen((prev) => !prev)
            }}
          >
            <ChevronDown size={13} aria-hidden="true" />
          </button>
        </div>

        {open && (
          <div className="font-dropdown" role="listbox" aria-label={`${label}列表`}>
            {visibleFonts.length === 0 ? (
              <div className="font-dropdown-empty">
                {localFonts.length === 0 ? '输入字体名后按 Enter 应用' : '无匹配字体'}
              </div>
            ) : (
              visibleFonts.map((family) => {
                const active = customValue === family
                return (
                  <button
                    key={family}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`font-dropdown-item${active ? ' active' : ''}`}
                    style={{ fontFamily: resolveFontStack(family, 'ui') }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setFilterText(null)
                      setOpen(false)
                      onChange(family)
                    }}
                  >
                    <span className="font-dropdown-name">{family}</span>
                    {active && <Check size={12} aria-hidden="true" />}
                  </button>
                )
              })
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const readerFonts = [{ id: '', label: '无衬线' }, { id: 'serif', label: '衬线' }, { id: 'kaiti', label: '楷体' }]
const interfaceFonts = [{ id: '', label: '系统' }, { id: 'serif', label: '衬线' }]

export function AppearanceControls({ settings, onChange }: AppearanceControlsProps) {
  const [localFonts, setLocalFonts] = useState<string[]>([])
  const {
    theme,
    paperBgPreset,
    accentColor,
    uiFontFamily,
    readerFontFamily,
    pdfLayoutMode,
    flowLayoutMode,
    pdfFitWidth,
    defaultMarkStyle
  } = settings
  const palette = getPaperPalette(theme, paperBgPreset)
  const accent = computeAccentTokens(accentColor, theme)
  const uiStack = resolveFontStack(uiFontFamily, 'ui')
  const readerStack = resolveFontStack(readerFontFamily, 'reader', uiStack)
  const customAccent = accentColor && !ACCENT_PRESETS.some((option) => option.id === accentColor)
  const previewWidth = Math.round(48 + ((settings.paperWidth - 640) / (1400 - 640)) * 46)
  const previewPadding = Math.round(8 + ((settings.paperMarginX - 16) / (96 - 16)) * 20)

  useEffect(() => {
    if (!window.queryLocalFonts) return
    let cancelled = false
    void window.queryLocalFonts().then((fonts) => {
      if (cancelled) return
      const families = new Set(fonts.map((font) => font.family).filter(Boolean))
      setLocalFonts(Array.from(families).sort((a, b) => a.localeCompare(b, 'zh-CN')))
    }).catch(() => {
      // Manual font entry remains available without font enumeration.
    })
    return () => { cancelled = true }
  }, [])

  return (
    <div className="appearance-controls">
      <div className="appearance-mini-stage" style={{ background: palette.bgApp, fontFamily: uiStack }}>
        <button
          className="appearance-reset-btn"
          type="button"
          title="恢复默认外观与排版"
          onClick={() =>
            onChange({
              ...DEFAULT_APPEARANCE,
              theme: 'light',
              pdfLayoutMode: 'scroll',
              flowLayoutMode: 'scroll'
            })
          }
        >
          <RotateCcw size={12} aria-hidden="true" />
          <span>重置</span>
        </button>
        <div
          className="appearance-mini-sheet"
          style={{ width: `${previewWidth}%`, padding: `10px ${previewPadding}px`, background: palette.bgPaper, fontFamily: readerStack }}
        >
          <div className="appearance-mini-head">
            <span className="appearance-mini-pill" style={{ background: accent.accent, color: accent.accentText, fontFamily: uiStack }} aria-hidden="true">月光</span>
            <span className="appearance-mini-title" style={{ fontSize: Math.max(11.5, settings.fontSize * 0.72) }}>纸张与排版预览</span>
          </div>
          <div className="appearance-mini-line" style={{ fontSize: Math.max(10.5, settings.fontSize * 0.64) }}>
            The quick brown fox · 静心阅读每一行文字
          </div>
        </div>
      </div>

      <div className="appearance-row" role="group" aria-label="界面主题">
        <span className="appearance-row-label">主题</span>
        <div className="segmented-control">
          {themeOptions.map(({ value, label, icon: Icon }) => (
            <button key={value} type="button" className={`segmented-btn${theme === value ? ' active' : ''}`} aria-pressed={theme === value} onClick={() => onChange({ theme: value })}>
              <Icon size={13} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="appearance-row" role="group" aria-label="纸张底色">
        <span className="appearance-row-label">底色</span>
        <div className="paper-swatch-row">
          {PAPER_BG_PRESETS.map((preset) => {
            const colors = preset[theme]
            const active = paperBgPreset === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                className={`paper-swatch${active ? ' active' : ''}`}
                style={{ background: colors.bgApp }}
                aria-pressed={active}
                onClick={() => onChange({ paperBgPreset: preset.id })}
              >
                <span className="paper-swatch-card" style={{ background: colors.bgPaper }} aria-hidden="true" />
                <span>{preset.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="appearance-row" role="group" aria-label="强调色">
        <span className="appearance-row-label">强调色</span>
        <div className="color-swatch-row">
          {ACCENT_PRESETS.map((preset) => {
            const active = accentColor === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                className={`color-swatch${active ? ' active' : ''}`}
                style={{ background: preset.swatch }}
                title={preset.label}
                aria-label={preset.label}
                aria-pressed={active}
                onClick={() => onChange({ accentColor: preset.id })}
              >
                {active && <Check size={12} color="#fff" strokeWidth={3} aria-hidden="true" />}
              </button>
            )
          })}
          <label className={`color-picker-pill${customAccent ? ' active' : ''}`} title="自定义颜色">
            <Pipette size={12} aria-hidden="true" />
            <input
              type="color"
              className="color-picker-native"
              aria-label="自定义强调色"
              value={accentColor || accent.accent}
              onChange={(event) => onChange({ accentColor: event.target.value })}
            />
            {customAccent && <span>{accentColor.toUpperCase()}</span>}
          </label>
        </div>
      </div>

      <div className="layout-slider-grid" role="group" aria-label="字号与排版">
        {rangeControls.map(({ field, label, min, max, step, decimals }) => (
          <label className="layout-slider-item" key={field}>
            <span className="layout-slider-head">
              <span>{label}</span>
              <strong aria-hidden="true">{settings[field].toFixed(decimals)}{field === 'uiFontScale' ? '%' : ' px'}</strong>
            </span>
            <input type="range" aria-valuetext={`${settings[field]}${field === 'uiFontScale' ? '%' : ' px'}`} min={min} max={max} step={step} value={settings[field]} onChange={(event) => onChange({ [field]: Number(event.target.value) })} />
          </label>
        ))}
      </div>

      <div className="appearance-row" role="group" aria-label="文档翻页模式与笔记标记">
        <span className="appearance-row-label">文档</span>
        <div className="segmented-control" title="MD / EPUB / DOCX / TXT 阅读方式">
          {pdfLayoutOptions.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              className={`segmented-btn${flowLayoutMode === value ? ' active' : ''}`}
              aria-pressed={flowLayoutMode === value}
              onClick={() => onChange({ flowLayoutMode: value })}
            >
              <Icon size={13} aria-hidden="true" />
              <span>{value === 'paged' ? '翻页' : label}</span>
            </button>
          ))}
        </div>

        <div className="segmented-control" title="新建划词笔记默认样式" style={{ marginLeft: 'auto' }}>
          {markStyleOptions.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              className={`segmented-btn${defaultMarkStyle === value ? ' active' : ''}`}
              aria-pressed={defaultMarkStyle === value}
              onClick={() => onChange({ defaultMarkStyle: value })}
            >
              <Icon size={13} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="appearance-row" role="group" aria-label="PDF 排版">
        <span className="appearance-row-label">PDF</span>
        <div className="segmented-control">
          {pdfLayoutOptions.map(({ value, label, icon: Icon }) => (
            <button key={value} type="button" className={`segmented-btn${pdfLayoutMode === value ? ' active' : ''}`} aria-pressed={pdfLayoutMode === value} onClick={() => onChange({ pdfLayoutMode: value })}>
              <Icon size={13} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <button type="button" className={`segmented-btn standalone${pdfFitWidth ? ' active' : ''}`} aria-pressed={pdfFitWidth} onClick={() => onChange({ pdfFitWidth: !pdfFitWidth })}>
          <MoveHorizontal size={13} aria-hidden="true" />
          <span>适应宽度</span>
        </button>
      </div>

      <div className="font-group-grid">
        <FontChoices label="正文字体" localFonts={localFonts} value={readerFontFamily} choices={readerFonts} onChange={(value) => onChange({ readerFontFamily: value })} />
        <FontChoices label="界面字体" localFonts={localFonts} value={uiFontFamily} choices={interfaceFonts} onChange={(value) => onChange({ uiFontFamily: value })} />
      </div>
    </div>
  )
}
