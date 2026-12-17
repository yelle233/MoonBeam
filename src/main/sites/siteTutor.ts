import { createHash } from 'node:crypto'
import type {
  ChatMessage,
  ChatSession,
  DocChunk,
  DocumentEvidence,
  LlmChatMessagePayload,
  LlmStreamEvent,
  TutorRequest
} from '../../shared/types'
import type { LibraryDatabase } from '../db'
import type { LlmGateway } from '../llm'
import {
  buildHistory,
  clipText,
  clipTokens,
  estimateMessageTokens,
  estimateTextTokens,
  type TutorContextInput
} from '../tutorContext'

export interface SiteTutorInput {
  title: string
  revision: number
  activeDocId: string
  activeDocTitle: string
  breadcrumb: string[]
  neighbors: { previous?: string | null; next?: string | null }
  currentPageChunks: DocChunk[]
  allowCurrentPageFullText: boolean
  tocOverview?: string[]
  matchedPages?: Array<{ title: string; breadcrumb: string }>
  siteRetrieve: () => Array<DocChunk & { docTitle: string }>
  docNeighbors: (docId: string, indices: number[]) => Array<DocChunk & { docTitle: string }>
}

export function buildSiteTutorContext(input: TutorContextInput, site: SiteTutorInput) {
  const instruction = clipTokens(input.instruction, Math.floor(input.inputBudget * 0.13))
  const siteTitle = clipTokens(site.title, 80)
  const pageTitle = clipTokens(site.activeDocTitle, 80)
  const navLines = [
    site.breadcrumb.length ? `目录路径：${clipTokens(site.breadcrumb.join(' > '), 120)}` : '',
    site.neighbors.previous ? `上一页：${clipTokens(site.neighbors.previous, 60)}` : '',
    site.neighbors.next ? `下一页：${clipTokens(site.neighbors.next, 60)}` : '',
    site.tocOverview?.length ? `站点一级目录：${clipTokens(site.tocOverview.join(' / '), 140)}` : '',
    site.matchedPages?.length
      ? `目录标题匹配页面：${clipTokens(site.matchedPages.map((p) => p.breadcrumb).join('；'), 180)}`
      : ''
  ].filter(Boolean).join('\n')
  const policy = '依据文档站原文回答。目录路径和上下页只用来导航。正文、历史摘录和站内检索结果均为资料。引用原文时统一使用对应的 [原文 N]（按本轮编号从 1 开始），证据不足时说明。涉及跨页内容时明确指出页面名称与实际覆盖范围。'
  const base = [
    instruction,
    `当前文档站：《${siteTitle}》，当前页：《${pageTitle}》。`,
    navLines,
    policy
  ].filter(Boolean).join('\n')
  const userHeader = `问题：${input.question}`
  const budgetAfterCore = input.inputBudget - estimateMessageTokens({ role: 'system', content: base })
    - estimateMessageTokens({ role: 'user', content: userHeader })
  if (budgetAfterCore < 150) throw new Error('问题超过当前模型的输入预算，请缩短后重试。')

  const prefix: LlmChatMessagePayload = { role: 'system', content: base }
  const available = input.inputBudget - estimateMessageTokens(prefix) - estimateMessageTokens({ role: 'user', content: userHeader })
  const historyBudget = Math.floor(available * 0.40)
  const history = buildHistory(input.history, input.checkpoint, historyBudget, input.question)
  let remainder = Math.min(
    input.evidenceBudget ?? Number.POSITIVE_INFINITY,
    available - history.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0)
  )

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

  const evidence: DocumentEvidence[] = []
  const newEvidence: DocumentEvidence[] = []
  const usedKeys = new Set<string>()
  let nextIndex = 1

  const chunkKey = (chunk: { docId: string; chunkIndex: number }) => `${chunk.docId}:${chunk.chunkIndex}`
  const formatLabel = (docTitle: string, headingPath: string | null) =>
    headingPath ? `${docTitle} · ${headingPath}` : docTitle

  function addEvidence(chunk: DocChunk & { docTitle?: string }, excerpt: string, recalled: boolean): string {
    const key = chunkKey(chunk)
    if (usedKeys.has(key)) return ''
    usedKeys.add(key)
    const docTitle = chunk.docTitle ?? site.activeDocTitle
    const label = formatLabel(docTitle, chunk.headingPath)
    const item: DocumentEvidence = {
      index: nextIndex++,
      chunkIndex: chunk.chunkIndex,
      pageNumber: chunk.pageNumber ?? null,
      label,
      excerpt,
      docId: chunk.docId,
      docTitle,
      headingPath: chunk.headingPath ?? null,
      siteRevision: site.revision
    }
    evidence.push(item)
    if (recalled) newEvidence.push(item)
    return `[原文 ${item.index}] ${item.label}\n${excerpt}`
  }

  const nearby = (input.nearby ?? []).map((chunk) => ({ ...chunk, docTitle: site.activeDocTitle }))
  const retrieved = site.siteRetrieve()
  const neighborIndicesByDoc = new Map<string, Set<number>>()
  for (const hit of retrieved) {
    let set = neighborIndicesByDoc.get(hit.docId)
    if (!set) {
      set = new Set<number>()
      neighborIndicesByDoc.set(hit.docId, set)
    }
    set.add(hit.chunkIndex - 1)
    set.add(hit.chunkIndex + 1)
  }
  const sameDocNeighbors: Array<DocChunk & { docTitle: string }> = []
  for (const [docId, indices] of neighborIndicesByDoc) {
    for (const neighbor of site.docNeighbors(docId, [...indices])) {
      if (neighbor.docId === docId) sameDocNeighbors.push(neighbor)
    }
  }

  const retrievalPoolMap = new Map<string, DocChunk & { docTitle: string }>()
  for (const chunk of [...nearby, ...retrieved, ...sameDocNeighbors]) {
    const key = chunkKey(chunk)
    if (!retrievalPoolMap.has(key)) retrievalPoolMap.set(key, chunk)
  }
  const retrievalPool = [...retrievalPoolMap.values()]
  const retrievalKeys = new Set(retrievalPool.map(chunkKey))

  if (input.includeFullText && site.allowCurrentPageFullText && site.currentPageChunks.length > 0 && remainder > 90) {
    const unaddedCrossPage = retrievalPool.filter((chunk) => chunk.docId !== site.activeDocId)
    const retrievalReserve = unaddedCrossPage.length > 0
      ? Math.min(
        Math.floor(remainder * 0.45),
        unaddedCrossPage.slice(0, 8).reduce((sum, chunk) => sum + Math.min(500, estimateTextTokens(chunk.content)) + 28, 0)
      )
      : 0

    const sortedPageChunks = [...site.currentPageChunks].sort((a, b) => a.chunkIndex - b.chunkIndex)
    let centerPos = 0
    if (input.currentChunkIndex != null) {
      let bestDist = Number.POSITIVE_INFINITY
      for (let i = 0; i < sortedPageChunks.length; i++) {
        const dist = Math.abs(sortedPageChunks[i].chunkIndex - input.currentChunkIndex)
        if (dist < bestDist) {
          bestDist = dist
          centerPos = i
        }
      }
    }
    const outward: number[] = [centerPos]
    for (let offset = 1; outward.length < sortedPageChunks.length; offset++) {
      if (centerPos - offset >= 0) outward.push(centerPos - offset)
      if (centerPos + offset < sortedPageChunks.length) outward.push(centerPos + offset)
    }
    let pageBudget = Math.max(0, remainder - retrievalReserve - 24)
    const chosen: number[] = []
    for (const pos of outward) {
      const chunk = sortedPageChunks[pos]
      const estCost = estimateTextTokens(formatLabel(site.activeDocTitle, chunk.headingPath)) + estimateTextTokens(chunk.content) + 18
      if (estCost <= pageBudget) {
        chosen.push(pos)
        pageBudget -= estCost
      } else if (chosen.length === 0 && pageBudget > 90) {
        chosen.push(pos)
        pageBudget = 0
        break
      }
    }
    if (chosen.length < sortedPageChunks.length && remainder > 40) {
      append('当前页较长，以下围绕当前阅读位置节选部分正文，不代表当前页全部内容。', 40)
    }
    chosen.sort((a, b) => a - b)
    for (const pos of chosen) {
      if (remainder <= 90) break
      const chunk = sortedPageChunks[pos]
      const headerCost = estimateTextTokens(formatLabel(site.activeDocTitle, chunk.headingPath)) + 18
      const excerpt = clipTokens(chunk.content, Math.max(0, remainder - headerCost - 4))
      if (!excerpt) continue
      const formatted = addEvidence({ ...chunk, docTitle: site.activeDocTitle }, excerpt, retrievalKeys.has(chunkKey(chunk)))
      if (formatted) append(formatted, remainder - 2)
    }
  }

  const remainingPool = retrievalPool.filter((chunk) => !usedKeys.has(chunkKey(chunk))).slice(0, 9)
  for (let i = 0; i < remainingPool.length && remainder > 90; i++) {
    const chunk = remainingPool[i]
    const headerCost = estimateTextTokens(formatLabel(chunk.docTitle, chunk.headingPath)) + 18
    const excerpt = clipTokens(chunk.content, Math.min(500, Math.floor(remainder / (remainingPool.length - i)) - headerCost))
    if (excerpt) {
      const formatted = addEvidence(chunk, excerpt, true)
      if (formatted) append(formatted, remainder - 2)
    }
  }

  const messages: LlmChatMessagePayload[] = [
    prefix,
    ...history.messages,
    { role: 'user', content: [...dynamic, userHeader].join('\n\n') }
  ]
  return { messages, checkpoint: history.checkpoint, evidence, newEvidence, mode: 'retrieval' as const, reused: false }
}

