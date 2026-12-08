import { createHash } from 'node:crypto'
import { DEFAULT_PROMPTS } from '../shared/defaultPrompts'
import type { LlmChatMessagePayload, LlmStreamEvent, TutorRequest } from '../shared/types'
import type { LibraryDatabase } from './db'
import type { LlmGateway } from './llm'
import type { SettingsStore } from './settings'
import { buildTutorContext, clipText, tutorBudget } from './tutorContext'

export class TutorChat {
  private readonly active = new Map<string, string>()

  constructor(
    private readonly db: LibraryDatabase,
    private readonly llm: LlmGateway,
    private readonly settings: SettingsStore
  ) {}

  abort(requestId: string): void {
    if (!this.active.delete(requestId)) return
    this.llm.abort(requestId)
  }

  abortSession(sessionId: string): void {
    for (const [requestId, activeSessionId] of this.active) {
      if (activeSessionId === sessionId) this.abort(requestId)
    }
  }

  async start(req: TutorRequest, emit: (event: LlmStreamEvent) => void): Promise<void> {
    const fail = (error: unknown) => emit({
      requestId: req.requestId,
      type: 'error',
      error: error instanceof Error ? error.message : String(error)
    })
    if (this.active.has(req.requestId) || [...this.active.values()].includes(req.sessionId)) {
      fail('此会话正在回答，请停止或等待本轮完成。')
      return
    }
    this.active.set(req.requestId, req.sessionId)
    try {
      const question = req.question.trim()
      if (!question) throw new Error('请输入问题。')
      const session = this.db.getChatSession(req.sessionId)
      if (!session || session.archivedAt != null) throw new Error('会话已归档或删除。')
      const config = this.settings.getRuntimeConfig()
      const hasImage = Boolean(req.imagePath)
      const activeRuntimeModel =
        hasImage && typeof this.settings.getVisionRuntimeConfig === 'function'
          ? this.settings.getVisionRuntimeConfig().model
          : config.model
      const budget = tutorBudget(activeRuntimeModel, config.maxTokens, hasImage, req.enableWebSearch)
      const rawHistory = this.db.getTutorHistory(session.id)
      // A canceled or failed question remains visible but is not reintroduced to the model.
      const history = rawHistory.filter((message, i) => message.role === 'assistant' || rawHistory[i + 1]?.role === 'assistant')
      let query = `${question} ${clipText(req.quoteText ?? '', 180)}`
      if (/^(?:那|这|它|刚才|继续|what about|why\??$|continue)/i.test(question)) {
        const previous = [...history].reverse().find((message) => message.role === 'user')
        if (previous) query = `${clipText(previous.content, 140)} ${query}`
      }
      const instruction = this.settings.getPublicSettings().customPrompts.ask.trim() || DEFAULT_PROMPTS.ask

      if (session.siteId != null) {
        if (!req.activeDocId) throw new Error('请先打开文档站页面后再提问。')
        const activeDoc = this.db.getDocument(req.activeDocId)
        if (!activeDoc || activeDoc.siteId !== session.siteId) {
          throw new Error('当前页面不属于此文档站会话。')
        }
        const site = this.db.getDocSite(session.siteId)
        if (!site) throw new Error('文档站不存在。')

        // Read all SQLite context synchronously before invoking the LLM stream (no long transactions).
        const breadcrumb = this.db.getSiteBreadcrumb(site.id, activeDoc.id)
        const navNeighbors = this.db.siteNeighbors(activeDoc.id)
        const tocSummary = this.db.getSiteTocSummary(site.id, query)
        const currentPageChunks = req.includeFullText ? this.db.getChunks(activeDoc.id) : []
        const nearby = req.currentChunkIndex != null
          ? this.db.getChunksAround(activeDoc.id, req.currentChunkIndex, 1)
          : []
        const siteHits = this.db.searchSiteChunks(site.id, query, 6)
        const neighborMap = new Map<string, Map<number, (typeof siteHits)[number]>>()
        for (const hit of siteHits) {
          let byIdx = neighborMap.get(hit.docId)
          if (!byIdx) {
            byIdx = new Map<number, (typeof siteHits)[number]>()
            neighborMap.set(hit.docId, byIdx)
          }
          for (const chunk of this.db.getChunksAround(hit.docId, hit.chunkIndex, 1)) {
            if (!byIdx.has(chunk.chunkIndex)) {
              byIdx.set(chunk.chunkIndex, { ...chunk, docTitle: hit.docTitle })
            }
          }
        }

        const { messages, checkpoint, evidence, newEvidence } = buildTutorContext({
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
          retrieve: () => [],
          site: {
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
          }
        })

        const user = this.db.addChatMessage({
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

        await this.llm.streamChat({
          requestId: req.requestId,
          messages,
          imagePath: req.imagePath,
          enableWebSearch: req.enableWebSearch,
          searchQuery: clipText(`${site.title} ${activeDoc.title} ${question}`, 320),
          maxTokens: budget.maxTokens,
          webContextBytes: budget.webBudget,
          inputBudget: budget.inputBudget + budget.webBudget + (req.enableWebSearch ? 12 : 0),
          usageRequested: true
        }, (event) => {
          if (this.active.get(req.requestId) !== session.id) return
          if (event.type === 'done') {
            if (!event.fullText.trim()) {
              fail('模型未返回正文，请重试。')
              return
            }
            try {
              const indices = new Set([...event.fullText.matchAll(/\[原文\s*(\d+)\]/g)].map((match) => Number(match[1])))
              const recalledSet = new Set(newEvidence)
              const persistedDocId = this.db.getDocument(activeDoc.id) ? activeDoc.id : null
              const answer = this.db.addChatMessage({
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
        return
      }

      if (!session.docId) throw new Error('会话缺少文档归属。')
      const doc = this.db.getDocument(session.docId)
      if (!doc || doc.fileHash !== session.documentVersion) {
        throw new Error('文档版本已变化，请开启新会话。')
      }
      const replayKey = createHash('sha256').update(JSON.stringify([
        doc.fileHash, config.baseUrl, config.model, instruction, req.includeFullText,
        doc.format === 'pdf' && this.db.getPdfIndexNextPage(doc.id) > 1
      ])).digest('hex')
      const saved = this.db.getTutorReplay(session.id)
      const document = this.db.getTutorChunks(doc.id, req.includeFullText, Math.floor(budget.inputBudget * 0.55) * 4)
      const { messages, checkpoint, evidence, newEvidence, mode, reused } = buildTutorContext({
        title: doc.title,
        instruction,
        outline: doc.outlineMd,
        chunks: document.chunks,
        history,
        includeFullText: document.allowFullText,
        replay: saved?.key === replayKey ? saved : null,
        evidenceBudget: Math.floor(budget.inputBudget * 0.30),
        inputBudget: budget.inputBudget,
        checkpoint: session.checkpoint,
        question,
        quote: req.quoteText,
        priorExplanation: req.priorExplanation,
        currentPage: req.currentPage,
        nearby: req.currentPage == null ? undefined : this.db.getPageChunks(doc.id, req.currentPage, 3),
        neighbors: (indices) => this.db.getNeighborChunks(doc.id, indices),
        retrieve: () => this.db.searchChunks(doc.id, query, 5)
      })
      const user = this.db.addChatMessage({
        sessionId: session.id, role: 'user', content: question,
        quoteText: req.quoteText, imagePath: req.imagePath
      })
      emit({ requestId: req.requestId, type: 'chat-message', message: user })
      emit({
        requestId: req.requestId, type: 'status',
        status: mode === 'full' ? '正在结合全文回答…' : `正在结合 ${evidence.length} 段原文回答…`
      })
      let prepared: LlmChatMessagePayload[] | null = null
      await this.llm.streamChat({
        requestId: req.requestId,
        messages,
        imagePath: req.imagePath,
        enableWebSearch: req.enableWebSearch,
        searchQuery: clipText(`${doc.title} ${question}`, 320),
        maxTokens: budget.maxTokens,
        webContextBytes: budget.webBudget,
        inputBudget: budget.inputBudget + budget.webBudget + (req.enableWebSearch ? 12 : 0),
        usageRequested: true
      }, (event) => {
        if (this.active.get(req.requestId) !== session.id) return
        if (event.type === 'done') {
          if (!event.fullText.trim()) {
            fail('模型未返回正文，请重试。')
            return
          }
          try {
            const indices = new Set([...event.fullText.matchAll(/\[原文\s*(\d+)\]/g)].map((match) => Number(match[1])))
            const answer = this.db.addChatMessage({
              sessionId: session.id, role: 'assistant', content: event.fullText,
              quoteText: user.quoteText, imagePath: user.imagePath,
              sources: event.sources,
              evidence: (mode === 'full' ? evidence.filter((item) => indices.has(item.index))
                : evidence.filter((item) => indices.has(item.index) || newEvidence.includes(item)))
                .map((item) => ({ ...item, excerpt: clipText(item.excerpt, 800) })),
              usage: event.usage ? { ...event.usage, model: activeRuntimeModel } : undefined
            }, prepared ? {
              key: replayKey,
              mode,
              messages: [...prepared, { role: 'assistant', content: event.fullText }],
              evidence: evidence.map((item) => ({ ...item, excerpt: clipText(item.excerpt, 800) })),
              generation: (saved?.generation ?? 0) + (reused ? 0 : 1)
            } : null, checkpoint)
            emit({ requestId: req.requestId, type: 'chat-message', message: answer })
          } catch (error) {
            fail(error)
            return
          }
        }
        emit(event)
      }, (wire) => {
        // Persist text-only replay so screenshot turns never store or resend base64 image data,
        // while keeping the preceding wire prefix and subsequent follow-up turns cache-stable.
        prepared = wire.map((message) => {
          if (typeof message.content === 'string') {
            return { role: message.role, content: message.content }
          }
          const textParts = message.content
            .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text)
            .join('\n')
          const hasImagePart = message.content.some((part) => part.type === 'image_url')
          const content = hasImagePart
            ? `${textParts}${textParts ? '\n\n' : ''}（本轮曾附带框选截图，后续轮次不再重发图片数据）`
            : textParts
          return { role: message.role, content }
        })
      })
    } catch (error) {
      if (this.active.get(req.requestId) === req.sessionId) fail(error)
    } finally {
      if (this.active.get(req.requestId) === req.sessionId) this.active.delete(req.requestId)
    }
  }
}
