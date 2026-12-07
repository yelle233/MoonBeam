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
  const [selectedDay, setSelectedDay] = useState<string>(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })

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
    const firstWeekday = new Date(year, month, 1).getDay()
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

  return (
    <div style={{ padding: 'calc(var(--safe-top) + 12px) 16px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>阅读日历</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="上个月"
            onClick={() => setCursor((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))}
          >
            <ChevronLeft size={20} />
          </button>
          <span style={{ fontSize: 15, fontWeight: 600, minWidth: 84, textAlign: 'center' }}>
            {cursor.getFullYear()} 年 {cursor.getMonth() + 1} 月
          </span>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="下个月"
            onClick={() => setCursor((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))}
          >
            <ChevronRight size={20} />
          </button>
        </div>
      </div>

      <div className="m-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>本月累计阅读</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2, color: 'var(--accent)' }}>
            {monthTotalMs > 0 ? formatDuration(monthTotalMs) : '暂无记录'}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>打卡天数</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>{byDay.size} 天</div>
        </div>
      </div>

      <div className="m-card">
        <div
          className="m-cal-grid"
          style={{ marginBottom: 8, textAlign: 'center', fontSize: 11.5, color: 'var(--text-muted)' }}
        >
          {['日', '一', '二', '三', '四', '五', '六'].map((w) => (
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
                }`}
                onClick={() => setSelectedDay(cell.dayStr!)}
              >
                <span>{cell.num}</span>
                {info && (
                  <span style={{ fontSize: 9.5, opacity: 0.85 }}>
                    {Math.max(1, Math.round(info.totalMs / 60000))}m
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      <div className="m-card">
        <div className="m-section-label">{selectedDay} 阅读详情</div>
        {!selectedEntry ? (
          <div style={{ fontSize: 13.5, color: 'var(--text-muted)', padding: '6px 0' }}>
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
                  <span
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    {item.title}
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      color: 'var(--accent)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      flexShrink: 0
                    }}
                  >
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
