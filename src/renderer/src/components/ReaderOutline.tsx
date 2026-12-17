import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, RefreshCw, Sparkles } from 'lucide-react'
import type { CustomPrompts, DocChunk, DocumentRecord, TocItem } from '../../../shared/types'
import { buildOutlineTree } from '../engine/outlineTree'
import type { OutlineNode } from '../engine/outlineTree'
import {
  buildMapOutlineSegmentMessages,
  buildReduceOutlineMessages,
  buildSinglePassOutlineMessages,
  OUTLINE_SAMPLED_NOTICE,
  sampleOutlineSegment
} from '../engine/prompts'
import { MarkdownView } from './MarkdownView'

const SAMPLED_PDF_NOTICE = '**覆盖范围：** 仅依据当前索引中的部分页面，不代表全文。'

interface ReaderOutlineProps {
  activeDoc: DocumentRecord
  toc: TocItem[]
  chunks: DocChunk[]
  customPrompts: CustomPrompts
  unloadedItemIds?: ReadonlySet<string>
  loadingItemId?: string | null
  onJump: (item: TocItem) => void
  onOutlineSaved: (docId: string, outlineMd: string) => void
}

function runLlmOnce(
  requestId: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  useFastModel: boolean,
  signal: AbortSignal,
  onDelta?: (text: string) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    let acc = ''
    let settled = false
    const finish = (cb: () => void): void => {
      if (settled) return
      settled = true
      unsub()
      signal.removeEventListener('abort', onAbort)
      cb()
    }
    const onAbort = (): void => {
      void window.api.abortLlmStream(requestId)
      finish(() => reject(new DOMException('Aborted', 'AbortError')))
    }
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== requestId) return
      if (ev.type === 'delta') {
        acc += ev.delta
        if (!signal.aborted) onDelta?.(acc)
      } else if (ev.type === 'done') {
        finish(() => resolve(ev.fullText || acc))
      } else if (ev.type === 'error') {
        finish(() => reject(new Error(ev.error)))
      }
    })
    signal.addEventListener('abort', onAbort, { once: true })
    void window.api.startLlmStream({
      requestId,
      messages,
      useFastModel
    })
  })
}

