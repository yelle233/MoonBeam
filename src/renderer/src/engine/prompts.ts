import { DEFAULT_PROMPTS } from '../../../shared/defaultPrompts'
import type {
  ChatMessage,
  CustomPrompts,
  DocChunk,
  LlmChatMessagePayload,
  TocItem
} from '../../../shared/types'

export function buildTranslateMessages(
  quote: string,
  surroundingText: string,
  customPrompts?: Partial<CustomPrompts>
): LlmChatMessagePayload[] {
  return [
    {
      role: 'system',
      content: customPrompts?.translate?.trim() || DEFAULT_PROMPTS.translate
    },
    {
      role: 'user',
      content: `语境参考：\n${surroundingText}\n\n请仅翻译以下内容（不要解释，不要重复原文）：\n"""\n${quote}\n"""`
    }
  ]
}

export function buildExplainMessages(
  docTitle: string,
  outlineMd: string | null,
  quote: string,
  surroundingParagraphs: string,
  customPrompts?: Partial<CustomPrompts>
): LlmChatMessagePayload[] {
  const outlineSection = outlineMd
    ? `\n文档全文脉络摘要：\n${outlineMd.slice(0, 1200)}\n`
    : ''
  return [
    {
      role: 'system',
      content: customPrompts?.explain?.trim() || DEFAULT_PROMPTS.explain
    },
    {
      role: 'user',
      content: `当前文档：《${docTitle}》${outlineSection}\n选中内容周边上下文：\n${surroundingParagraphs}\n\n请用简洁中文直接解释以下选中内容：\n"""\n${quote}\n"""`
    }
  ]
}

export function buildVisionFormulaMessages(
  docTitle: string,
  outlineMd: string | null,
  customQuestion?: string,
  customPrompts?: Partial<CustomPrompts>
): LlmChatMessagePayload[] {
  const outlineHint = outlineMd ? `\n全文脉络参考：${outlineMd.slice(0, 800)}` : ''
  return [
    {
      role: 'system',
      content: customPrompts?.vision?.trim() || DEFAULT_PROMPTS.vision
    },
    {
      role: 'user',
      content:
        (customQuestion?.trim() ||
          '请识别并简明解释这张截图中的核心内容。') +
        `\n（来自文档《${docTitle}》${outlineHint}）`
    }
  ]
}

export function buildVisionTranslateMessages(
  docTitle: string,
  customPrompts?: Partial<CustomPrompts>
): LlmChatMessagePayload[] {
  const translateStyle = customPrompts?.translate?.trim()
  const styleHint = translateStyle ? `\n参考翻译规范：${translateStyle}` : ''
  return [
    {
      role: 'system',
      content: `你是专业图文翻译引擎。仅识别截图中的文字或公式并直接输出译文（外文译为简体中文，中文译为英文；公式保留标准 LaTeX）。严禁附加任何解释、注释、寒暄或照抄未翻译的原文。${styleHint}`
    },
    {
      role: 'user',
      content: `请仅识别并翻译这张来自《${docTitle}》的截图内容（不要解释，不要重复原文）。`
    }
  ]
}

export function buildSinglePassOutlineMessages(
  docTitle: string,
  toc: TocItem[],
  chunks: DocChunk[],
  customPrompts?: Partial<CustomPrompts>
): LlmChatMessagePayload[] {
  const tocText =
    toc.length > 0
      ? toc.map((t) => `${'  '.repeat(Math.max(0, t.level - 1))}- ${t.title}`).join('\n')
      : '（无显式目录）'
  const excerpt = chunks
    .map((c) => {
      const prefix = c.pageNumber ? `[P${c.pageNumber}] ` : c.headingPath ? `[${c.headingPath}] ` : ''
      return `${prefix}${c.content}`
    })
    .join('\n\n')
    .slice(0, 14000)

  return [
    {
      role: 'system',
      content: customPrompts?.outline?.trim() || DEFAULT_PROMPTS.outline
    },
    {
      role: 'user',
      content: `文档标题：《${docTitle}》\n\n目录结构：\n${tocText}\n\n文档内容节选：\n${excerpt}`
    }
  ]
}

export function buildMapOutlineSegmentMessages(
  docTitle: string,
  partIndex: number,
  totalParts: number,
  segmentText: string
): LlmChatMessagePayload[] {
  return [
    {
      role: 'system',
      content:
        '请将以下长文档片段压缩为结构化要点摘要（保留关键论点、方法名称、核心结论与章节关系），控制在 200 字以内。'
    },
    {
      role: 'user',
      content: `《${docTitle}》第 ${partIndex}/${totalParts} 部分内容：\n\n${segmentText.slice(0, 9000)}`
    }
  ]
}

