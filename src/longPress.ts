import {
  useEffect,
  useMemo,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from "react"

export const LONG_PRESS_MS = 480
const MOVE_CANCEL_PX = 14

type Point = { x: number; y: number }

function clearTimer(timer: { current: number | null }) {
  if (timer.current != null) {
    window.clearTimeout(timer.current)
    timer.current = null
  }
}

/** 卡片/行上的长按：手机代替右键，桌面仍可用右键菜单。 */
export function useLongPress(onLongPress: (x: number, y: number) => void, ms = LONG_PRESS_MS) {
  const timer = useRef<number | null>(null)
  const resetTimer = useRef<number | null>(null)
  const activePointerId = useRef<number | null>(null)
  const consumed = useRef(false)
  const start = useRef<Point>({ x: 0, y: 0 })
  const cb = useRef(onLongPress)
  cb.current = onLongPress

  useEffect(
    () => () => {
      clearTimer(timer)
      clearTimer(resetTimer)
    },
    [],
  )

  return useMemo(() => {
    const cancel = () => {
      clearTimer(timer)
      activePointerId.current = null
    }
    const scheduleResetConsumed = () => {
      if (!consumed.current) return
      clearTimer(resetTimer)
      resetTimer.current = window.setTimeout(() => {
        resetTimer.current = null
        consumed.current = false
      }, 400)
    }
    return {
      onPointerDown: (e: ReactPointerEvent) => {
        consumed.current = false
        clearTimer(resetTimer)
        // 仅在触摸/手写笔上启用长按菜单；桌面端有右键与「…」按钮，避免按住鼠标左键或慢点击误弹菜单。
        if (e.pointerType === "mouse") return
        if (activePointerId.current != null && activePointerId.current !== e.pointerId) {
          cancel()
          return
        }
        activePointerId.current = e.pointerId
        start.current = { x: e.clientX, y: e.clientY }
        clearTimer(timer)
        timer.current = window.setTimeout(() => {
          timer.current = null
          consumed.current = true
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            try {
              navigator.vibrate(12)
            } catch {
              // 忽略无震动权限设备
            }
          }
          cb.current(start.current.x, start.current.y)
        }, ms)
      },
      onPointerMove: (e: ReactPointerEvent) => {
        if (timer.current == null || activePointerId.current !== e.pointerId) return
        const dx = e.clientX - start.current.x
        const dy = e.clientY - start.current.y
        if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) cancel()
      },
      onPointerUp: (e: ReactPointerEvent) => {
        if (activePointerId.current === e.pointerId) {
          cancel()
          scheduleResetConsumed()
        }
      },
      onPointerCancel: () => {
        cancel()
        scheduleResetConsumed()
      },
      onPointerLeave: () => {
        cancel()
        scheduleResetConsumed()
      },
      consumeClick: (e: SyntheticEvent) => {
        // 键盘 Enter/Space 触发的 click detail 为 0，不应被上次长按误吞。
        const nativeDetail = (e.nativeEvent as MouseEvent | undefined)?.detail
        if (nativeDetail === 0) {
          consumed.current = false
          return false
        }
        if (!consumed.current) return false
        e.preventDefault()
        e.stopPropagation()
        consumed.current = false
        clearTimer(resetTimer)
        return true
      },
    }
  }, [ms])
}
