import { DEFAULT_PROMPTS } from '../../../shared/defaultPrompts'
import type {
  CustomPrompts,
  DocChunk,
  DocFormat,
  LlmChatMessagePayload,
  SiteTocSummary,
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
  customPrompts?: Partial<CustomPrompts>,
  format?: DocFormat
): Array<{ role: 'system' | 'user'; content: string }> {
  const translateStyle = customPrompts?.translate?.trim()
  if (format === 'comic') {
    const styleHint = translateStyle ? `\n附加翻译要求：${translateStyle}` : ''
    return [
      {
        role: 'system',
        content: `你是一位精通漫画汉化与台词润色的双语翻译助手。请识别截图中的所有对白气泡、旁白与拟声词，按自然阅读顺序分段译成生动、口语化的中文（如含双关或文化梗可附简短注释）。${styleHint}`
      },
      {
        role: 'user',
        content: `请识别并翻译这张来自漫画《${docTitle}》截图中的对白、旁白与文字内容：`
      }
    ]
  }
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

export const OUTLINE_SAMPLED_NOTICE = '**覆盖范围：** 文档较长，导读依据各部分的抽样段落生成，不代表全文。'

/**
 * Renders one outline segment within `maxChars`. An oversized segment is sampled evenly across
 * its chunks instead of keeping only the opening, and reports that it was truncated.
 */
export function sampleOutlineSegment(
  chunks: ReadonlyArray<{ headingPath?: string | null; content: string }>,
  maxChars = 9000
): { text: string; truncated: boolean } {
  const render = (chunk: { headingPath?: string | null; content: string }): string =>
    chunk.headingPath ? `[${chunk.headingPath}]\n${chunk.content}` : chunk.content
  const full = chunks.map(render).join('\n\n')
  if (full.length <= maxChars) return { text: full, truncated: false }
  const take = Math.max(1, Math.min(chunks.length, Math.floor(maxChars / Math.ceil(full.length / chunks.length))))
  const picked = take === 1
    ? [chunks[0]]
    : Array.from({ length: take }, (_, i) => chunks[Math.round(i * (chunks.length - 1) / (take - 1))])
  return { text: picked.map(render).join('\n\n').slice(0, maxChars), truncated: true }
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
  retrievedChunks: Array<DocChunk & { docTitle?: string }>
  turns: Array<{ role: 'user' | 'assistant'; content: string }>
  userQuestion: string
  customPrompts?: Partial<CustomPrompts>
  siteMode?: boolean
  siteToc?: SiteTocSummary | null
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
    customPrompts,
    siteMode,
    siteToc
  } = params

  const baseSystem = customPrompts?.ask?.trim() || DEFAULT_PROMPTS.ask
  const siteRule = siteMode
    ? '引用站内原文片段时请统一使用 [原文 N]（按下方编号从 1 开始），涉及其他页面时请直接给出页面名称与目录路径。'
    : ''
  const systemParts: string[] = [
    `${baseSystem}\n当前正在阅读：《${docTitle}》。回答尽量简明扼要、直击问题。${siteRule}`
  ]

  if (siteMode && siteToc?.topLevel.length) {
    systemParts.push(`\n【文档站目录】\n站点一级目录：${siteToc.topLevel.join(' / ')}`)
  }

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

  // Keep messages[0] byte-identical across follow-up turns so prefix cache stays hot;
  // attach per-turn retrieved chunks onto the final user message instead of system.
  const messages: LlmChatMessagePayload[] = [
    { role: 'system', content: systemParts.join('\n') }
  ]

  for (const t of turns.slice(-20)) {
    messages.push({ role: t.role, content: t.content })
  }

  const userContextParts: string[] = []
  if (siteMode && siteToc?.matchedPages.length) {
    userContextParts.push(
      `【目录标题相关页面】\n${siteToc.matchedPages.map((m) => m.breadcrumb).join('；')}`
    )
  }
  if (retrievedChunks.length > 0) {
    const chunkBlock = retrievedChunks
      .map((c, idx) => {
        if (siteMode) {
          const title = c.docTitle || docTitle
          const loc = c.headingPath ? `${title} · ${c.headingPath}` : title
          return `[原文 ${idx + 1}] ${loc}\n${c.content.slice(0, 600)}`
        }
        const loc = c.pageNumber
          ? `第 ${c.pageNumber} 页`
          : c.headingPath || `片段 ${c.chunkIndex + 1}`
        return `[参考片段 ${idx + 1} · ${loc}]\n${c.content.slice(0, 600)}`
      })
      .join('\n\n')
    userContextParts.push(`【${siteMode ? '站内相关原文' : '相关原文片段'}】\n${chunkBlock}`)
  }
  const finalUserContent = userContextParts.length > 0
    ? `${userContextParts.join('\n\n')}\n\n问题：${userQuestion}`
    : userQuestion

  messages.push({ role: 'user', content: finalUserContent })
  return messages
}