export function buildReduceOutlineMessages(
  docTitle: string,
  toc: TocItem[],
  segmentSummaries: string[],
  customPrompts?: Partial<CustomPrompts>
): LlmChatMessagePayload[] {
  const tocText =
    toc.length > 0
      ? toc.map((t) => `${'  '.repeat(Math.max(0, t.level - 1))}- ${t.title}`).join('\n')
      : '（无显式目录）'
  const merged = segmentSummaries
    .map((s, idx) => `### 片段 ${idx + 1} 摘要\n${s}`)
    .join('\n\n')

  return [
    {
      role: 'system',
      content: customPrompts?.outline?.trim() || DEFAULT_PROMPTS.outline
    },
    {
      role: 'user',
      content: `文档标题：《${docTitle}》\n目录：\n${tocText}\n\n分段摘要汇总：\n${merged}`
    }
  ]
}

export function buildPopoverFollowupMessages(params: {
  docTitle: string
  outlineMd: string | null
  quote: string
  surroundingText: string
  hasImage: boolean
  retrievedChunks: DocChunk[]
  turns: Array<{ role: 'user' | 'assistant'; content: string }>
  userQuestion: string
  customPrompts?: Partial<CustomPrompts>
}): LlmChatMessagePayload[] {
  const {
    docTitle,
    outlineMd,
    quote,
    surroundingText,
    hasImage,
    retrievedChunks,
    turns,
    userQuestion,
    customPrompts
  } = params

  const baseSystem = customPrompts?.ask?.trim() || DEFAULT_PROMPTS.ask
  const systemParts: string[] = [
    `${baseSystem}\n当前正在阅读：《${docTitle}》。回答尽量简明扼要、直击问题。`
  ]

  if (outlineMd) {
    systemParts.push(`\n【文档导读】\n${outlineMd.slice(0, 1000)}`)
  }

  if (quote || surroundingText) {
    systemParts.push(
      `\n【当前选区与上下文】\n${quote ? `选中内容：“${quote}”\n` : ''}${surroundingText ? `周边语境：${surroundingText.slice(0, 1200)}` : ''}`
    )
  }

  if (hasImage) {
    systemParts.push('\n【附带截图】用户已框选局部截图，请结合图像回答。')
  }

  if (retrievedChunks.length > 0) {
    const chunkBlock = retrievedChunks
      .map((c, idx) => {
        const loc = c.pageNumber
          ? `第 ${c.pageNumber} 页`
          : c.headingPath || `片段 ${c.chunkIndex + 1}`
        return `[参考片段 ${idx + 1} · ${loc}]\n${c.content.slice(0, 600)}`
      })
      .join('\n\n')
    systemParts.push(`\n【相关原文片段】\n${chunkBlock}`)
  }

  const messages: LlmChatMessagePayload[] = [
    { role: 'system', content: systemParts.join('\n') }
  ]

  for (const t of turns.slice(-8)) {
    messages.push({ role: t.role, content: t.content })
  }

  messages.push({ role: 'user', content: userQuestion })
  return messages
}

export const FULL_TEXT_CONTEXT_CHAR_LIMIT = 48000

function formatChunkPrefix(c: DocChunk): string {
  return c.pageNumber ? `[P${c.pageNumber}] ` : c.headingPath ? `[${c.headingPath}] ` : ''
}

export function getFormattedFullTextLength(allChunks: DocChunk[]): number {
  if (allChunks.length === 0) return 0
  return allChunks.reduce(
    (acc, c, idx) => acc + formatChunkPrefix(c).length + c.content.length + (idx > 0 ? 2 : 0),
    0
  )
}

function formatTocSection(toc?: TocItem[]): string | null {
  if (!toc || toc.length === 0) return null
  const tocText = toc
    .slice(0, 60)
    .map(
      (t) =>
        `${'  '.repeat(Math.max(0, t.level - 1))}- ${t.title}${t.pageNumber ? ` (P${t.pageNumber})` : ''}`
    )
    .join('\n')
    .slice(0, 1500)
  return tocText ? `【文档目录】\n${tocText}` : null
}

function collectNearbyChunks(
  allChunks: DocChunk[],
  currentPage?: number,
  maxChars = 4000
): string {
  if (allChunks.length === 0) return ''
  let ordered = allChunks
  if (currentPage !== undefined) {
    const startIdx = allChunks.findIndex((c) => c.pageNumber === currentPage)
    if (startIdx >= 0) {
      const before = allChunks.slice(Math.max(0, startIdx - 1), startIdx)
      const after = allChunks.slice(startIdx, Math.min(allChunks.length, startIdx + 5))
      ordered = [...before, ...after]
    }
  }
  const parts: string[] = []
  let len = 0
  for (const c of ordered) {
    const piece = `${formatChunkPrefix(c)}${c.content}`
    if (len > 0 && len + piece.length > maxChars) break
    parts.push(piece.slice(0, maxChars - len))
    len += piece.length + 2
    if (len >= maxChars) break
  }
  return parts.join('\n\n')
}

