import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const CONTENT_DIR = path.join(ROOT, 'content')
const DOCS_DIR = path.join(ROOT, 'docs')
const SEARCH_INDEX_PATH = path.join(ROOT, 'assets', 'search-index.json')
const ASSET_VERSION = '20261213b'
const SITE_ORIGIN = 'https://moonbeamapp.app'

const CHAPTERS = [
  {
    file: '01-quick-start.md',
    slug: 'quick-start',
    num: '01',
    category: '开始使用',
    title: '快速开始',
    summary: '安装、导入与接入模型'
  },
  {
    file: '11-usage-tutorial.md',
    slug: 'usage-tutorial',
    num: '02',
    category: '开始使用',
    title: '使用教程',
    summary: '从首次配置到桌面端、手机端与插件实战'
  },
  {
    file: '02-reading.md',
    slug: 'reading',
    num: '03',
    category: '核心功能',
    title: '书架与阅读',
    summary: '书架、多格式阅读、查找与阅读日历'
  },
  {
    file: '03-markdown-syntax.md',
    slug: 'markdown-syntax',
    num: '04',
    category: '核心功能',
    title: 'Markdown 增强',
    summary: '图片打包、文档互链、公式与图表'
  },
  {
    file: '13-docsite.md',
    slug: 'docsite',
    num: '05',
    category: '核心功能',
    title: '文档站',
    summary: '离线导入、跨页导航、增量同步与全站 AI 问答'
  },
  {
    file: '14-comics.md',
    slug: 'comics',
    num: '06',
    category: '核心功能',
    title: '漫画导入与漫画源',
    summary: '本地漫画、Suwayomi、OPDS 书库、自定义规则与离线缓存'
  },
  {
    file: '04-ai-tutor.md',
    slug: 'ai-tutor',
    num: '07',
    category: '核心功能',
    title: 'AI 伴读',
    summary: '划词气泡、框选识图与多会话问答'
  },
  {
    file: '06-notes-and-export.md',
    slug: 'notes-and-export',
    num: '08',
    category: '核心功能',
    title: '笔记与导出',
    summary: '锚定标注、悬停编辑与 Markdown 导出'
  },
  {
    file: '05-models-and-search.md',
    slug: 'models-and-search',
    num: '09',
    category: '配置',
    title: '模型与搜索',
    summary: '主力、快速与视觉模型，本地模型与联网搜索'
  },
  {
    file: '07-shortcuts-and-appearance.md',
    slug: 'shortcuts-and-appearance',
    num: '10',
    category: '配置',
    title: '快捷键与外观',
    summary: '快捷键、纸张预设、排版与工作区'
  },
  {
    file: '08-privacy-and-faq.md',
    slug: 'privacy-and-faq',
    num: '11',
    category: '配置',
    title: '数据与常见问题',
    summary: '数据目录、隐私与故障排查'
  },
  {
    file: '10-plugins.md',
    slug: 'plugins',
    num: '12',
    category: '开发',
    title: '插件开发',
    summary: 'SDK v2 从零开发、跨端实战与市场发布'
  },
  {
    file: '12-plugin-sdk.md',
    slug: 'plugin-sdk',
    num: '13',
    category: '开发',
    title: 'SDK v2 接口参考',
    summary: '14 项权限、ctx 全量 API、文档站与漫画源扩展规范'
  },
  {
    file: '09-development.md',
    slug: 'development',
    num: '14',
    category: '开发',
    title: '源码构建',
    summary: '技术栈、五端构建、宿主源码与贡献流程'
  }
]

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function slugifyHeading(text, usedIds) {
  const clean = text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section'
  let candidate = clean
  let n = 2
  while (usedIds.has(candidate)) {
    candidate = `${clean}-${n++}`
  }
  usedIds.add(candidate)
  return candidate
}

function formatInline(raw) {
  // Protect inline code spans and <kbd> tags first
  const stash = []
  const hold = (html) => {
    const token = `\u0000HOLD${stash.length}\u0000`
    stash.push(html)
    return token
  }

  let s = raw.replace(/`([^`]+)`/g, (_m, code) => hold(`<code>${escapeHtml(code)}</code>`))
  s = s.replace(/<kbd>([^<]+)<\/kbd>/gi, (_m, key) => hold(`<kbd>${escapeHtml(key)}</kbd>`))

  s = escapeHtml(s)

  // Images: ![alt](src)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, src) => {
    return hold(`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" />`)
  })

  // Links: [label](href)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
    const isExt = /^https?:\/\//i.test(href)
    const attrs = isExt ? ' target="_blank" rel="noopener noreferrer"' : ''
    return `<a href="${escapeHtml(href)}"${attrs}>${label}</a>`
  })

  // Strong / Em
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')

  // Restore stashed HTML
  return s.replace(/\u0000HOLD(\d+)\u0000/g, (_m, idx) => stash[Number(idx)] ?? '')
}

