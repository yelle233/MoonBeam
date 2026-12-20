export interface ThumbnailTask {
  key: string
  load: () => Promise<string | null>
}

export function mergeThumbnailCache(
  prev: Record<string, string>,
  updates: Record<string, string>,
  maxEntries = 120,
  keepKeys?: ReadonlySet<string>
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const key of Object.keys(prev)) if (!(key in updates)) next[key] = prev[key]
  Object.assign(next, updates)
  let excess = Object.keys(next).length - maxEntries
  for (const key of Object.keys(next)) {
    if (excess <= 0) break
    if (keepKeys?.has(key)) continue
    delete next[key]
    excess -= 1
  }
  return next
}

export function runThumbnailQueue(
  tasks: ThumbnailTask[],
  onBatch: (batch: Record<string, string>) => void,
  options: { concurrency?: number; batchSize?: number } = {}
): () => void {
  const concurrency = options.concurrency ?? 6
  const batchSize = options.batchSize ?? 4
  let cancelled = false
  let next = 0
  let active = 0
  let buffer: Record<string, string> = {}
  let buffered = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const flush = (): void => {
    clearTimer()
    const batch = buffer
    buffer = {}
    buffered = 0
    if (!cancelled && Object.keys(batch).length > 0) onBatch(batch)
  }
  const pump = (): void => {
    while (!cancelled && active < concurrency && next < tasks.length) {
      const task = tasks[next++]
      active += 1
      Promise.resolve()
        .then(() => task.load())
        .catch(() => null)
        .then((url) => {
          active -= 1
          if (cancelled) return
          if (url) {
            buffer[task.key] = url
            buffered += 1
          }
          if (buffered >= batchSize || (active === 0 && next >= tasks.length)) flush()
          else if (!timer) timer = setTimeout(flush, 60)
          pump()
        })
    }
  }

  pump()
  return () => {
    cancelled = true
    clearTimer()
  }
}
