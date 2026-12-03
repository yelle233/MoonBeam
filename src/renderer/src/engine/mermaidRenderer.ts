import { useEffect, useState } from 'react'

export type DocumentTheme = 'light' | 'dark'

const MAX_SVG_CACHE = 128
const svgCache = new Map<string, string>()
let renderCounter = 0
let renderQueue: Promise<unknown> = Promise.resolve()
let mermaidModulePromise: Promise<typeof import('mermaid')> | null = null
let lastInitTheme: DocumentTheme | null = null

export function getActiveDocumentTheme(): DocumentTheme {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

export function useDocumentTheme(): DocumentTheme {
  const [theme, setTheme] = useState<DocumentTheme>(getActiveDocumentTheme)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    const sync = (): void => {
      const next = getActiveDocumentTheme()
      setTheme((prev) => (prev === next ? prev : next))
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  return theme
}

async function loadMermaid(): Promise<(typeof import('mermaid'))['default']> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid')
  }
  const mod = await mermaidModulePromise
  return mod.default
}

function getMermaidConfig(theme: DocumentTheme): Parameters<(typeof import('mermaid'))['default']['initialize']>[0] {
  const isDark = theme === 'dark'
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: isDark ? 'dark' : 'default',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif',
    themeVariables: isDark
      ? {
          background: 'transparent',
          primaryColor: '#24342e',
          primaryTextColor: '#e6e3da',
          primaryBorderColor: '#6ab097',
          lineColor: '#9a968c',
          secondaryColor: '#282825',
          tertiaryColor: '#222220',
          mainBkg: '#24342e',
          nodeBorder: '#6ab097',
          clusterBkg: '#222220',
          clusterBorder: '#4c4a43',
          edgeLabelBackground: '#1b1b19'
        }
      : {
          background: 'transparent',
          primaryColor: '#edf4f0',
          primaryTextColor: '#23221e',
          primaryBorderColor: '#2f5e4e',
          lineColor: '#5c594f',
          secondaryColor: '#f6f5f1',
          tertiaryColor: '#faf9f6',
          mainBkg: '#edf4f0',
          nodeBorder: '#2f5e4e',
          clusterBkg: '#faf9f6',
          clusterBorder: '#cfcbc0',
          edgeLabelBackground: '#ffffff'
        }
  }
}

function renderMermaidSvg(source: string, theme: DocumentTheme): Promise<string> {
  const cacheKey = `${theme}:${source}`
  const cached = svgCache.get(cacheKey)
  if (cached) {
    svgCache.delete(cacheKey)
    svgCache.set(cacheKey, cached)
    return Promise.resolve(cached)
  }

  const job = renderQueue.then(async () => {
    const again = svgCache.get(cacheKey)
    if (again) return again

    const mermaid = await loadMermaid()
    if (lastInitTheme !== theme) {
      mermaid.initialize(getMermaidConfig(theme))
      lastInitTheme = theme
    }

    const id = `mb-mermaid-${++renderCounter}`
    const { svg } = await mermaid.render(id, source)
    svgCache.set(cacheKey, svg)
    if (svgCache.size > MAX_SVG_CACHE) {
      const oldest = svgCache.keys().next().value
      if (oldest !== undefined) svgCache.delete(oldest)
    }
    return svg
  })

  renderQueue = job.catch(() => undefined)
  return job
}

export async function renderMermaidInContainer(
  container: HTMLElement | null,
  theme: DocumentTheme,
  isCancelled?: () => boolean
): Promise<void> {
  if (!container) return
  const blocks = Array.from(
    container.querySelectorAll<HTMLElement>('.mb-mermaid-block[data-mermaid-source]')
  )
  if (blocks.length === 0) return

  for (const block of blocks) {
    if (isCancelled?.() || !block.isConnected) return
    if (block.dataset.mermaidRenderedTheme === theme) continue

    const encoded = block.getAttribute('data-mermaid-source') ?? ''
    let source = ''
    try {
      source = decodeURIComponent(encoded).trim()
    } catch {
      source = encoded.trim()
    }
    if (!source) continue

    try {
      const svg = await renderMermaidSvg(source, theme)
      if (isCancelled?.() || !block.isConnected) return

      let svgHost = block.querySelector<HTMLElement>('.mb-mermaid-svg')
      if (!svgHost) {
        svgHost = document.createElement('div')
        svgHost.className = 'mb-mermaid-svg'
        block.prepend(svgHost)
      }
      svgHost.innerHTML = svg
      block.classList.add('is-rendered')
      block.classList.remove('is-error')
      block.dataset.mermaidRenderedTheme = theme

      const errEl = block.querySelector('.mb-mermaid-error')
      if (errEl) errEl.remove()
    } catch (err) {
      if (isCancelled?.() || !block.isConnected) return
      block.classList.remove('is-rendered')
      block.classList.add('is-error')
      block.dataset.mermaidRenderedTheme = ''
      let errEl = block.querySelector<HTMLElement>('.mb-mermaid-error')
      if (!errEl) {
        errEl = document.createElement('div')
        errEl.className = 'mb-mermaid-error'
        block.prepend(errEl)
      }
      const msg = err instanceof Error ? err.message.split('\n')[0] : String(err)
      errEl.textContent = `Mermaid 图表渲染失败：${msg.slice(0, 140)}`
    }
  }
}
