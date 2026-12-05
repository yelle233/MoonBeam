import type { NoteMarkStyle } from './highlightColors'

export type PaperBgPreset = 'default' | 'pure' | 'sepia' | 'mint' | 'slate'

export const UI_FONT_SCALE_RANGE = { min: 50, max: 200 } as const

export const DEFAULT_APPEARANCE = {
  uiFontScale: 100,
  fontSize: 16.5,
  paperWidth: 760,
  paperMarginX: 54,
  pdfFitWidth: false,
  readerFontFamily: '',
  uiFontFamily: '',
  accentColor: '',
  paperBgPreset: 'default' as PaperBgPreset,
  defaultMarkStyle: 'highlight' as NoteMarkStyle
}

export const PAPER_BG_VALUES: ReadonlySet<PaperBgPreset> = new Set([
  'default',
  'pure',
  'sepia',
  'mint',
  'slate'
])

export interface FontPresetOption {
  id: string
  label: string
  previewFamily: string
  stack: string
}

const DEFAULT_UI_FALLBACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Ubuntu", "Noto Sans CJK SC", "WenQuanYi Micro Hei", sans-serif'

const DEFAULT_READER_FALLBACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Ubuntu", "Noto Sans CJK SC", "WenQuanYi Micro Hei", sans-serif'

export const FONT_PRESETS: FontPresetOption[] = [
  {
    id: '',
    label: '系统默认（清晰无衬线）',
    previewFamily: DEFAULT_UI_FALLBACK,
    stack: DEFAULT_UI_FALLBACK
  },
  {
    id: 'serif',
    label: '优雅衬线（思源宋体 / Songti）',
    previewFamily: '"Source Serif 4", "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
    stack: '"Source Serif 4", "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif'
  },
  {
    id: 'kaiti',
    label: '温润楷体（霞鹜文楷 / 楷体）',
    previewFamily: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", serif',
    stack: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", serif'
  },
  {
    id: 'editorial',
    label: '学术混排（Georgia + 宋体）',
    previewFamily: 'Georgia, "Times New Roman", "Noto Serif SC", "Songti SC", "SimSun", serif',
    stack: 'Georgia, "Times New Roman", "Noto Serif SC", "Songti SC", "SimSun", serif'
  },
  {
    id: 'yahei',
    label: '微软雅黑 / 思源黑体',
    previewFamily: '"Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "PingFang SC", sans-serif',
    stack: '"Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "PingFang SC", sans-serif'
  },
  {
    id: 'pingfang',
    label: '苹方 / 现代无衬线',
    previewFamily: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Segoe UI", sans-serif',
    stack: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Segoe UI", sans-serif'
  }
]

export function clampUiFontScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_APPEARANCE.uiFontScale
  return Math.max(UI_FONT_SCALE_RANGE.min, Math.min(UI_FONT_SCALE_RANGE.max, Math.round(value)))
}

export function clampPaperWidth(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_APPEARANCE.paperWidth
  return Math.min(1400, Math.max(640, Math.round(n)))
}

export function clampPaperMarginX(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_APPEARANCE.paperMarginX
  return Math.min(96, Math.max(16, Math.round(n)))
}

export function sanitizeFontSetting(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[;{}<>]/g, '').trim().slice(0, 120)
}

export function sanitizeHexColor(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return ''
}

export function sanitizePaperBgPreset(value: unknown): PaperBgPreset {
  if (typeof value === 'string' && PAPER_BG_VALUES.has(value as PaperBgPreset)) {
    return value as PaperBgPreset
  }
  return 'default'
}

export function resolveFontStack(value: string, role: 'reader' | 'ui', uiOverrideStack?: string): string {
  const cleaned = sanitizeFontSetting(value)
  if (!cleaned) {
    return role === 'reader' ? uiOverrideStack || DEFAULT_READER_FALLBACK : DEFAULT_UI_FALLBACK
  }
  const preset = FONT_PRESETS.find((item) => item.id === cleaned)
  if (preset) return preset.stack

  // User entered custom font family name (or comma-separated stack)
  const fallback = role === 'reader' ? uiOverrideStack || DEFAULT_READER_FALLBACK : DEFAULT_UI_FALLBACK
  if (cleaned.includes(',')) {
    return `${cleaned}, ${fallback}`
  }
  const quoted = cleaned.includes('"') || cleaned.includes("'") ? cleaned : `"${cleaned}"`
  return `${quoted}, ${fallback}`
}