export function ReaderOutline({ activeDoc, toc, chunks, customPrompts, unloadedItemIds, loadingItemId, onJump, onOutlineSaved }: ReaderOutlineProps): React.JSX.Element {
  const [generating, setGenerating] = useState(false)
  const [progressLabel, setProgressLabel] = useState('')
  const [streamingOutline, setStreamingOutline] = useState('')
  const [outlineError, setOutlineError] = useState<string | null>(null)
  const [outlineCollapsed, setOutlineCollapsed] = useState(Boolean(activeDoc.outlineMd))
  const [rootOpen, setRootOpen] = useState(true)
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const runEpochRef = useRef(0)
  const tree = useMemo(() => buildOutlineTree(toc), [toc])
  const isPdf = activeDoc.format === 'pdf'
  const isComic = activeDoc.format === 'comic'

  useEffect(() => {
    runEpochRef.current += 1
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    setGenerating(false)
    setProgressLabel('')
    setStreamingOutline('')
    setOutlineError(null)
    return () => {
      runEpochRef.current += 1
      abortControllerRef.current?.abort()
      abortControllerRef.current = null
    }
  }, [activeDoc.id])

  const handleGenerateOutline = async (): Promise<void> => {
    if (generating) return
    abortControllerRef.current?.abort()
    const controller = new AbortController()
    abortControllerRef.current = controller
    const epoch = ++runEpochRef.current
    const targetDocId = activeDoc.id

    setGenerating(true)
    setOutlineError(null)
    setStreamingOutline('')
    setOutlineCollapsed(false)

    try {
      const context = isPdf ? await window.api.getPdfOutlineContext(targetDocId) : null
      if (epoch !== runEpochRef.current || controller.signal.aborted) return
      const outlineChunks = context?.chunks ?? chunks
      if (!outlineChunks.length) {
        setOutlineError(isPdf ? '暂未索引到文本，请稍候；扫描版 PDF 可能没有可提取文字。' : '文档正在解析中，请稍候。')
        return
      }
      if (context) {
        const sampled = !context.allowFullText
        const limitedToc = toc.slice(0, 16).map((item) => ({ ...item, title: item.title.slice(0, 40) }))
        const evidence = sampled ? outlineChunks.map((chunk) => ({ ...chunk, content: chunk.content.slice(0, 140) })) : outlineChunks
        const messages = buildSinglePassOutlineMessages(activeDoc.title.slice(0, 80), limitedToc, evidence, customPrompts)
        if (sampled) {
          messages[0].content += '\n只根据抽样原文写导读，不能声称覆盖全文或推断未提供页面。'
        }
        const withNotice = (text: string): string => sampled ? SAMPLED_PDF_NOTICE + '\n\n' + text : text
        setProgressLabel(sampled ? '正在生成抽样导读…' : '正在生成 PDF 导读…')
        const result = await runLlmOnce(
          'outline-' + crypto.randomUUID(),
          messages,
          false,
          controller.signal,
          (text) => {
            if (epoch === runEpochRef.current) setStreamingOutline(withNotice(text))
          }
        )
        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        if (!result.trim()) throw new Error('模型未返回导读，请重试。')
        const outline = withNotice(result)
        await window.api.updateOutline(targetDocId, outline)
        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        onOutlineSaved(targetDocId, outline)
        return
      }

      const totalChars = outlineChunks.reduce((sum, c) => sum + c.content.length, 0)
      if (totalChars <= 14000) {
        setProgressLabel('正在提炼全文架构导读…')
        const reqId = `outline-${crypto.randomUUID()}`
        const result = await runLlmOnce(
          reqId,
          buildSinglePassOutlineMessages(activeDoc.title, toc, chunks, customPrompts),
          false,
          controller.signal,
          (text) => {
            if (epoch === runEpochRef.current) setStreamingOutline(text)
          }
        )
        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        await window.api.updateOutline(targetDocId, result)
        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        onOutlineSaved(targetDocId, result)
      } else {
        // Map-Reduce for long documents
        const segmentCount = Math.min(5, Math.max(3, Math.ceil(totalChars / 9000)))
        const perSeg = Math.ceil(chunks.length / segmentCount)
        const segmentSummaries: string[] = []
        let sampled = false
        const withNotice = (text: string): string => sampled ? `${OUTLINE_SAMPLED_NOTICE}\n\n${text}` : text

        for (let i = 0; i < segmentCount; i++) {
          if (epoch !== runEpochRef.current || controller.signal.aborted) return
          const slice = chunks.slice(i * perSeg, (i + 1) * perSeg)
          if (slice.length === 0) continue
          setProgressLabel(`长文档分段摘要中 (${i + 1}/${segmentCount})…`)
          const segment = sampleOutlineSegment(slice)
          sampled = sampled || segment.truncated
          const segText = segment.text
          const segReq = `outline-map-${i}-${crypto.randomUUID()}`
          const segSummary = await runLlmOnce(
            segReq,
            buildMapOutlineSegmentMessages(activeDoc.title, i + 1, segmentCount, segText),
            true,
            controller.signal
          )
          if (epoch !== runEpochRef.current || controller.signal.aborted) return
          segmentSummaries.push(segSummary)
        }

        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        setProgressLabel('正在汇总生成全文架构导读…')
        const reduceReq = `outline-reduce-${crypto.randomUUID()}`
        const finalOutline = await runLlmOnce(
          reduceReq,
          buildReduceOutlineMessages(activeDoc.title, toc, segmentSummaries, customPrompts),
          false,
          controller.signal,
          (text) => {
            if (epoch === runEpochRef.current) setStreamingOutline(withNotice(text))
          }
        )
        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        const outline = withNotice(finalOutline)
        await window.api.updateOutline(targetDocId, outline)
        if (epoch !== runEpochRef.current || controller.signal.aborted) return
        onOutlineSaved(targetDocId, outline)
      }
    } catch (err) {
      if (controller.signal.aborted || epoch !== runEpochRef.current) return
      setOutlineError(err instanceof Error ? err.message : String(err))
    } finally {
      if (epoch === runEpochRef.current) {
        abortControllerRef.current = null
        setGenerating(false)
        setProgressLabel('')
      }
    }
  }

  const displayedOutline = streamingOutline || activeDoc.outlineMd || ''

  const toggle = (id: string): void => setFolded((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const renderTree = (nodes: OutlineNode[], nested = false): React.JSX.Element => (
    <ul className={nested ? 'outline-tree outline-tree-nested' : 'outline-tree'}>
      {nodes.map(({ item, children }) => {
        const expandable = children.length > 0
        const expanded = expandable && !folded.has(item.id)
        return (
          <li key={item.id} className="outline-node">
            <div className="outline-node-row">
              {nested && <span className="outline-connector" aria-hidden="true"><span /></span>}
              {expandable ? (
                <button
                  type="button"
                  className="outline-fold"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? '折叠' : '展开'}${item.title}`}
                  onClick={() => toggle(item.id)}
                >
                  <ChevronRight size={14} />
                </button>
              ) : !nested && <span className="outline-fold-spacer" />}
              <button
                type="button"
                className="outline-heading"
                aria-current={selectedId === item.id ? 'location' : undefined}
                title={item.title}
                onClick={() => {
                  setSelectedId(item.id)
                  onJump(item)
                }}
              >
                <span>{item.title}</span>
                {loadingItemId === item.id ? (
                  <small className="outline-status-badge">加载中…</small>
                ) : item.pageNumber !== undefined ? (
                  <small>P{item.pageNumber}</small>
                ) : unloadedItemIds?.has(item.id) ? (
                  <small className="outline-status-badge">未展开</small>
                ) : null}
              </button>
            </div>
            {expanded && renderTree(children, true)}
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className="reader-outline">
      <button
        type="button"
        className="outline-root"
        aria-expanded={rootOpen}
        title={activeDoc.title}
        onClick={() => setRootOpen((current) => !current)}
      >
        <ChevronRight size={14} />
        <span>{activeDoc.title}</span>
      </button>
      {rootOpen && (
        <div className="outline-root-content">
          {!isComic && (
            <>
              <div className="outline-summary-header">
                {displayedOutline ? (
                  <button type="button" className="outline-summary-toggle" aria-expanded={!outlineCollapsed} onClick={() => setOutlineCollapsed((current) => !current)}>
                    <ChevronRight size={14} />
                    {isPdf ? 'PDF 导读' : '全文导读'}
                  </button>
                ) : <span>{isPdf ? 'PDF 导读' : '全文导读'}</span>}
                <button className="btn-secondary btn-sm" type="button" onClick={() => void handleGenerateOutline()} disabled={generating}>
                  {generating ? <RefreshCw size={12} /> : <Sparkles size={12} />}
                  {displayedOutline ? '重新生成' : '生成脉络'}
                </button>
              </div>
              {progressLabel && <p className="reader-dock-message" role="status">{progressLabel}</p>}
              {outlineError && <p className="reader-dock-message is-error" role="alert">{outlineError}</p>}
              {!outlineCollapsed && displayedOutline && <MarkdownView content={displayedOutline} />}
            </>
          )}
          {tree.length ? renderTree(tree) : (
            <p className="reader-dock-message">
              {isComic ? '本漫画为单章节，无分话目录' : '未检测到标题目录'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
