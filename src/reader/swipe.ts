export interface SwipeOptions {
  onSwipe: (direction: 'left' | 'right') => void
  /** Called for a tap (a touch or click that didn't move). */
  onTap?: (event: PointerEvent) => void
  /** Return false while horizontal swipes should scroll instead (e.g. a zoomed-in page). */
  enabled?: () => boolean
}

const MIN_DISTANCE = 50
const MAX_TIME = 800
const TAP_SLOP = 10

/** Classifies a finished gesture. Exported for tests. */
export function classifyGesture(dx: number, dy: number, ms: number): 'left' | 'right' | 'tap' | null {
  if (Math.abs(dx) < TAP_SLOP && Math.abs(dy) < TAP_SLOP && ms < 500) return 'tap'
  if (ms > MAX_TIME || Math.abs(dx) < MIN_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) return null
  return dx < 0 ? 'left' : 'right'
}

/** Detects horizontal swipes and taps on an element. Returns a function that stops it. */
export function detectSwipes(element: HTMLElement, options: SwipeOptions): () => void {
  let start: { x: number; y: number; t: number; id: number } | null = null

  const down = (e: PointerEvent) => {
    if (!e.isPrimary || e.button > 0) return
    start = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId }
  }
  const up = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return
    const kind = classifyGesture(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t)
    start = null
    if (kind === 'tap') options.onTap?.(e)
    else if (kind && e.pointerType !== 'mouse' && (options.enabled?.() ?? true)) options.onSwipe(kind)
  }
  const cancel = () => (start = null)

  element.addEventListener('pointerdown', down)
  element.addEventListener('pointerup', up)
  element.addEventListener('pointercancel', cancel)
  return () => {
    element.removeEventListener('pointerdown', down)
    element.removeEventListener('pointerup', up)
    element.removeEventListener('pointercancel', cancel)
  }
}