export interface AccentPresetOption {
  id: string
  label: string
  swatch: string
}

export const ACCENT_PRESETS: AccentPresetOption[] = [
  { id: '', label: '月光松绿（默认）', swatch: '#2f5e4e' },
  { id: '#2b5ea8', label: '靛海蓝', swatch: '#2b5ea8' },
  { id: '#6b4fa8', label: '暮山紫', swatch: '#6b4fa8' },
  { id: '#a84b3b', label: '陶土红', swatch: '#a84b3b' },
  { id: '#9e6b24', label: '琥珀金', swatch: '#9e6b24' },
  { id: '#2c7a7b', label: '青黛绿', swatch: '#2c7a7b' },
  { id: '#4b5563', label: '墨石炭', swatch: '#4b5563' }
]

interface RgbColor {
  r: number
  g: number
  b: number
}

function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '')
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16)
  }
}

function rgbToHex({ r, g, b }: RgbColor): string {
  const toHex = (n: number): string => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function rgbToHsl({ r, g, b }: RgbColor): { h: number; s: number; l: number } {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  switch (max) {
    case rn:
      h = (gn - bn) / d + (gn < bn ? 6 : 0)
      break
    case gn:
      h = (bn - rn) / d + 2
      break
    default:
      h = (rn - gn) / d + 4
  }
  return { h: h / 6, s, l }
}

function hslToRgb(h: number, s: number, l: number): RgbColor {
  if (s === 0) {
    const v = Math.round(l * 255)
    return { r: v, g: v, b: v }
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255)
  }
}

