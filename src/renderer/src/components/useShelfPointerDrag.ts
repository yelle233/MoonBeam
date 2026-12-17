import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

export type ShelfDropTarget = { kind: 'folder'; groupId: string } | { kind: 'root' }

export interface ShelfPointerDragSession<T> {
  payload: T
  coverSrc: string | null
  x: number
  y: number
  target: ShelfDropTarget | null
}

interface ShelfPointerDragOptions<T> {
  resolveTarget: (x: number, y: number) => ShelfDropTarget | null
  onDrop: (payload: T, target: ShelfDropTarget) => void
  scrollContainer?: () => HTMLElement | null
  onDragStart?: () => void
}

const ACTIVATION_DISTANCE = 8
const TOUCH_SLOP = 6
const TOUCH_HOLD_MS = 300
const EDGE_ZONE = 64
const EDGE_STEP = 12
const touchCapture: AddEventListenerOptions = { capture: true }

const blockEvent = (event: Event): void => {
  event.preventDefault()
}

export function useShelfPointerDrag<T>(options: ShelfPointerDragOptions<T>) {
  const [session, setSession] = useState<ShelfPointerDragSession<T> | null>(null)
  const sessionRef = useRef<ShelfPointerDragSession<T> | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const teardownRef = useRef<(() => void) | null>(null)

  useEffect(() => () => teardownRef.current?.(), [])

  const commit = useCallback((next: ShelfPointerDragSession<T> | null) => {
    sessionRef.current = next
    setSession(next)
  }, [])

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>, payload: T, getCoverSrc?: () => string | null) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    teardownRef.current?.()
    const pointerType = event.pointerType
    const pointerId = event.pointerId
    const origin = { x: event.clientX, y: event.clientY }
    const latestPending = { ...origin }
    let timer: number | undefined

    const cancelPending = (): void => {
      window.removeEventListener('pointermove', onPending)
      window.removeEventListener('pointerup', onPendingEnd)
      window.removeEventListener('pointercancel', onPendingEnd)
      window.removeEventListener('touchmove', onPendingTouchMove, touchCapture)
      window.removeEventListener('touchend', cancelPending, touchCapture)
      window.removeEventListener('touchcancel', cancelPending, touchCapture)
      window.removeEventListener('scroll', cancelPending, touchCapture)
      window.removeEventListener('contextmenu', blockEvent, touchCapture)
      window.removeEventListener('selectstart', blockEvent, touchCapture)
      if (timer !== undefined) window.clearTimeout(timer)
      if (teardownRef.current === cancelPending) teardownRef.current = null
    }

    function onPending(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId) return
      const distance = Math.hypot(moveEvent.clientX - origin.x, moveEvent.clientY - origin.y)
      if (distance >= ACTIVATION_DISTANCE) activate({ x: moveEvent.clientX, y: moveEvent.clientY })
    }

    function onPendingEnd(endEvent: PointerEvent): void {
      if (endEvent.pointerId === pointerId) cancelPending()
    }

    function onPendingTouchMove(touchEvent: TouchEvent): void {
      const touch = touchEvent.touches[0]
      if (touchEvent.touches.length !== 1 || !touch) {
        cancelPending()
        return
      }
      const distance = Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y)
      if (distance > TOUCH_SLOP) cancelPending()
      else {
        latestPending.x = touch.clientX
        latestPending.y = touch.clientY
      }
    }

    function activate(point: { x: number; y: number }): void {
      cancelPending()
      startSession(pointerId, pointerType, point, payload, getCoverSrc?.() ?? null)
    }

    if (pointerType === 'touch') {
      window.addEventListener('touchmove', onPendingTouchMove, touchCapture)
      window.addEventListener('touchend', cancelPending, touchCapture)
      window.addEventListener('touchcancel', cancelPending, touchCapture)
      window.addEventListener('scroll', cancelPending, touchCapture)
      window.addEventListener('contextmenu', blockEvent, touchCapture)
      window.addEventListener('selectstart', blockEvent, touchCapture)
      timer = window.setTimeout(() => activate(latestPending), TOUCH_HOLD_MS)
    } else {
      window.addEventListener('pointermove', onPending)
      window.addEventListener('pointerup', onPendingEnd)
      window.addEventListener('pointercancel', onPendingEnd)
    }
    teardownRef.current = cancelPending
  }, [])

  const startSession = (
    pointerId: number,
    pointerType: string,
    origin: { x: number; y: number },
    payload: T,
    coverSrc: string | null
  ): void => {
    window.getSelection()?.removeAllRanges()
    optionsRef.current.onDragStart?.()
    const latest = { ...origin }
    let frame = 0

    function update(): void {
      const target = optionsRef.current.resolveTarget(latest.x, latest.y)
      const current = sessionRef.current
      if (current) commit({ ...current, x: latest.x, y: latest.y, target })
    }

    function teardown(): void {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('touchmove', onTouchMove, touchCapture)
      window.removeEventListener('touchend', onTouchEnd, touchCapture)
      window.removeEventListener('touchcancel', onCancel, touchCapture)
      window.removeEventListener('contextmenu', blockEvent, touchCapture)
      window.removeEventListener('selectstart', blockEvent, touchCapture)
      window.cancelAnimationFrame(frame)
      teardownRef.current = null
    }

    function finish(drop: boolean): void {
      teardown()
      const current = sessionRef.current
      commit(null)
      if (!drop) return
      const suppressClick = (clickEvent: Event): void => {
        clickEvent.preventDefault()
        clickEvent.stopPropagation()
      }
      window.addEventListener('click', suppressClick, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', suppressClick, touchCapture), 200)
      window.addEventListener('contextmenu', blockEvent, touchCapture)
      window.setTimeout(() => window.removeEventListener('contextmenu', blockEvent, touchCapture), 400)
      if (current?.target) optionsRef.current.onDrop(current.payload, current.target)
    }

    function onMove(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId) return
      latest.x = moveEvent.clientX
      latest.y = moveEvent.clientY
      update()
    }

    function onUp(upEvent: PointerEvent): void {
      if (upEvent.pointerId === pointerId) finish(true)
    }

    function onTouchMove(touchEvent: TouchEvent): void {
      touchEvent.preventDefault()
      const touch = touchEvent.touches[0]
      if (!touch) return
      latest.x = touch.clientX
      latest.y = touch.clientY
      update()
    }

    function onTouchEnd(touchEvent: TouchEvent): void {
      if (touchEvent.touches.length === 0) finish(true)
    }

    function onCancel(): void {
      finish(false)
    }

    function onKey(keyEvent: KeyboardEvent): void {
      if (keyEvent.key === 'Escape') finish(false)
    }

    function tick(): void {
      const container = optionsRef.current.scrollContainer?.()
      if (container) {
        const rect = container.getBoundingClientRect()
        let step = 0
        if (latest.y < rect.top + EDGE_ZONE) {
          step = -EDGE_STEP * Math.min(1, (rect.top + EDGE_ZONE - latest.y) / EDGE_ZONE)
        } else if (latest.y > rect.bottom - EDGE_ZONE) {
          step = EDGE_STEP * Math.min(1, (latest.y - (rect.bottom - EDGE_ZONE)) / EDGE_ZONE)
        }
        if (step) {
          const before = container.scrollTop
          container.scrollTop += step
          if (container.scrollTop !== before) update()
        }
      }
      frame = window.requestAnimationFrame(tick)
    }

    commit({ payload, coverSrc, x: origin.x, y: origin.y, target: optionsRef.current.resolveTarget(origin.x, origin.y) })
    window.addEventListener('blur', onCancel)
    window.addEventListener('keydown', onKey)
    window.addEventListener('contextmenu', blockEvent, touchCapture)
    window.addEventListener('selectstart', blockEvent, touchCapture)
    if (pointerType === 'touch') {
      window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true })
      window.addEventListener('touchend', onTouchEnd, touchCapture)
      window.addEventListener('touchcancel', onCancel, touchCapture)
    } else {
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
    }
    teardownRef.current = teardown
    frame = window.requestAnimationFrame(tick)
  }

  return { session, begin }
}