function formatRetrievedSection(retrievedChunks: DocChunk[], perChunkLimit: number): string | null {
  if (retrievedChunks.length === 0) return null
  const chunkBlock = retrievedChunks
    .slice(0, 5)
    .map((c, idx) => {
      const loc = c.pageNumber
        ? `第 ${c.pageNumber} 页`
        : c.headingPath || `片段 ${c.chunkIndex + 1}`
      return `[参考片段 ${idx + 1} · ${loc}]\n${c.content.slice(0, perChunkLimit)}`
    })
    .join('\n\n')
  return `【本地全文检索召回的相关原文】\n${chunkBlock}`
}

export function buildDocumentContextForTutor(params: {
  toc?: TocItem[]
  allChunks?: DocChunk[]
  retrievedChunks: DocChunk[]
  outlineMd: string | null
  currentPage?: number
  includeFullText?: boolean
  maxFullTextChars?: number
}): { mode: 'full' | 'degraded' | 'retrieval'; sections: string[]; totalChars: number } {
  const {
    toc,
    allChunks = [],
    retrievedChunks,
    outlineMd,
    currentPage,
    includeFullText = true,
    maxFullTextChars = FULL_TEXT_CONTEXT_CHAR_LIMIT
  } = params

  const fullBody = allChunks.map((c) => `${formatChunkPrefix(c)}${c.content}`).join('\n\n')
  const totalChars = fullBody.length
  const sections: string[] = []
  const tocSection = formatTocSection(toc)
  if (tocSection) sections.push(tocSection)

  if (includeFullText && allChunks.length > 0 && totalChars <= maxFullTextChars) {
    sections.push(`【文档全文】\n${fullBody}`)
    return { mode: 'full', sections, totalChars }
  }

  if (includeFullText && allChunks.length > 0 && totalChars > maxFullTextChars) {
    if (outlineMd) {
      sections.push(`【文档脉络摘要】\n${outlineMd.slice(0, 2000)}`)
    }
    const nearby = collectNearbyChunks(allChunks, currentPage, 4000)
    if (nearby) {
      sections.push(`【当前阅读周边正文】\n${nearby}`)
    }
    const retrieved = formatRetrievedSection(retrievedChunks, 900)
    if (retrieved) sections.push(retrieved)
    return { mode: 'degraded', sections, totalChars }
  }

  if (outlineMd) {
    sections.push(`【文档脉络摘要】\n${outlineMd.slice(0, 1400)}`)
  }
  const retrieved = formatRetrievedSection(retrievedChunks, 800)
  if (retrieved) {
    sections.push(retrieved)
  } else if (!outlineMd && allChunks.length > 0) {
    const fallback = collectNearbyChunks(allChunks, currentPage, 3600)
    if (fallback) {
      sections.push(`【文档节选参考】\n${fallback}`)
    }
  }
  return { mode: 'retrieval', sections, totalChars }
}

export function buildTutorMessages(params: {
  docTitle: string
  outlineMd: string | null
  toc?: TocItem[]
  allChunks?: DocChunk[]
  currentPage?: number
  includeFullText?: boolean
  attachedQuote?: string | null
  hasImage?: boolean
  retrievedChunks: DocChunk[]
  history: ChatMessage[]
  userQuestion: string
  customPrompts?: Partial<CustomPrompts>
}): LlmChatMessagePayload[] {
  const {
    docTitle,
    outlineMd,
    toc,
    allChunks,
    currentPage,
    includeFullText,
    attachedQuote,
    hasImage,
    retrievedChunks,
    history,
    userQuestion,
    customPrompts
  } = params

  const baseSystem = customPrompts?.ask?.trim() || DEFAULT_PROMPTS.ask
  const systemParts: string[] = [
    `${baseSystem}\n当前文档：《${docTitle}》。`
  ]

  const docContext = buildDocumentContextForTutor({
    toc,
    allChunks,
    retrievedChunks,
    outlineMd,
    currentPage,
    includeFullText
  })
  for (const sec of docContext.sections) {
    systemParts.push(`\n${sec}`)
  }

  const messages: LlmChatMessagePayload[] = [
    { role: 'system', content: systemParts.join('\n') }
  ]

  const recentHistory = history.slice(-10)
  for (const msg of recentHistory) {
    const quotePrefix = msg.quoteText ? `（针对选区：“${msg.quoteText.slice(0, 180)}”）\n` : ''
    messages.push({
      role: msg.role,
      content: `${quotePrefix}${msg.content}`
    })
  }

  const userParts: string[] = []
  if (attachedQuote) {
    userParts.push(`【当前划词/选区上下文】\n"""\n${attachedQuote}\n"""`)
  }
  if (hasImage) {
    userParts.push('【附带框选截图】请结合图片内容作答。')
  }
  userParts.push(userQuestion)

  messages.push({
    role: 'user',
    content: userParts.join('\n\n')
  })

  return messages
}
