import { useMemo, useState } from 'react'
import { ChevronRight, RefreshCw, Sparkles } from 'lucide-react'
import type { CustomPrompts, DocChunk, DocumentRecord, TocItem } from '../../../shared/types'
import { buildOutlineTree } from '../engine/outlineTree'
import type { OutlineNode } from '../engine/outlineTree'
import {
  buildMapOutlineSegmentMessages,
  buildReduceOutlineMessages,
  buildSinglePassOutlineMessages
} from '../engine/prompts'
import { MarkdownView } from './MarkdownView'

const SAMPLED_PDF_NOTICE = '**覆盖范围：** 仅依据当前索引中的部分页面，不代表全文。'

interface ReaderOutlineProps {
  activeDoc: DocumentRecord
  toc: TocItem[]
  chunks: DocChunk[]
  customPrompts: CustomPrompts
  onJump: (item: TocItem) => void
  onOutlineSaved: (docId: string, outlineMd: string) => void
}

function runLlmOnce(
  requestId: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  useFastModel: boolean,
  onDelta?: (text: string) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    let acc = ''
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== requestId) return
      if (ev.type === 'delta') {
        acc += ev.delta
        onDelta?.(acc)
      } else if (ev.type === 'done') {
        unsub()
        resolve(ev.fullText || acc)
      } else if (ev.type === 'error') {
        unsub()
        reject(new Error(ev.error))
      }
    })
    void window.api.startLlmStream({
      requestId,
      messages,
      useFastModel
    })
  })
}

export function ReaderOutline({ activeDoc, toc, chunks, customPrompts, onJump, onOutlineSaved }: ReaderOutlineProps): React.JSX.Element {
  const [generating, setGenerating] = useState(false)
  const [progressLabel, setProgressLabel] = useState('')
  const [streamingOutline, setStreamingOutline] = useState('')
  const [outlineError, setOutlineError] = useState<string | null>(null)
  const [outlineCollapsed, setOutlineCollapsed] = useState(Boolean(activeDoc.outlineMd))
  const [rootOpen, setRootOpen] = useState(true)
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const tree = useMemo(() => buildOutlineTree(toc), [toc])
  const isPdf = activeDoc.format === 'pdf'

  const handleGenerateOutline = async (): Promise<void> => {
    if (generating) return
    setGenerating(true)
    setOutlineError(null)
    setStreamingOutline('')
    setOutlineCollapsed(false)

    try {
      const context = isPdf ? await window.api.getPdfOutlineContext(activeDoc.id) : null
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
        const result = await runLlmOnce('outline-' + crypto.randomUUID(), messages, false,
          (text) => setStreamingOutline(withNotice(text)))
        if (!result.trim()) throw new Error('模型未返回导读，请重试。')
        const outline = withNotice(result)
        await window.api.updateOutline(activeDoc.id, outline)
        onOutlineSaved(activeDoc.id, outline)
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
          (text) => setStreamingOutline(text)
        )
        await window.api.updateOutline(activeDoc.id, result)
        onOutlineSaved(activeDoc.id, result)
      } else {
        // Map-Reduce for long documents
        const segmentCount = Math.min(5, Math.max(3, Math.ceil(totalChars / 9000)))
        const perSeg = Math.ceil(chunks.length / segmentCount)
        const segmentSummaries: string[] = []

        for (let i = 0; i < segmentCount; i++) {
          const slice = chunks.slice(i * perSeg, (i + 1) * perSeg)
          if (slice.length === 0) continue
          setProgressLabel(`长文档分段摘要中 (${i + 1}/${segmentCount})…`)
          const segText = slice
            .map((c) => (c.headingPath ? `[${c.headingPath}]\n${c.content}` : c.content))
            .join('\n\n')
          const segReq = `outline-map-${i}-${crypto.randomUUID()}`
          const segSummary = await runLlmOnce(
            segReq,
            buildMapOutlineSegmentMessages(activeDoc.title, i + 1, segmentCount, segText),
            true
          )
          segmentSummaries.push(segSummary)
        }

        setProgressLabel('正在汇总生成全文架构导读…')
        const reduceReq = `outline-reduce-${crypto.randomUUID()}`
        const finalOutline = await runLlmOnce(
          reduceReq,
          buildReduceOutlineMessages(activeDoc.title, toc, segmentSummaries, customPrompts),
          false,
          (text) => setStreamingOutline(text)
        )
        await window.api.updateOutline(activeDoc.id, finalOutline)
        onOutlineSaved(activeDoc.id, finalOutline)
      }
    } catch (err) {
      setOutlineError(err instanceof Error ? err.message : String(err))
    } finally {
      setGenerating(false)
      setProgressLabel('')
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
                {item.pageNumber !== undefined && <small>P{item.pageNumber}</small>}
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
          {tree.length ? renderTree(tree) : <p className="reader-dock-message">未检测到标题目录</p>}
        </div>
      )}
    </div>
  )
}
