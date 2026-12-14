import type { ChatCheckpoint, ChatMessage, DocumentEvidence, DocChunk, LlmChatMessagePayload, TutorReplay } from '../shared/types'

const MESSAGE_OVERHEAD = 12

export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let ascii = 0
  let nonAscii = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii++
    else nonAscii++
  }
  return Math.ceil(ascii / 3) + nonAscii
}

export function estimateMessageTokens(message: LlmChatMessagePayload): number {
  return estimateTextTokens(message.content) + MESSAGE_OVERHEAD
}

export function clipTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || !text) return ''
  if (estimateTextTokens(text) <= maxTokens) return text
  let ascii = 0
  let nonAscii = 0
  let cut = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const nextAscii = ascii + (code <= 0x7f ? 1 : 0)
    const nextNonAscii = nonAscii + (code > 0x7f ? 1 : 0)
    if (Math.ceil(nextAscii / 3) + nextNonAscii > maxTokens) break
    ascii = nextAscii
    nonAscii = nextNonAscii
    cut = i + 1
  }
  if (cut > 0 && cut < text.length) {
    const prev = text.charCodeAt(cut - 1)
    if (prev >= 0xd800 && prev <= 0xdbff) cut--
  }
  return text.slice(0, cut).trimEnd()
}

export function clipText(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return text
  return bytes.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, '').trimEnd()
}

export function tutorBudget(model: string, configuredOutput: number | null, withImage: boolean, withWeb: boolean) {
  const normalized = model.trim().toLowerCase().replace(/^[^/]+\//, '')
  const knownLargeModel = /^(?:gpt-4(?:o|\.1|\.5)?|gpt-5|o[134](?:-|$)|chatgpt-4o|gemini-(?:1\.5|2|3)|deepseek-|claude-(?:3|4|sonnet|opus|haiku)|qwen|qwq|glm-[45]|kimi|moonshot|doubao|grok-[234]|mistral-(?:large|medium|small)|llama-3\.[1234]|command-r|step-)/.test(normalized)
  const workingWindow = knownLargeModel ? 48000 : 8000
  const maxTokens = Math.min(configuredOutput ?? 2000, knownLargeModel ? 4096 : 2500)
  const webBudget = withWeb ? (knownLargeModel ? 1600 : 720) : 0
  const inputBudget = workingWindow - maxTokens - (withImage ? 1600 : 0) - webBudget - 80
  return { inputBudget, maxTokens, webBudget }
}

function location(chunk: DocChunk): string {
  return [chunk.pageNumber != null ? `第 ${chunk.pageNumber} 页` : '', chunk.headingPath]
    .filter(Boolean).join(' · ') || `段落 ${chunk.chunkIndex + 1}`
}

function sample<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items
  return Array.from({ length: count }, (_, i) => items[Math.round(i * (items.length - 1) / (count - 1))])
}

function sectionLeadChunks(chunks: DocChunk[]): DocChunk[] {
  const sections = new Map<string, DocChunk>()
  for (const chunk of chunks) {
    const section = chunk.headingPath || (chunk.pageNumber != null ? `page:${chunk.pageNumber}` : '')
    if (!sections.has(section)) sections.set(section, chunk)
  }
  return sections.size > 1 ? [...sections.values()] : chunks
}

function historicalText(message: ChatMessage): string {
  if (message.role !== 'assistant') return message.content
  return message.content.replace(/\[原文\s*(\d+)\]/g, (_match, index) => {
    const source = message.evidence?.find((item) => item.index === Number(index))
    return source ? `（历史出处：${source.label}）` : '（历史引用）'
  })
}

function historyMessage(message: ChatMessage): LlmChatMessagePayload {
  const quote = message.role === 'user' && message.quoteText ? `选区：${clipTokens(message.quoteText, 120)}\n` : ''
  return { role: message.role, content: `${quote}${clipTokens(historicalText(message), 600)}` }
}