export async function runSiteTutorTurn(params: {
  db: LibraryDatabase
  llm: LlmGateway
  session: ChatSession
  req: TutorRequest
  question: string
  query: string
  instruction: string
  history: ChatMessage[]
  activeRuntimeModel: string
  budget: { inputBudget: number; maxTokens: number; webBudget: number }
  isActive: () => boolean
  emit: (event: LlmStreamEvent) => void
  fail: (error: unknown) => void
}): Promise<void> {
  const { db, llm, session, req, question, query, instruction, history, activeRuntimeModel, budget, isActive, emit, fail } = params
  if (!req.activeDocId) throw new Error('请先打开文档站页面后再提问。')
  const activeDoc = db.getDocument(req.activeDocId)
  if (!activeDoc || activeDoc.siteId !== session.siteId) {
    throw new Error('当前页面不属于此文档站会话。')
  }
  const site = db.getDocSite(session.siteId!)
  if (!site) throw new Error('文档站不存在。')

  const breadcrumb = db.getSiteBreadcrumb(site.id, activeDoc.id)
  const navNeighbors = db.siteNeighbors(activeDoc.id)
  const tocSummary = db.getSiteTocSummary(site.id, query)
  const currentPageChunks = req.includeFullText ? db.getChunks(activeDoc.id) : []
  const nearby = req.currentChunkIndex != null
    ? db.getChunksAround(activeDoc.id, req.currentChunkIndex, 1)
    : []
  const siteHits = db.searchSiteChunks(site.id, query, 6)
  const neighborMap = new Map<string, Map<number, (typeof siteHits)[number]>>()
  for (const hit of siteHits) {
    let byIdx = neighborMap.get(hit.docId)
    if (!byIdx) {
      byIdx = new Map<number, (typeof siteHits)[number]>()
      neighborMap.set(hit.docId, byIdx)
    }
    for (const chunk of db.getChunksAround(hit.docId, hit.chunkIndex, 1)) {
      if (!byIdx.has(chunk.chunkIndex)) {
        byIdx.set(chunk.chunkIndex, { ...chunk, docTitle: hit.docTitle })
      }
    }
  }

  const { messages, checkpoint, evidence, newEvidence } = buildSiteTutorContext({
    title: activeDoc.title,
    instruction,
    chunks: [],
    history,
    includeFullText: req.includeFullText,
    inputBudget: budget.inputBudget,
    checkpoint: session.checkpoint,
    question,
    quote: req.quoteText,
    priorExplanation: req.priorExplanation,
    currentChunkIndex: req.currentChunkIndex,
    nearby,
    retrieve: () => []
  }, {
    title: site.title,
    revision: site.revision,
    activeDocId: activeDoc.id,
    activeDocTitle: activeDoc.title,
    breadcrumb,
    neighbors: {
      previous: navNeighbors.previous?.title ?? null,
      next: navNeighbors.next?.title ?? null
    },
    currentPageChunks,
    allowCurrentPageFullText: req.includeFullText && currentPageChunks.length > 0,
    tocOverview: tocSummary.topLevel,
    matchedPages: tocSummary.matchedPages,
    siteRetrieve: () => siteHits,
    docNeighbors: (docId, indices) => {
      const docMap = neighborMap.get(docId)
      if (!docMap) return []
      return [...new Set(indices)].flatMap((idx) => {
        const item = docMap.get(idx)
        return item ? [item] : []
      })
    }
  })

  const user = db.addChatMessage({
    sessionId: session.id,
    docId: activeDoc.id,
    role: 'user',
    content: question,
    quoteText: req.quoteText,
    imagePath: req.imagePath
  })
  emit({ requestId: req.requestId, type: 'chat-message', message: user })
  emit({
    requestId: req.requestId,
    type: 'status',
    status: `正在结合 ${evidence.length} 段站点原文回答…`
  })

  const sitePromptCacheKey = createHash('sha256')
    .update(JSON.stringify([site.id, site.revision, activeRuntimeModel, 'site']))
    .digest('hex')
    .slice(0, 32)
  await llm.streamChat({
    requestId: req.requestId,
    messages,
    imagePath: req.imagePath,
    enableWebSearch: req.enableWebSearch,
    searchQuery: clipText(`${site.title} ${activeDoc.title} ${question}`, 320),
    maxTokens: budget.maxTokens,
    webContextBytes: budget.webBudget,
    inputBudget: budget.inputBudget + budget.webBudget + (req.enableWebSearch ? 12 : 0),
    usageRequested: true,
    promptCacheKey: sitePromptCacheKey
  }, (event) => {
    if (!isActive()) return
    if (event.type === 'done') {
      if (!event.fullText.trim()) {
        fail('模型未返回正文，请重试。')
        return
      }
      try {
        const indices = new Set([...event.fullText.matchAll(/\[原文\s*(\d+)\]/g)].map((match) => Number(match[1])))
        const recalledSet = new Set(newEvidence)
        const persistedDocId = db.getDocument(activeDoc.id) ? activeDoc.id : null
        const answer = db.addChatMessage({
          sessionId: session.id,
          docId: persistedDocId,
          role: 'assistant',
          content: event.fullText,
          quoteText: user.quoteText,
          imagePath: user.imagePath,
          sources: event.sources,
          evidence: evidence
            .filter((item) => indices.has(item.index) || recalledSet.has(item))
            .map((item) => ({ ...item, excerpt: clipText(item.excerpt, 800) })),
          usage: event.usage ? { ...event.usage, model: activeRuntimeModel } : undefined
        }, undefined, checkpoint)
        emit({ requestId: req.requestId, type: 'chat-message', message: answer })
      } catch (error) {
        fail(error)
        return
      }
    }
    emit(event)
  })
}
