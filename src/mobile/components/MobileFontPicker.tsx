import React, { useMemo } from 'react'
import { FolderPlus } from 'lucide-react'
import { resolveFontStack } from '../../shared/appearance'
import type { MobileFontItem } from '../nativeBridge'
import { MobileSelect, type MobileSelectGroup } from './MobileSelect'

interface FontPreset {
  id: string
  label: string
}

const READER_PRESETS: readonly FontPreset[] = [
  { id: '', label: '无衬线' },
  { id: 'serif', label: '衬线' },
  { id: 'kaiti', label: '楷体' }
]

const UI_PRESETS: readonly FontPreset[] = [
  { id: '', label: '系统' },
  { id: 'serif', label: '衬线' }
]

interface MobileFontPickerProps {
  role: 'reader' | 'ui'
  label: string
  value: string
  fonts: MobileFontItem[]
  onChange: (nextFont: string) => void
  onImportFont: () => Promise<string | null>
}

export const MobileFontPicker: React.FC<MobileFontPickerProps> = ({
  role,
  label,
  value,
  fonts,
  onChange,
  onImportFont
}) => {
  const presets = role === 'reader' ? READER_PRESETS : UI_PRESETS
  const isPreset = presets.some((p) => p.id === value)

  const groups = useMemo<MobileSelectGroup[]>(() => {
    const customOpts = fonts
      .filter((f) => f.source === 'custom')
      .map((f) => ({
        value: f.name,
        label: f.name,
        subtitle: '已导入字体',
        previewText: '月光精读 · MoonBeam Aa 123',
        previewFontFamily: `"${f.name.replace(/["\\]/g, '')}", ${resolveFontStack('', role)}`
      }))
    const sysOpts = fonts
      .filter((f) => f.source === 'system')
      .map((f) => ({
        value: f.name,
        label: f.name,
        subtitle: f.fileName,
        previewText: '月光精读 · MoonBeam Aa 123',
        previewFontFamily: `"${f.name.replace(/["\\]/g, '')}", ${resolveFontStack('', role)}`
      }))

    const result: MobileSelectGroup[] = []
    if (customOpts.length > 0) result.push({ label: '已导入字体', options: customOpts })
    if (sysOpts.length > 0) result.push({ label: '本机字体', options: sysOpts })
    return result
  }, [fonts])

  const hasKaiti = fonts.some((f) => /wenkai|kaiti|kai|楷/i.test(f.name))

  const getTilePreviewFamily = (presetId: string): string => {
    if (presetId === 'serif') return `"MoonBeamAndroidSerif", ${resolveFontStack('serif', role)}`
    if (presetId === 'kaiti' && hasKaiti) return `"MoonBeamAndroidKaiti", ${resolveFontStack('kaiti', role)}`
    return resolveFontStack(presetId, role)
  }

  const currentPreviewFamily = ((): string => {
    if (isPreset) return getTilePreviewFamily(value)
    return `"${value.replace(/["\\]/g, '')}", ${resolveFontStack('', role)}`
  })()

  return (
    <div className="m-field">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <label className="m-label">{label}</label>
        <button
          type="button"
          className="m-pill"
          style={{ height: 26, padding: '0 10px', fontSize: 12 }}
          onClick={async () => {
            const importedName = await onImportFont()
            if (importedName) onChange(importedName)
          }}
        >
          <FolderPlus size={13} />
          导入字体
        </button>
      </div>

      <div className={`m-font-grid ${presets.length === 2 ? 'cols-2' : ''}`}>
        {presets.map((f) => (
          <button
            key={f.id || 'default'}
            type="button"
            className={`m-font-tile ${value === f.id ? 'active' : ''}`}
            onClick={() => onChange(f.id)}
          >
            <span style={{ fontSize: 17, fontWeight: 600, fontFamily: getTilePreviewFamily(f.id) }}>
              文 Aa
            </span>
            <span style={{ fontSize: 12 }}>{f.label}</span>
          </button>
        ))}
      </div>

      {groups.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <MobileSelect
            title={`选择${label}`}
            value={isPreset ? '' : value}
            placeholder="其他本机字体…"
            searchable
            searchPlaceholder="搜索字体名称…"
            groups={groups}
            onChange={(next) => onChange(next)}
          />
        </div>
      )}

      <div className="m-font-preview-box" style={{ fontFamily: currentPreviewFamily }}>
        月光精读，随读随记 · MoonBeam Aa 123
      </div>
    </div>
  )
}
