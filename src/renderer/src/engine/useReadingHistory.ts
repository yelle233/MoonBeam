import { useEffect, useState } from 'react'
import { ReadingClock } from './readingClock'

const FLUSH_MS = 10_000
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'] as const

export function useReadingHistory(docId: string | null): number {
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (docId === null) return
    const clock = new ReadingClock(Date.now())

    const persist = (interval: ReturnType<ReadingClock['tick']>): void => {
      if (!interval) return
      void window.api.recordReadingInterval(docId, interval.start, interval.end).then(() => {
        setRevision((current) => current + 1)
      }).catch((error: unknown) => console.error('保存阅读记录失败', error))
    }

    const syncForeground = (): void => {
      persist(clock.setForeground(document.visibilityState === 'visible' && document.hasFocus(), Date.now()))
    }
    const pause = (): void => persist(clock.setForeground(false, Date.now()))
    const onActivity = (): void => persist(clock.activity(Date.now()))

    syncForeground()
    const timer = window.setInterval(() => {
      syncForeground()
      persist(clock.tick(Date.now()))
    }, FLUSH_MS)
    window.addEventListener('focus', syncForeground)
    window.addEventListener('blur', pause)
    window.addEventListener('pagehide', pause)
    document.addEventListener('visibilitychange', syncForeground)
    for (const event of ACTIVITY_EVENTS) document.addEventListener(event, onActivity, { passive: true, capture: true })

    return () => {
      pause()
      window.clearInterval(timer)
      window.removeEventListener('focus', syncForeground)
      window.removeEventListener('blur', pause)
      window.removeEventListener('pagehide', pause)
      document.removeEventListener('visibilitychange', syncForeground)
      for (const event of ACTIVITY_EVENTS) document.removeEventListener(event, onActivity, true)
    }
  }, [docId])

  return revision
}
