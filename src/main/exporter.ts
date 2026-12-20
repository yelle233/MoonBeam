import fs from 'node:fs'
import path from 'node:path'
import { HIGHLIGHT_COLOR_MAP } from '../shared/highlightColors'
import type { DocumentRecord, HighlightColor, NoteRecord } from '../shared/types'

export function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'notes'
}

// Spaces and brackets end a Markdown link destination, so they are percent-encoded.
function encodeMarkdownLinkPath(relPath: string): string {
  return relPath.replace(/[\s()<>%#?"]/g, (ch) =>
    ch.charCodeAt(0) < 0x80 ? `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}` : encodeURIComponent(ch))
}

export function buildNotesMarkdown(
  doc: DocumentRecord,
  notes: NoteRecord[],
  options?: {
    imageLinkResolver?: (imagePath: string) => string
  }
): string {
  const exportedAt = new Date().toLocaleString('zh-CN', { hour12: false })
  const lines: string[] = [
    `# ${doc.title} — MoonBeam 笔记`,
    '',
    `- **文档格式**：\`${doc.format.toUpperCase()}\``,
    `- **笔记数量**：${notes.length}`,
    `- **导出时间**：${exportedAt}`,
    ''
  ]

  if (doc.outlineMd) {
    lines.push('## 全文脉络导读', '', doc.outlineMd.trim(), '')
  }

  lines.push('## 阅读摘录与思考', '')

  if (notes.length === 0) {
    lines.push('_暂无笔记。_')
    return lines.join('\n')
  }

  const ordered = [...notes].sort((a, b) => a.createdAt - b.createdAt)
  ordered.forEach((note, idx) => {
    const timeStr = new Date(note.createdAt).toLocaleString('zh-CN', { hour12: false })
    const colorLabel =
      HIGHLIGHT_COLOR_MAP[note.highlightColor as HighlightColor]?.label ?? note.highlightColor
    const locParts: string[] = []
    if (note.anchor?.kind === 'pdf') {
      locParts.push(`第 ${note.anchor.pageNumber} 页`)
    } else if (note.anchor?.kind === 'comic') {
      locParts.push(`第 ${note.anchor.pageNumber} 页 · 漫画批注`)
    }
    locParts.push(colorLabel)
    locParts.push(timeStr)

    lines.push(`### ${idx + 1}. ${locParts.join(' · ')}`, '')

    if (note.quoteText) {
      const quoted = note.quoteText
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join('\n')
      lines.push(quoted, '')
    }

    if (note.imagePath) {
      const link = options?.imageLinkResolver
        ? options.imageLinkResolver(note.imagePath)
        : note.imagePath.replace(/\\/g, '/')
      lines.push(`![公式/图表截图](${link})`, '')
    }

    if (note.contentMd.trim()) {
      lines.push(note.contentMd.trim(), '')
    }

    lines.push('---', '')
  })

  return lines.join('\n')
}

export function writeNotesExportFile(
  targetMdPath: string,
  rootDir: string,
  doc: DocumentRecord,
  notes: NoteRecord[]
): void {
  const targetDir = path.dirname(targetMdPath)
  fs.mkdirSync(targetDir, { recursive: true })

  const assetsFolderName = `${path.basename(targetMdPath, path.extname(targetMdPath))}_assets`
  const markdown = buildNotesMarkdown(doc, notes, {
    imageLinkResolver: (relImagePath) => {
      const srcAbs = path.resolve(rootDir, relImagePath)
      if (!fs.existsSync(srcAbs)) return relImagePath
      const assetsDir = path.join(targetDir, assetsFolderName)
      fs.mkdirSync(assetsDir, { recursive: true })
      const fileName = path.basename(srcAbs)
      fs.copyFileSync(srcAbs, path.join(assetsDir, fileName))
      return encodeMarkdownLinkPath(`./${assetsFolderName}/${fileName}`)
    }
  })

  fs.writeFileSync(targetMdPath, markdown, 'utf8')
}
