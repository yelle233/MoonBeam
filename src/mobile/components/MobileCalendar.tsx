import React, { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Clock } from 'lucide-react'
import type { DocumentRecord, ReadingDay } from '../../shared/types'

interface MobileCalendarProps {
  docs: DocumentRecord[]
  onOpenDoc: (doc: DocumentRecord) => void
}

function formatMonth(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function formatDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`
  if (mins > 0) return `${mins} 分钟`
  return `${totalSec} 秒`
}

export const MobileCalendar: React.FC<MobileCalendarProps> = ({ docs, onOpenDoc }) => {
  const [cursor, setCursor] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const [rows, setRows] = useState<ReadingDay[]>([])
  const [selectedDay, setSelectedDay] = useState<string>(() => formatDay(new Date()))

  const monthStr = formatMonth(cursor)

  useEffect(() => {
    let active = true
    void window.api
      .listReadingDays(monthStr)
      .then((data) => {
        if (active) setRows(data)
      })
      .catch(() => {
        if (active) setRows([])
      })
    return () => {
      active = false
    }
  }, [monthStr])

  const byDay = useMemo(() => {
    const map = new Map<string, { totalMs: number; items: ReadingDay[] }>()
    for (const r of rows) {
      const entry = map.get(r.day) ?? { totalMs: 0, items: [] }
      entry.totalMs += r.durationMs
      entry.items.push(r)
      map.set(r.day, entry)
    }
    return map
  }, [rows])

  const monthTotalMs = useMemo(() => rows.reduce((s, r) => s + r.durationMs, 0), [rows])

  const cells = useMemo(() => {
    const year = cursor.getFullYear()
    const month = cursor.getMonth()
    const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    const list: Array<{ key: string; dayStr: string | null; num: number | null }> = []
    for (let i = 0; i < firstWeekday; i++) {
      list.push({ key: `pad-${i}`, dayStr: null, num: null })
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dayStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      list.push({ key: dayStr, dayStr, num: d })
    }
    return list
  }, [cursor])

  const selectedEntry = byDay.get(selectedDay)
  const todayStr = formatDay(new Date())

  const shiftMonth = (delta: number): void => {
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1)
    setCursor(next)
    const now = new Date()
    setSelectedDay(next.getFullYear() === now.getFullYear() && next.getMonth() === now.getMonth() ? formatDay(now) : formatDay(next))
  }

  const jumpToday = (): void => {
    const now = new Date()
    setCursor(new Date(now.getFullYear(), now.getMonth(), 1))
    setSelectedDay(formatDay(now))
  }

  return (
    <div style={{ padding: 'calc(var(--safe-top) + 12px) 16px 14px' }}>
      <div className="m-cal-header">
        <h1 className="m-cal-title">阅读日历</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="上个月"
            onClick={() => shiftMonth(-1)}
          >
            <ChevronLeft size={20} />
          </button>
          <span className="m-cal-month-label">
            {cursor.getFullYear()} 年 {cursor.getMonth() + 1} 月
          </span>
          <button type="button" className="m-cal-today-btn" onClick={jumpToday}>今天</button>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="下个月"
            onClick={() => shiftMonth(1)}
          >
            <ChevronRight size={20} />
          </button>
        </div>
      </div>

      <div className="m-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div className="m-cal-stat-label">本月累计阅读</div>
          <div className="m-cal-stat-val is-accent">
            {monthTotalMs > 0 ? formatDuration(monthTotalMs) : '暂无记录'}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="m-cal-stat-label">打卡天数</div>
          <div className="m-cal-stat-val">{byDay.size} 天</div>
        </div>
      </div>

      <div className="m-card">
        <div className="m-cal-grid m-cal-weekdays">
          {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>

        <div className="m-cal-grid">
          {cells.map((cell) => {
            if (!cell.dayStr || cell.num === null) {
              return <div key={cell.key} />
            }
            const info = byDay.get(cell.dayStr)
            return (
              <button
                key={cell.key}
                type="button"
                className={`m-cal-cell ${info ? 'has-read' : ''} ${
                  selectedDay === cell.dayStr ? 'selected' : ''
                } ${cell.dayStr === todayStr ? 'is-today' : ''}`}
                onClick={() => setSelectedDay(cell.dayStr!)}
                aria-current={cell.dayStr === todayStr ? 'date' : undefined}
              >
                <span>{cell.num}</span>
                {info && (
                  <span className="m-cal-day-mins">
                    {Math.max(1, Math.round(info.totalMs / 60000))}m
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      <div className="m-card">
        <div className="m-cal-day-header">
          <div className="m-section-label">{selectedDay} 阅读详情</div>
          {selectedEntry && <div className="m-cal-day-total">共 {formatDuration(selectedEntry.totalMs)}</div>}
        </div>
        {!selectedEntry ? (
          <div className="m-cal-empty">
            当天暂无阅读记录
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {selectedEntry.items.map((item) => {
              const doc = docs.find((d) => d.id === item.docId)
              return (
                <button
                  key={`${item.day}-${item.docId}`}
                  type="button"
                  className="m-card-elevated"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    textAlign: 'left'
                  }}
                  onClick={() => {
                    if (doc) onOpenDoc(doc)
                  }}
                >
                  <span className="m-cal-doc-title">{item.title}</span>
                  <span className="m-cal-doc-dur">
                    <Clock size={12} />
                    {formatDuration(item.durationMs)}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
