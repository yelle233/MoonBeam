import { useEffect, useState } from 'react'
import { AppWindow, Gamepad2, Laptop, Monitor, Palette, Puzzle, Smartphone, Terminal, Zap } from 'lucide-react'
import { PLUGIN_CATEGORIES, PLUGIN_PLATFORMS } from '../../../shared/plugins'
import type { PluginCategory, PluginPlatform } from '../../../shared/plugins'

export const pluginCategoryIcons = {
  functionality: Puzzle, appearance: Palette, entertainment: Gamepad2, productivity: Zap
}

export const pluginPlatformIcons = {
  windows: AppWindow, macos: Laptop, linux: Terminal, android: Smartphone
}

interface PluginCoverProps {
  pluginId: string
  version: string | number
  category?: PluginCategory
  marketplace?: boolean
}

export function PluginCover({ pluginId, version, category, marketplace = false }: PluginCoverProps) {
  const [image, setImage] = useState<{ key: string; url: string } | null>(null)
  const key = `${pluginId}:${version}:${marketplace}`
  const Icon = category ? pluginCategoryIcons[category] : Puzzle
  const src = image?.key === key ? image.url : null

  useEffect(() => {
    let current = true
    void window.api.readPluginCover(pluginId, marketplace).then((url) => {
      if (current) setImage(url ? { key, url } : null)
    }).catch(() => undefined)
    return () => { current = false }
  }, [key, pluginId, marketplace])

  return (
    <span className="plugin-cover" data-category={category} aria-hidden="true">
      {src ? <img src={src} alt="" decoding="async" onError={() => setImage(null)} /> : <Icon strokeWidth={1.45} />}
    </span>
  )
}

export function PluginClassification({ categories, platforms }: { categories: PluginCategory[]; platforms: PluginPlatform[] }) {
  return (
    <span className="plugin-classification">
      {categories.map((category) => {
        const Icon = pluginCategoryIcons[category]
        return <span key={category} className="plugin-category-chip"><Icon size={13} aria-hidden="true" />{PLUGIN_CATEGORIES[category]}</span>
      })}
      <span className="plugin-platforms">
        {platforms.length ? platforms.map((platform) => {
          const Icon = pluginPlatformIcons[platform]
          const label = platform === 'android' ? 'Android（开发中）' : PLUGIN_PLATFORMS[platform]
          return <span key={platform} role="img" aria-label={label} title={label}><Icon size={15} aria-hidden="true" /></span>
        }) : <span className="plugin-platform-unknown"><Monitor size={14} aria-hidden="true" />未标注平台</span>}
      </span>
    </span>
  )
}