function relativeLuminance({ r, g, b }: RgbColor): number {
  const linear = [r, g, b].map((c) => {
    const srgb = c / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

export interface ComputedAccentTokens {
  accent: string
  accentHover: string
  accentSoft: string
  accentText: string
  accentRing: string
  accentMarquee: string
  accentDrop: string
  accentFlash: string
}

export function computeAccentTokens(accentColor: string, theme: 'light' | 'dark'): ComputedAccentTokens {
  const sanitized = sanitizeHexColor(accentColor)
  if (!sanitized) {
    if (theme === 'dark') {
      return {
        accent: '#6ab097',
        accentHover: '#7ec2aa',
        accentSoft: 'rgba(106, 176, 151, 0.14)',
        accentText: '#111614',
        accentRing: 'rgba(106, 176, 151, 0.30)',
        accentMarquee: 'rgba(106, 176, 151, 0.16)',
        accentDrop: 'rgba(106, 176, 151, 0.10)',
        accentFlash: 'rgba(106, 176, 151, 0.45)'
      }
    }
    return {
      accent: '#2f5e4e',
      accentHover: '#244a3d',
      accentSoft: 'rgba(47, 94, 78, 0.11)',
      accentText: '#ffffff',
      accentRing: 'rgba(47, 94, 78, 0.28)',
      accentMarquee: 'rgba(47, 94, 78, 0.14)',
      accentDrop: 'rgba(47, 94, 78, 0.08)',
      accentFlash: 'rgba(47, 94, 78, 0.45)'
    }
  }

  const baseRgb = hexToRgb(sanitized)
  const { h, s, l } = rgbToHsl(baseRgb)

  // Keep user hue/saturation, adapt lightness slightly for readability in light/dark themes
  const targetL =
    theme === 'dark' ? Math.max(0.56, Math.min(0.76, l < 0.56 ? 0.64 : l)) : Math.min(0.46, Math.max(0.26, l))
  const hoverL = theme === 'dark' ? Math.min(0.84, targetL + 0.08) : Math.max(0.18, targetL - 0.08)

  const mainRgb = hslToRgb(h, s, targetL)
  const hoverRgb = hslToRgb(h, s, hoverL)
  const rgba = (alpha: number): string => `rgba(${mainRgb.r}, ${mainRgb.g}, ${mainRgb.b}, ${alpha})`
  const lum = relativeLuminance(mainRgb)

  return {
    accent: rgbToHex(mainRgb),
    accentHover: rgbToHex(hoverRgb),
    accentSoft: rgba(theme === 'dark' ? 0.16 : 0.12),
    accentText: lum > 0.36 ? '#141413' : '#ffffff',
    accentRing: rgba(theme === 'dark' ? 0.32 : 0.28),
    accentMarquee: rgba(theme === 'dark' ? 0.16 : 0.14),
    accentDrop: rgba(theme === 'dark' ? 0.1 : 0.08),
    accentFlash: rgba(0.45)
  }
}

export interface PaperPalette {
  bgApp: string
  bgPaper: string
  bgElevated: string
  bgMuted: string
  bgHover: string
}

export interface PaperBgPresetOption {
  id: PaperBgPreset
  label: string
  swatchLight: string
  swatchDark: string
  light: PaperPalette
  dark: PaperPalette
}

export const PAPER_BG_PRESETS: PaperBgPresetOption[] = [
  {
    id: 'default',
    label: '默认暖纸',
    swatchLight: '#f6f5f1',
    swatchDark: '#141413',
    light: {
      bgApp: '#f6f5f1',
      bgPaper: '#ffffff',
      bgElevated: '#faf9f6',
      bgMuted: '#eeece5',
      bgHover: '#e8e5dc'
    },
    dark: {
      bgApp: '#141413',
      bgPaper: '#1b1b19',
      bgElevated: '#222220',
      bgMuted: '#282825',
      bgHover: '#30302c'
    }
  },
  {
    id: 'pure',
    label: '极简素白',
    swatchLight: '#f8f9fa',
    swatchDark: '#101113',
    light: {
      bgApp: '#f4f5f7',
      bgPaper: '#ffffff',
      bgElevated: '#fafbfc',
      bgMuted: '#ecedf0',
      bgHover: '#e2e4e8'
    },
    dark: {
      bgApp: '#0f1012',
      bgPaper: '#17181b',
      bgElevated: '#1e2024',
      bgMuted: '#26282d',
      bgHover: '#2e3138'
    }
  },
  {
    id: 'sepia',
    label: '古籍羊皮',
    swatchLight: '#f4ecd8',
    swatchDark: '#1c1812',
    light: {
      bgApp: '#efe6d0',
      bgPaper: '#fbf6ea',
      bgElevated: '#f6efe0',
      bgMuted: '#e7ddc6',
      bgHover: '#dfd4ba'
    },
    dark: {
      bgApp: '#181510',
      bgPaper: '#211d16',
      bgElevated: '#28231b',
      bgMuted: '#302a20',
      bgHover: '#393226'
    }
  },
  {
    id: 'mint',
    label: '护眼豆绿',
    swatchLight: '#e5efe7',
    swatchDark: '#111a15',
    light: {
      bgApp: '#e6efe7',
      bgPaper: '#f3f8f4',
      bgElevated: '#edf5ee',
      bgMuted: '#dce8de',
      bgHover: '#d1e0d4'
    },
    dark: {
      bgApp: '#101713',
      bgPaper: '#16201a',
      bgElevated: '#1c2821',
      bgMuted: '#233129',
      bgHover: '#2b3b32'
    }
  },
  {
    id: 'slate',
    label: '冷灰墨纸',
    swatchLight: '#ebeff4',
    swatchDark: '#11151b',
    light: {
      bgApp: '#e9edf2',
      bgPaper: '#f7f9fb',
      bgElevated: '#f0f3f7',
      bgMuted: '#dfe5ec',
      bgHover: '#d4dce5'
    },
    dark: {
      bgApp: '#11151b',
      bgPaper: '#181e26',
      bgElevated: '#1f2630',
      bgMuted: '#262f3b',
      bgHover: '#2e3947'
    }
  }
]

export function getPaperPalette(theme: 'light' | 'dark', presetId: PaperBgPreset): PaperPalette {
  const found = PAPER_BG_PRESETS.find((item) => item.id === presetId) ?? PAPER_BG_PRESETS[0]
  return theme === 'dark' ? found.dark : found.light
}

export function getWindowBgColor(theme: 'light' | 'dark', presetId: PaperBgPreset): string {
  return getPaperPalette(theme, presetId).bgApp
}