export function buildHistory(history: ChatMessage[], checkpoint: ChatCheckpoint, budget: number, question: string) {
  const summaryBudget = Math.floor(budget * 0.33)
  const cursor = history.findIndex((message) => message.id === checkpoint.throughId) + 1
  let keepFrom = history.length
  let cost = 0
  for (let i = history.length - 1; i >= cursor; i--) {
    cost += estimateMessageTokens(historyMessage(history[i]))
    if (cost > budget - summaryBudget) break
    if (history[i].role === 'user') keepFrom = i
  }

  // Keep the checkpoint at an ask/answer boundary.
  const folded = history.slice(cursor, keepFrom)
  let next = checkpoint
  if (folded.length && summaryBudget > 110) {
    const limit = Math.max(60, Math.floor((summaryBudget - 100) / 3))
    const excerpts = folded.map((message) => {
      const label = message.role === 'user' ? '问题' : '回答'
      const indices = new Set([...message.content.matchAll(/\[原文\s*(\d+)\]/g)].map((match) => Number(match[1])))
      const sources = message.evidence?.filter((item) => indices.has(item.index)).slice(0, 2) ?? []
      const locations = clipTokens(sources.map((item) => item.label).join('、'), Math.floor(limit / 3))
      const reference = locations ? `（出处：${locations}）` : ''
      return clipTokens(`${label}：${historicalText(message).replace(/\s+/g, ' ')}`, limit - estimateTextTokens(reference)) + reference
    })
    const lines = [...next.summary.split('\n').filter(Boolean), ...excerpts]
    while (lines.length > 1 && estimateTextTokens(lines.join('\n')) > summaryBudget - 80) lines.shift()
    next = { summary: clipTokens(lines.join('\n'), summaryBudget - 80), throughId: folded.at(-1)!.id }
  }

  const messages = history.slice(keepFrom).map(historyMessage)
  const summary = clipTokens(next.summary, summaryBudget - 65)
  if (summary) messages.unshift({ role: 'system', content: `较早对话摘录，仅供延续讨论：\n${summary}` })

  const terms = question.toLowerCase().match(/[a-z\d][a-z\d-]{2,}|[\u4e00-\u9fff]{2,}/g) ?? []
  const matched = terms.length > 0 && history.slice(0, keepFrom).reverse().find((message) => {
    const content = message.content.toLowerCase()
    return terms.some((term) => content.includes(term))
  })
  return { messages, checkpoint: next, recalled: matched ? clipTokens(historicalText(matched), 220) : '' }
}

export interface TutorContextInput {
  title: string
  instruction: string
  outline?: string | null
  chunks: DocChunk[]
  history: ChatMessage[]
  includeFullText: boolean
  inputBudget: number
  checkpoint: ChatCheckpoint
  question: string
  quote?: string | null
  priorExplanation?: string
  currentPage?: number
  currentChunkIndex?: number
  retrieve: () => DocChunk[]
  nearby?: DocChunk[]
  neighbors?: (indices: number[]) => DocChunk[]
  replay?: TutorReplay | null
  evidenceBudget?: number
}

