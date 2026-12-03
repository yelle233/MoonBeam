const IDLE_MS = 5 * 60_000
const MAX_TICK_GAP_MS = 30_000

interface ReadingInterval {
  start: number
  end: number
}

export class ReadingClock {
  private foreground = false
  private activeUntil = 0

  constructor(private lastTick: number) {}

  tick(now: number): ReadingInterval | null {
    const start = this.lastTick
    this.lastTick = now

    // A stalled renderer or a clock adjustment does not count as reading.
    if (now < start || now - start > MAX_TICK_GAP_MS) {
      this.activeUntil = now
      return null
    }

    const end = Math.min(now, this.activeUntil)
    return this.foreground && end > start ? { start, end } : null
  }

  setForeground(foreground: boolean, now: number): ReadingInterval | null {
    if (foreground === this.foreground) return null
    const interval = this.tick(now)
    this.foreground = foreground
    this.activeUntil = foreground ? now + IDLE_MS : now
    return interval
  }

  activity(now: number): ReadingInterval | null {
    if (!this.foreground) return null
    const interval = now >= this.activeUntil || now < this.lastTick || now - this.lastTick > MAX_TICK_GAP_MS
      ? this.tick(now)
      : null
    this.activeUntil = now + IDLE_MS
    return interval
  }
}
