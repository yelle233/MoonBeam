import { useEffect, useMemo, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReadingDay } from '../../../shared/types'

interface ReadingCalendarProps {
  visible: boolean
  revision: number
  onOpenDocument: (docId: string) => void
  showMonthSummary?: boolean
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const pad = (value: number): string => String(value).padStart(2, '0')

function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function formatDuration(durationMs: number): string {
  const seconds = Math.floor(durationMs / 1000)
  if (seconds === 0) return '不足 1 秒'
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分钟` : `${hours} 小时`
}

export function ReadingCalendar({ visible, revision, onOpenDocument, showMonthSummary = false }: ReadingCalendarProps): React.JSX.Element {
  const [selected, setSelected] = useState(() => new Date())
  const [result, setResult] = useState<{ month: string; rows: ReadingDay[]; error: boolean } | null>(null)
  const year = selected.getFullYear()
  const month = selected.getMonth()
  const monthKey = localDay(selected).slice(0, 7)
  const selectedDay = localDay(selected)
  const today = localDay(new Date())
  const offset = (new Date(year, month, 1).getDay() + 6) % 7
  const dayCount = new Date(year, month + 1, 0).getDate()

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    void window.api.listReadingDays(monthKey).then((rows) => {
      if (!cancelled) setResult({ month: monthKey, rows, error: false })
    }).catch(() => {
      if (!cancelled) setResult({ month: monthKey, rows: [], error: true })
    })
    return () => { cancelled = true }
  }, [visible, monthKey, revision])

  const monthResult = result?.month === monthKey ? result : null
  const { days, monthDuration } = useMemo(() => {
    const days = new Map<string, ReadingDay[]>()
    let monthDuration = 0
    if (monthResult) {
      for (const entry of monthResult.rows) {
        const entries = days.get(entry.day)
        if (entries) entries.push(entry)
        else days.set(entry.day, [entry])
        monthDuration += entry.durationMs
      }
    }
    return { days, monthDuration }
  }, [monthResult])
  const entries = days.get(selectedDay) ?? []
  const total = entries.reduce((sum, entry) => sum + entry.durationMs, 0)
  const monthLoaded = monthResult !== null && !monthResult.error
  const changeMonth = (delta: number): void => setSelected(new Date(year, month + delta, 1))

  return (
    <div className="reading-calendar">
      <div className="reading-calendar-month-panel">
        <div className="reading-calendar-month">
          <strong>{year} 年 {month + 1} 月</strong>
          <div>
            <button className="icon-btn" type="button" onClick={() => setSelected(new Date())}>今天</button>
            <button className="icon-btn" type="button" aria-label="上个月" onClick={() => changeMonth(-1)}><ChevronLeft size={15} /></button>
            <button className="icon-btn" type="button" aria-label="下个月" onClick={() => changeMonth(1)}><ChevronRight size={15} /></button>
          </div>
        </div>
        <div className="reading-calendar-grid" aria-hidden="true">
          {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
        </div>
        <div className="reading-calendar-grid" role="group" aria-label="选择阅读日期">
          {Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} aria-hidden="true" />)}
          {Array.from({ length: dayCount }, (_, index) => {
            const day = index + 1
            const key = `${monthKey}-${pad(day)}`
            const count = days.get(key)?.length ?? 0
            return (
              <button
                key={key}
                className={`reading-calendar-day${count ? ' has-records' : ''}`}
                type="button"
                aria-label={`${month + 1} 月 ${day} 日${count ? `，读过 ${count} 份文档` : ''}`}
                aria-current={key === today ? 'date' : undefined}
                aria-pressed={key === selectedDay}
                onClick={() => setSelected(new Date(year, month, day))}
              >
                {day}
              </button>
            )
          })}
        </div>
      </div>
      <div className="reading-calendar-side-panel">
        <div className="reading-calendar-details">
          {showMonthSummary && <h2>当天记录</h2>}
          <div className="reading-calendar-total">
            <span>{month + 1} 月 {selected.getDate()} 日</span>
            {total > 0 && <strong>共 {formatDuration(total)}</strong>}
          </div>
          {!monthResult ? <p className="reader-dock-message">正在加载阅读记录…</p>
            : monthResult.error ? <p className="reader-dock-message is-error" role="alert">无法加载阅读记录</p>
            : entries.length ? (
              <ul className="reading-calendar-entries">
                {entries.map((entry) => (
                  <li key={entry.docId}>
                    <button type="button" title={entry.title} onClick={() => onOpenDocument(entry.docId)}>
                      <BookOpen size={13} />
                      <span>{entry.title}</span>
                      <small>{formatDuration(entry.durationMs)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="reader-dock-message">这一天没有阅读记录</p>}
        </div>
        {showMonthSummary && (
          <div className="reading-calendar-summary">
            <h2>当月统计</h2>
            <dl>
              <div>
                <dt>阅读天数</dt>
                <dd>{monthLoaded ? `${days.size} 天` : '—'}</dd>
              </div>
              <div>
                <dt>阅读总时长</dt>
                <dd>{monthLoaded ? (monthDuration > 0 ? formatDuration(monthDuration) : '0 秒') : '—'}</dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </div>
  )
}
