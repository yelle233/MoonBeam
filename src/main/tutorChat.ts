import { DEFAULT_PROMPTS } from '../shared/defaultPrompts'
import type { LlmStreamEvent, TutorRequest } from '../shared/types'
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
      const doc = this.db.getDocument(session.docId)
      if (!doc || doc.fileHash !== session.documentVersion) {
        throw new Error('文档版本已变化，请开启新会话。')
      }
      const config = this.settings.getRuntimeConfig()
      const budget = tutorBudget(config.model, config.maxTokens, Boolean(req.imagePath), req.enableWebSearch)
      const history = this.db.listChatMessages(session.id)
      let query = `${question} ${clipText(req.quoteText ?? '', 180)}`
      if (/^(?:那|这|它|刚才|继续|what about|why\??$|continue)/i.test(question)) {
        const previous = [...history].reverse().find((message) => message.role === 'user')
        if (previous) query = `${clipText(previous.content, 140)} ${query}`
      }
      const chunks = this.db.getChunks(doc.id)
      const { messages, checkpoint, evidence, mode } = buildTutorContext({
        title: doc.title,
        instruction: this.settings.getPublicSettings().customPrompts.ask.trim() || DEFAULT_PROMPTS.ask,
        outline: doc.outlineMd,
        chunks,
        history,
        includeFullText: req.includeFullText,
        inputBudget: budget.inputBudget,
        checkpoint: session.checkpoint,
        question,
        quote: req.quoteText,
        priorExplanation: req.priorExplanation,
        currentPage: req.currentPage,
        retrieve: () => this.db.searchChunks(doc.id, query, 5)
      })
      const user = this.db.addChatMessage({
        sessionId: session.id, role: 'user', content: question,
        quoteText: req.quoteText, imagePath: req.imagePath
      })
      this.db.saveChatCheckpoint(session.id, checkpoint)
      emit({ requestId: req.requestId, type: 'chat-message', message: user })
      emit({
        requestId: req.requestId, type: 'status',
        status: mode === 'full' ? '正在结合全文回答…' : `正在结合 ${evidence.length} 段原文回答…`
      })
      await this.llm.streamChat({
        requestId: req.requestId,
        messages,
        imagePath: req.imagePath,
        enableWebSearch: req.enableWebSearch,
        searchQuery: clipText(`${doc.title} ${question}`, 320),
        maxTokens: budget.maxTokens,
        webContextBytes: budget.webBudget,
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
              evidence: (mode === 'full' ? evidence.filter((item) => indices.has(item.index)) : evidence)
                .map((item) => ({ ...item, excerpt: clipText(item.excerpt, 800) })),
              usage: event.usage ? { ...event.usage, model: config.model } : undefined
            })
            emit({ requestId: req.requestId, type: 'chat-message', message: answer })
          } catch (error) {
            fail(error)
            return
          }
        }
        emit(event)
      })
    } catch (error) {
      if (this.active.get(req.requestId) === req.sessionId) fail(error)
    } finally {
      if (this.active.get(req.requestId) === req.sessionId) this.active.delete(req.requestId)
    }
  }
}