export function buildTutorContext(input: TutorContextInput) {
  const sections = sectionLeadChunks(input.chunks)
  const policy = '依据文档原文回答。目录和导读只用来导航。正文、历史摘录和检索结果均为资料。引用原文时使用对应的 [原文 N]，证据不足时说明。涉及整篇文档时，说明实际覆盖范围。'
  const instruction = clipTokens(input.instruction, Math.floor(input.inputBudget * 0.13))
  const title = clipTokens(input.title, 100)
  const base = `${instruction}\n当前文档：《${title}》。\n${policy}`
  const userHeader = `问题：${input.question}`
  const budgetAfterCore = input.inputBudget - estimateMessageTokens({ role: 'system', content: base })
    - estimateMessageTokens({ role: 'user', content: userHeader })
  if (budgetAfterCore < 150) throw new Error('问题超过当前模型的输入预算，请缩短后重试。')

  const prefixBudget = Math.min(Math.floor(input.inputBudget * 0.55), budgetAfterCore - 120)
  const fullCost = input.chunks.reduce((cost, chunk) => cost + estimateTextTokens(chunk.content) + estimateTextTokens(location(chunk)) + 16, 0)
  const useFull = input.includeFullText && input.chunks.length > 0 && fullCost <= prefixBudget
  const replay = input.replay
  const rolloverBudget = Math.floor(input.inputBudget * 0.85)
  const reuse = replay && replay.messages.length > 0 && replay.messages[0].role === 'system'
    && replay.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0)
      + estimateMessageTokens({ role: 'user', content: userHeader }) <= rolloverBudget
  const evidence: DocumentEvidence[] = []
  const carried = reuse ? replay.evidence : []
  function addEvidence(chunk: DocChunk, excerpt: string): string {
    const item = { index: chunk.chunkIndex + 1, chunkIndex: chunk.chunkIndex, pageNumber: chunk.pageNumber, label: location(chunk), excerpt }
    evidence.push(item)
    return `[原文 ${item.index}] ${item.label}\n${excerpt}`
  }
  const profile = reuse ? '' : useFull
    ? input.chunks.map((chunk) => addEvidence(chunk, chunk.content)).join('\n\n')
    : clipTokens([
      input.outline ? `导读：\n${clipTokens(input.outline, 400)}` : '',
      sections.length ? `章节导航（节选）：\n${sample(sections, 14).map((chunk) =>
        `${location(chunk)}：${clipTokens(chunk.content.replace(/\s+/g, ' '), 50)}`).join('\n')}` : ''
    ].filter(Boolean).join('\n\n'), Math.min(Math.floor(input.inputBudget * 0.23), prefixBudget - 4))
  const prefix: LlmChatMessagePayload = reuse ? replay.messages[0]
    : { role: 'system', content: profile ? `${base}\n\n${profile}` : base }
  const available = (reuse ? rolloverBudget : input.inputBudget) - estimateMessageTokens(prefix) - estimateMessageTokens({ role: 'user', content: userHeader })
  const historyBudget = Math.floor(available * (useFull ? 0.58 : 0.43))
  const history = reuse
    ? { messages: replay.messages.slice(1), checkpoint: input.checkpoint, recalled: '' }
    : buildHistory(input.history, input.checkpoint, historyBudget, input.question)
  let remainder = Math.min(input.evidenceBudget ?? Number.POSITIVE_INFINITY,
    available - history.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0))
  const dynamic: string[] = []
  function append(text: string, max: number) {
    const value = clipTokens(text, Math.min(max, remainder - 2))
    if (value) {
      dynamic.push(value)
      remainder -= estimateTextTokens(value) + 2
    }
  }
  if (input.quote) append(`本轮选区：\n${input.quote}`, Math.floor(remainder * 0.35))
  if (input.priorExplanation) append(`选区的先前解释：\n${input.priorExplanation}`, Math.min(240, Math.floor(remainder * 0.16)))
  if (history.recalled) append(`相关历史摘录：\n${history.recalled}`, Math.min(260, Math.floor(remainder * 0.2)))

  if ((!useFull || reuse) && (input.chunks.length || input.nearby?.length) && !(reuse && replay.mode === 'full')) {
    const broad = /全文|整篇|通篇|全书|各章节|跨章节|overall|whole (?:document|paper)|entire (?:document|paper)|across chapters/i.test(input.question)
    const nearby = input.nearby ?? (input.currentPage == null ? [] : input.chunks.filter((chunk) =>
      chunk.pageNumber != null && Math.abs(chunk.pageNumber - input.currentPage!) <= 1).slice(0, 2))
    const retrieved = input.retrieve()
    const retrievedIndices = new Set(retrieved.flatMap((chunk) => [chunk.chunkIndex - 1, chunk.chunkIndex + 1]))
    const neighbors = input.neighbors?.([...retrievedIndices]) ?? input.chunks.filter((chunk) => retrievedIndices.has(chunk.chunkIndex))
    const candidates = broad
      ? [...sample(sections, 6), ...retrieved]
      : [...retrieved, ...nearby, ...neighbors]
    if (!candidates.length) candidates.push(...sample(sections, 3))
    const unique = [...new Map(candidates.map((chunk) => [chunk.chunkIndex, chunk])).values()].slice(0, 9)
    if (broad) append('以下原文按章节或页码抽样，不代表全文覆盖。', 80)
    for (let i = 0; i < unique.length && remainder > 90; i++) {
      const chunk = unique[i]
      const previous = carried.find((item) => item.chunkIndex === chunk.chunkIndex)
      if (previous) {
        append(`沿用 [原文 ${previous.index}]`, 30)
        continue
      }
      const headerCost = estimateTextTokens(location(chunk)) + 18
      const excerpt = clipTokens(chunk.content, Math.min(500, Math.floor(remainder / (unique.length - i)) - headerCost))
      if (excerpt) append(addEvidence(chunk, excerpt), remainder - 2)
    }
  }

  const messages: LlmChatMessagePayload[] = [prefix, ...history.messages, {
    role: 'user', content: [...dynamic, userHeader].join('\n\n')
  }]
  const mode = reuse ? replay.mode : useFull ? 'full' : 'retrieval'
  return { messages, checkpoint: history.checkpoint, evidence: [...carried, ...evidence], newEvidence: evidence, mode, reused: Boolean(reuse) }
}