function splitTableRow(line) {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableSeparator(line) {
  const trimmed = line.trim()
  return /^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)
}

function parseMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const usedIds = new Set()
  const toc = []
  const sections = []
  let currentSectionTitle = ''
  let currentSectionId = ''
  let currentSectionText = []

  const pushSection = () => {
    const plain = currentSectionText.join(' ').replace(/\s+/g, ' ').trim()
    if (plain || currentSectionTitle) {
      sections.push({ id: currentSectionId, heading: currentSectionTitle, text: plain })
    }
    currentSectionText = []
  }

  let title = ''
  const html = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block (supports 3+ backtick outer fences)
    const fenceMatch = /^(`{3,})([^\s`]*)\s*$/.exec(trimmed)
    if (fenceMatch) {
      const fenceLen = fenceMatch[1].length
      const lang = fenceMatch[2] || 'text'
      const codeLines = []
      i++
      while (i < lines.length) {
        const closeMatch = /^(`{3,})\s*$/.exec(lines[i].trim())
        if (closeMatch && closeMatch[1].length >= fenceLen) break
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const codeRaw = codeLines.join('\n')
      currentSectionText.push(codeRaw)
      html.push(
        `<div class="code-block"><div class="code-header"><span>${escapeHtml(lang)}</span><button type="button" class="code-copy-btn">复制</button></div><pre><code>${escapeHtml(codeRaw)}</code></pre></div>`
      )
      continue
    }

    // Visual containers: :::cards / :::steps  (items: "- **Title** | description")
    const containerMatch = /^:::(cards|steps)\s*$/.exec(trimmed)
    if (containerMatch) {
      const kind = containerMatch[1]
      const items = []
      i++
      while (i < lines.length && lines[i].trim() !== ':::') {
        const m = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(lines[i].trim())
        if (m) items.push(m[1])
        i++
      }
      if (i < lines.length) i++
      const itemsHtml = items
        .map((raw) => {
          const sepIdx = raw.indexOf(' | ')
          const head = (sepIdx >= 0 ? raw.slice(0, sepIdx) : raw).trim().replace(/^\*\*(.+)\*\*$/, '$1')
          const desc = sepIdx >= 0 ? raw.slice(sepIdx + 3).trim() : ''
          currentSectionText.push(`${head} ${desc}`.replace(/<[^>]+>/g, ''))
          const descHtml = desc ? `<p>${formatInline(desc)}</p>` : ''
          return kind === 'cards'
            ? `<div class="feature-card"><div class="feature-card-title">${formatInline(head)}</div>${descHtml}</div>`
            : `<li class="step-item"><div class="step-title">${formatInline(head)}</div>${descHtml}</li>`
        })
        .join('')
      html.push(kind === 'cards' ? `<div class="feature-grid">${itemsHtml}</div>` : `<ol class="steps">${itemsHtml}</ol>`)
      continue
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      html.push('<hr />')
      i++
      continue
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1].length
      const rawText = headingMatch[2].trim()
      const plainTitle = rawText.replace(/`([^`]*)`/g, '$1').replace(/<[^>]+>/g, '').trim()
      if (level === 1 && !title) {
        title = plainTitle
        html.push(`<h1>${formatInline(rawText)}</h1>`)
        i++
        continue
      }
      const id = slugifyHeading(rawText, usedIds)
      if (level === 2 || level === 3) {
        toc.push({ level, id, title: plainTitle })
        pushSection()
        currentSectionTitle = plainTitle
        currentSectionId = id
      }
      html.push(
        `<h${level} id="${id}">${formatInline(rawText)}<a class="heading-anchor" href="#${id}" aria-label="锚点链接">#</a></h${level}>`
      )
      i++
      continue
    }

    // Standalone image line -> figure with optional caption from alt
    const standaloneImg = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(trimmed)
    if (standaloneImg) {
      const alt = standaloneImg[1]
      const src = standaloneImg[2]
      const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : ''
      html.push(`<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" />${caption}</figure>`)
      if (alt) currentSectionText.push(alt)
      i++
      continue
    }

    // Blockquote / Callout
    if (trimmed.startsWith('>')) {
      const quoteLines = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      const calloutMatch = /^\[!(note|tip|warning|important|caution|example)\][+-]?\s*(.*)$/i.exec(
        quoteLines[0] || ''
      )
      if (calloutMatch) {
        const rawType = calloutMatch[1].toLowerCase()
        const cls =
          rawType === 'tip'
            ? 'callout-tip'
            : rawType === 'warning' || rawType === 'caution'
              ? 'callout-warning'
              : rawType === 'important' || rawType === 'example'
                ? 'callout-important'
                : 'callout-note'
        const defaultLabel = {
          note: '说明',
          tip: '实用技巧',
          warning: '注意事项',
          caution: '重要警告',
          important: '重点提示',
          example: '示例参考'
        }[rawType] || '说明'
        const customTitle = calloutMatch[2].trim() || defaultLabel
        const innerMd = quoteLines.slice(1).join('\n')
        const innerParsed = parseMarkdown(innerMd)
        currentSectionText.push(`${customTitle} ${innerMd}`)
        html.push(
          `<div class="callout ${cls}"><div class="callout-title">${escapeHtml(customTitle)}</div>${innerParsed.html}</div>`
        )
      } else {
        const innerMd = quoteLines.join('\n')
        const innerParsed = parseMarkdown(innerMd)
        currentSectionText.push(innerMd)
        html.push(`<blockquote>${innerParsed.html}</blockquote>`)
      }
      continue
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(lines[i])
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]))
        i++
      }
      currentSectionText.push(headers.join(' ') + ' ' + rows.map((r) => r.join(' ')).join(' '))
      const thHtml = headers.map((cell) => `<th>${formatInline(cell)}</th>`).join('')
      const bodyHtml = rows
        .map((row) => {
          const cells = headers.map((_h, idx) => `<td>${formatInline(row[idx] ?? '')}</td>`).join('')
          return `<tr>${cells}</tr>`
        })
        .join('')
      html.push(`<div class="table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`)
      continue
    }

    // Unordered / Ordered Lists (supports one level of nested sublist cleanly)
    const isUl = /^[-*]\s+/.test(trimmed)
    const isOl = /^\d+\.\s+/.test(trimmed)
    if (isUl || isOl) {
      const parseList = (startIdx, ordered, baseIndent) => {
        const tag = ordered ? 'ol' : 'ul'
        const items = []
        let idx = startIdx
        while (idx < lines.length) {
          const rawLine = lines[idx]
          if (!rawLine.trim()) break
          const indentMatch = /^(\s*)(.*)$/.exec(rawLine)
          const indent = indentMatch[1].length
          const contentLine = indentMatch[2]
          const ulMatch = /^[-*]\s+(.+)$/.exec(contentLine)
          const olMatch = /^\d+\.\s+(.+)$/.exec(contentLine)
          if (indent < baseIndent || (!ulMatch && !olMatch && indent <= baseIndent)) break

          if (indent > baseIndent && (ulMatch || olMatch)) {
            if (items.length > 0) {
              const nested = parseList(idx, Boolean(olMatch), indent)
              items[items.length - 1] += nested.html
              idx = nested.nextIdx
              continue
            }
          }

          if ((ordered && olMatch) || (!ordered && ulMatch)) {
            const text = (ordered ? olMatch[1] : ulMatch[1]).trim()
            currentSectionText.push(text.replace(/<[^>]+>/g, ''))
            items.push(formatInline(text))
            idx++
          } else {
            break
          }
        }
        return {
          html: `<${tag}>${items.map((item) => `<li>${item}</li>`).join('')}</${tag}>`,
          nextIdx: idx
        }
      }
      const indent0 = /^(\s*)/.exec(line)[1].length
      const listRes = parseList(i, isOl, indent0)
      html.push(listRes.html)
      i = listRes.nextIdx
      continue
    }

    // Paragraph (stop before blank line, heading, code fence, table, blockquote, list, hr)
    const paraLines = []
    while (i < lines.length) {
      const cur = lines[i]
      const curTrim = cur.trim()
      if (
        !curTrim ||
        /^#{1,4}\s+/.test(curTrim) ||
        /^```/.test(curTrim) ||
        /^:::/.test(curTrim) ||
        curTrim.startsWith('>') ||
        /^[-*]\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        /^(?:---|\*\*\*|___)\s*$/.test(curTrim) ||
        (curTrim.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break
      }
      paraLines.push(curTrim)
      i++
    }
    const paraText = paraLines.join(' ')
    currentSectionText.push(paraText.replace(/<[^>]+>/g, ''))
    html.push(`<p>${formatInline(paraText)}</p>`)
  }

  pushSection()
  return { title, html: html.join('\n'), toc, sections }
}

function renderTopbar(siteRoot, activeNav) {
  return `<header class="topbar">
  <div class="topbar-inner">
    <div class="topbar-left">
      ${activeNav === 'docs' ? '<button type="button" id="mobileMenuBtn" class="icon-btn mobile-menu-btn" aria-label="展开文档目录" aria-expanded="false">☰</button>' : ''}
      <a class="brand-link" href="${siteRoot}">
        <img src="${siteRoot}assets/icon.png" alt="MoonBeam 图标" />
        <span>MoonBeam 月光</span>
      </a>
    </div>
    <button type="button" id="searchOpenBtn" class="search-trigger" aria-label="搜索文档">
      <span class="search-trigger-left">搜索文档</span>
      <kbd class="search-trigger-key">Ctrl K</kbd>
    </button>
    <div class="topbar-right">
      <nav class="topbar-nav" aria-label="主导航">
        <a href="${siteRoot}docs/" class="${activeNav === 'docs' ? 'active' : ''}">使用文档</a>
        <a href="https://github.com/yelle233/MoonBeam/releases" target="_blank" rel="noopener noreferrer">下载</a>
      </nav>
      <button type="button" id="themeToggle" class="theme-icon-btn" title="深色模式" aria-label="深色模式">
        <svg class="icon-moon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
        <svg class="icon-sun" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" /><path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" /><path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
        </svg>
      </button>
      <a
        class="github-star-btn"
        href="https://github.com/yelle233/MoonBeam"
        target="_blank"
        rel="noopener noreferrer"
        title="在 GitHub 上为 MoonBeam 点 Star"
        aria-label="在 GitHub 上为 MoonBeam 点 Star"
      >
        <span class="github-star-main">
          <svg class="github-star-octo" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55 0-.27-.01-1.17-.02-2.12-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.75.4-1.25.72-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.04 0 0 .96-.31 3.15 1.18a10.95 10.95 0 0 1 5.74 0c2.19-1.49 3.15-1.18 3.15-1.18.62 1.58.23 2.75.11 3.04.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.25 5.67.41.35.77 1.04.77 2.1 0 1.52-.01 2.74-.01 3.11 0 .3.21.67.8.55A11.52 11.52 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" /></svg>
          <span class="github-star-label">Star</span>
        </span>
        <span class="github-star-count-wrap" aria-hidden="true">
          <svg class="github-star-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" /></svg>
          <span class="github-star-count" data-star-count></span>
        </span>
      </a>
    </div>
  </div>
</header>`
}

function renderSearchModal() {
  return `<div id="searchModal" class="modal-backdrop" role="dialog" aria-modal="true" aria-label="站内文档搜索">
  <div class="search-dialog">
    <div class="search-input-row">
      <span>🔍</span>
      <input id="searchInput" class="search-input" type="search" placeholder="搜索文档" autocomplete="off" />
      <button type="button" id="searchCloseBtn" class="icon-btn">Esc</button>
    </div>
    <div id="searchResults" class="search-results"></div>
  </div>
</div>`
}

function renderFooter(siteRoot) {
  return `<footer class="site-footer">
  <div class="site-footer-inner">
    <span>© 2026 MoonBeam · MIT License</span>
    <span>
      <a href="${siteRoot}docs/">文档总览</a> ·
      <a href="https://github.com/yelle233/MoonBeam" target="_blank" rel="noopener noreferrer">GitHub 仓库</a> ·
      <a href="https://github.com/yelle233/MoonBeam/issues" target="_blank" rel="noopener noreferrer">问题反馈</a>
    </span>
  </div>
</footer>`
}

function renderSidebar(activeSlug) {
  const groups = new Map()
  for (const ch of CHAPTERS) {
    if (!groups.has(ch.category)) groups.set(ch.category, [])
    groups.get(ch.category).push(ch)
  }
  const overviewHtml = `<section class="sidebar-group">
  <div class="sidebar-group-static">开始</div>
  <div class="sidebar-group-items">
    <a class="sidebar-link ${activeSlug === 'index' ? 'active' : ''}" href="./">概览</a>
  </div>
</section>`

  const parts = [overviewHtml]
  for (const [category, list] of groups.entries()) {
    const itemsHtml = list
      .map(
        (item) =>
          `<a class="sidebar-link ${activeSlug === item.slug ? 'active' : ''}" href="./${item.slug}">${escapeHtml(item.title)}</a>`
      )
      .join('\n')
    parts.push(`<section class="sidebar-group">
  <button type="button" class="sidebar-group-btn" aria-expanded="true">
    <span>${escapeHtml(category)}</span>
    <span class="sidebar-chevron" aria-hidden="true">▾</span>
  </button>
  <div class="sidebar-group-items">
    ${itemsHtml}
  </div>
</section>`)
  }
  return parts.join('\n')
}

function wrapDocPage({ title, description, activeSlug, category, num, bodyHtml, toc, prev, next }) {
  const canonicalPath = activeSlug === 'index' ? '/docs/' : `/docs/${activeSlug}`
  const tocHtml = toc.length
    ? `<aside class="docs-toc" aria-label="本页目录">
        <div class="toc-title">本页目录</div>
        <ul class="toc-list">
          ${toc
            .map(
              (item) =>
                `<li class="toc-item toc-h${item.level}"><a href="#${item.id}">${escapeHtml(item.title)}</a></li>`
            )
            .join('\n')}
        </ul>
      </aside>`
    : '<aside class="docs-toc"></aside>'

  const pagerHtml =
    prev || next
      ? `<nav class="pager" aria-label="章节翻页">
          ${
            prev
              ? `<a class="pager-link" href="./${prev.slug}"><span class="pager-label">← 上一章</span><span class="pager-title">${prev.num} · ${escapeHtml(prev.title)}</span></a>`
              : '<span></span>'
          }
          ${
            next
              ? `<a class="pager-link pager-next" href="./${next.slug}"><span class="pager-label">下一章 →</span><span class="pager-title">${next.num} · ${escapeHtml(next.title)}</span></a>`
              : ''
          }
        </nav>`
      : ''

  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="site-root" content="../" />
    <meta name="description" content="${escapeHtml(description)}" />
    <title>${escapeHtml(title)} — MoonBeam 月光使用文档</title>
    <link rel="canonical" href="${SITE_ORIGIN}${canonicalPath}" />
    <link rel="icon" type="image/png" href="../assets/icon.png" />
    <link rel="stylesheet" href="../assets/site.css?v=${ASSET_VERSION}" />
  </head>
  <body>
    ${renderTopbar('../', 'docs')}
    <div id="sidebarScrim" class="sidebar-scrim"></div>
    <div class="docs-shell">
      <aside id="docsSidebar" class="docs-sidebar" aria-label="文档章节导航">
        ${renderSidebar(activeSlug)}
      </aside>
      <main class="docs-main">
        <article class="paper-article prose">
          <div class="article-meta">
            <span class="article-category">${escapeHtml(category)}</span>
            ${num ? `<span>第 ${num} 章</span>` : ''}
          </div>
          ${bodyHtml}
          ${pagerHtml}
        </article>
      </main>
      ${tocHtml}
    </div>
    ${renderFooter('../')}
    ${renderSearchModal()}
    <script src="../assets/site.js?v=${ASSET_VERSION}"></script>
  </body>
</html>
`
}

function buildDocs() {
  fs.mkdirSync(DOCS_DIR, { recursive: true })
  const searchIndex = []

  CHAPTERS.forEach((chapter, idx) => {
    const mdPath = path.join(CONTENT_DIR, chapter.file)
    const rawMd = fs.readFileSync(mdPath, 'utf8')
    const parsed = parseMarkdown(rawMd)
    const prev = idx > 0 ? CHAPTERS[idx - 1] : null
    const next = idx < CHAPTERS.length - 1 ? CHAPTERS[idx + 1] : null

    const pageHtml = wrapDocPage({
      title: parsed.title || chapter.title,
      description: chapter.summary,
      activeSlug: chapter.slug,
      category: chapter.category,
      num: chapter.num,
      bodyHtml: parsed.html,
      toc: parsed.toc,
      prev,
      next
    })
    fs.writeFileSync(path.join(DOCS_DIR, `${chapter.slug}.html`), pageHtml, 'utf8')

    // Add page overview & section entries to search index
    searchIndex.push({
      title: parsed.title || chapter.title,
      category: `${chapter.num} · ${chapter.category}`,
      section: '',
      url: `docs/${chapter.slug}`,
      summary: chapter.summary,
      text: parsed.sections.map((s) => `${s.heading} ${s.text}`).join(' ')
    })
    for (const sec of parsed.sections) {
      if (!sec.heading || !sec.text) continue
      searchIndex.push({
        title: parsed.title || chapter.title,
        category: `${chapter.num} · ${chapter.category}`,
        section: sec.heading,
        url: `docs/${chapter.slug}#${sec.id}`,
        summary: sec.text.slice(0, 120),
        text: sec.text
      })
    }
  })

  // Build docs/index.html (Documentation portal)
  const docsOverviewBody = `
    <h1>MoonBeam 文档</h1>
    <p>本地优先的 AI 精读工作空间。</p>
    <figure><img src="../assets/screenshots/03-workspace-light.png" alt="MoonBeam 精读工作区" loading="lazy" /></figure>
    <h2 id="highlights">特色</h2>
    <div class="feature-grid">
      <div class="feature-card"><div class="feature-card-title">低割裂阅读</div><p>工具按需呼出，看完即隐</p></div>
      <div class="feature-card"><div class="feature-card-title">阅读日历</div><p>自动统计每日专注时长</p></div>
      <div class="feature-card"><div class="feature-card-title">框选识图</div><p>公式与图表一拖即解</p></div>
      <div class="feature-card"><div class="feature-card-title">锚定笔记</div><p>笔记与原文双向跳转</p></div>
      <div class="feature-card"><div class="feature-card-title">开放插件</div><p>.zip 安装与社区市场</p></div>
      <div class="feature-card"><div class="feature-card-title">本地优先</div><p>数据与密钥只留本机</p></div>
    </div>
    <h2 id="chapters">章节</h2>
    <div class="grid-2" style="margin-top: 16px;">
      ${CHAPTERS.map(
        (ch) => `<a class="card card-link" href="./${ch.slug}">
          <div>
            <span class="card-tag">${escapeHtml(ch.category)}</span>
            <h3>${escapeHtml(ch.title)}</h3>
            <p>${escapeHtml(ch.summary)}</p>
          </div>
          <span class="card-more">阅读 →</span>
        </a>`
      ).join('\n')}
    </div>
  `
  fs.writeFileSync(
    path.join(DOCS_DIR, 'index.html'),
    wrapDocPage({
      title: '文档概览',
      description: 'MoonBeam 月光使用文档',
      activeSlug: 'index',
      category: '文档总览',
      num: '',
      bodyHtml: docsOverviewBody,
      toc: [
        { level: 2, id: 'highlights', title: '特色' },
        { level: 2, id: 'chapters', title: '章节' }
      ],
      prev: null,
      next: CHAPTERS[0]
    }),
    'utf8'
  )

  // Write search index
  fs.writeFileSync(SEARCH_INDEX_PATH, JSON.stringify(searchIndex, null, 2), 'utf8')

  // Write .nojekyll & 404.html
  fs.writeFileSync(path.join(ROOT, '.nojekyll'), '', 'utf8')
  const notFoundHtml = `<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="site-root" content="/" />
    <title>页面未找到 — MoonBeam 月光</title>
    <link rel="icon" type="image/png" href="/assets/icon.png" />
    <link rel="stylesheet" href="/assets/site.css?v=${ASSET_VERSION}" />
  </head>
  <body>
    ${renderTopbar('/', 'home')}
    <main class="container" style="padding: 80px 24px; text-align: center;">
      <div class="card" style="max-width: 540px; margin: 0 auto; padding: 36px 28px;">
        <span class="card-tag">404</span>
        <h1 style="margin: 6px 0 12px;">页面未找到</h1>
        <p style="color: var(--text-secondary); margin-bottom: 24px;">页面不存在或已移动。</p>
        <div style="display: flex; justify-content: center; gap: 12px; flex-wrap: wrap;">
          <a class="btn-primary" href="/">返回首页</a>
          <a class="btn-secondary" href="/docs/">查看文档</a>
        </div>
      </div>
    </main>
    ${renderFooter('/')}
    ${renderSearchModal()}
    <script src="/assets/site.js?v=${ASSET_VERSION}"></script>
  </body>
</html>
`
  fs.writeFileSync(path.join(ROOT, '404.html'), notFoundHtml, 'utf8')

  console.log(`Built ${CHAPTERS.length} doc chapters, docs/index.html, 404.html, and ${searchIndex.length} search index entries.`)
}

buildDocs()
