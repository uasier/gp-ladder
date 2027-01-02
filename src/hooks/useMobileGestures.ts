import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type TouchEvent as ReactTouchEvent } from "react"
import {
  EDGE_SWIPE_ZONE_PX,
  MOBILE_PAGE_LABELS,
  PULL_REFRESH_MAX_PX,
  PULL_REFRESH_THRESHOLD_PX,
  adjacentMobilePage,
  dampedOffset,
  hasHorizontalScrollAncestor,
  hasScrolledHorizontalOrInputAncestor,
  hasScrolledVerticalAncestor,
  isInteractiveTouchTarget,
  shouldDismissSheet,
  shouldTriggerHorizontalSwipe,
  triggerHaptic,
} from "../gestures"
import type { AppPage } from "../types"

export type SheetSwipeOptions = {
  enabled: boolean
  canDismiss?: boolean
  onDismiss: () => void
  onBlocked?: () => void
}

/** 移动端底部弹窗通用下拉关闭手势（绑定到顶栏/拖拽把手，不影响弹窗正文滚动）。 */
export function useSheetSwipeClose({
  enabled,
  canDismiss = true,
  onDismiss,
  onBlocked,
}: SheetSwipeOptions) {
  const [dragY, setDragY] = useState(0)
  const dragYRef = useRef(0)
  const startRef = useRef<{
    x: number
    y: number
    at: number
    locked: "pending" | "vertical" | "ignore"
    peakDy: number
  } | null>(null)
  const optsRef = useRef({ enabled, canDismiss, onDismiss, onBlocked })
  optsRef.current = { enabled, canDismiss, onDismiss, onBlocked }

  useEffect(() => {
    if (!enabled) {
      startRef.current = null
      dragYRef.current = 0
      setDragY(0)
    }
  }, [enabled])

  const handlers = useMemo(
    () => ({
      onTouchStart: (e: ReactTouchEvent) => {
        if (!optsRef.current.enabled) return
        if (e.touches.length !== 1) {
          startRef.current = null
          dragYRef.current = 0
          setDragY(0)
          return
        }
        if (isInteractiveTouchTarget(e.target)) return
        const t = e.touches[0]
        if (!t) return
        dragYRef.current = 0
        startRef.current = { x: t.clientX, y: t.clientY, at: Date.now(), locked: "pending", peakDy: 0 }
      },
      onTouchMove: (e: ReactTouchEvent) => {
        const s = startRef.current
        if (!s || s.locked === "ignore") return
        if (e.touches.length !== 1) {
          startRef.current = null
          dragYRef.current = 0
          setDragY(0)
          return
        }
        const t = e.touches[0]
        if (!t) return
        const dx = t.clientX - s.x
        const dy = t.clientY - s.y
        if (s.locked === "pending") {
          if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
          if (dy <= 0 || Math.abs(dx) > dy * 0.85) {
            s.locked = "ignore"
            return
          }
          s.locked = "vertical"
        }
        const maxDrag = optsRef.current.canDismiss ? 320 : 54
        const next = optsRef.current.canDismiss
          ? Math.max(0, Math.min(dy, maxDrag))
          : dampedOffset(dy, maxDrag)
        if (next > s.peakDy) s.peakDy = next
        dragYRef.current = next
        setDragY(next)
      },
      onTouchEnd: (e: ReactTouchEvent) => {
        const s = startRef.current
        if (!s) return
        const endTouch = e.changedTouches[0]
        const rawDy = endTouch ? Math.max(0, endTouch.clientY - s.y) : dragYRef.current
        const draggingBack = Boolean(endTouch && rawDy < s.peakDy - 12)
        const finalDy = s.locked === "vertical" ? Math.min(rawDy, 320) : 0
        const elapsed = Math.max(1, Date.now() - s.at)
        const wasVertical = s.locked === "vertical"
        startRef.current = null
        dragYRef.current = 0
        setDragY(0)
        if (!wasVertical || finalDy <= 0) return
        if (!optsRef.current.canDismiss) {
          if (rawDy >= 40 && !draggingBack) optsRef.current.onBlocked?.()
          return
        }
        if (shouldDismissSheet(finalDy, draggingBack ? 9999 : elapsed)) {
          triggerHaptic(8)
          optsRef.current.onDismiss()
        }
      },
      onTouchCancel: () => {
        startRef.current = null
        dragYRef.current = 0
        setDragY(0)
      },
    }),
    [],
  )

  const sheetStyle: CSSProperties | undefined =
    enabled && dragY > 0
      ? { transform: `translateY(${dragY}px)`, transition: "none" }
      : undefined
  const maskStyle: CSSProperties | undefined =
    enabled && dragY > 0
      ? { opacity: Math.max(0.1, 1 - dragY / 320), transition: "none" }
      : undefined

  return { dragY, dragging: dragY > 0, sheetStyle, maskStyle, handleTouchProps: handlers }
}

export type PullToRefreshOptions = {
  enabled: boolean
  containerRef: RefObject<HTMLElement | null>
  refreshing: boolean
  onRefresh: () => void
}

/** 移动端滚动容器顶部的下拉刷新手势，严格避让内层滚动容器与横向滑屏。 */
export function usePullToRefresh({
  enabled,
  containerRef,
  refreshing,
  onRefresh,
}: PullToRefreshOptions) {
  const [pullY, setPullY] = useState(0)
  const pullYRef = useRef(0)
  const hapticFiredRef = useRef(false)
  const stateRef = useRef({ enabled, refreshing, onRefresh })
  stateRef.current = { enabled, refreshing, onRefresh }

  useEffect(() => {
    const el = containerRef.current
    if (!enabled || !el) {
      pullYRef.current = 0
      setPullY(0)
      return
    }
    let startX = 0
    let startY = 0
    let mode: "idle" | "pending" | "pulling" | "ignore" = "idle"

    const reset = () => {
      mode = "idle"
      hapticFiredRef.current = false
      if (pullYRef.current !== 0) {
        pullYRef.current = 0
        setPullY(0)
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (!stateRef.current.enabled || stateRef.current.refreshing) return
      if (e.touches.length !== 1) {
        reset()
        return
      }
      if (el.scrollTop > 1) return
      if (hasScrolledVerticalAncestor(e.target, el)) return
      const t = e.touches[0]
      if (!t) return
      startX = t.clientX
      startY = t.clientY
      hapticFiredRef.current = false
      mode = "pending"
    }

    const onTouchMove = (e: TouchEvent) => {
      if (mode === "idle" || mode === "ignore") return
      if (e.touches.length !== 1 || stateRef.current.refreshing) {
        reset()
        return
      }
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - startX
      const dy = t.clientY - startY
      if (mode === "pending") {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (dy <= 0 || dy < Math.abs(dx) * 1.35 || el.scrollTop > 1) {
          mode = "ignore"
          return
        }
        mode = "pulling"
      }
      if (dy <= 0) {
        reset()
        return
      }
      if (e.cancelable) e.preventDefault()
      const next = dampedOffset(dy, PULL_REFRESH_MAX_PX)
      if (next >= PULL_REFRESH_THRESHOLD_PX && !hapticFiredRef.current) {
        hapticFiredRef.current = true
        triggerHaptic(8)
      } else if (next < PULL_REFRESH_THRESHOLD_PX - 6) {
        hapticFiredRef.current = false
      }
      if (next !== pullYRef.current) {
        pullYRef.current = next
        setPullY(next)
      }
    }

    const onTouchEnd = () => {
      const shouldRefresh = mode === "pulling" && pullYRef.current >= PULL_REFRESH_THRESHOLD_PX
      reset()
      if (shouldRefresh && !stateRef.current.refreshing) {
        stateRef.current.onRefresh()
      }
    }

    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: false })
    el.addEventListener("touchend", onTouchEnd, { passive: true })
    el.addEventListener("touchcancel", reset, { passive: true })
    return () => {
      reset()
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", onTouchEnd)
      el.removeEventListener("touchcancel", reset)
    }
  }, [enabled, containerRef])

  return {
    pullY,
    pulling: pullY > 0,
    ready: pullY >= PULL_REFRESH_THRESHOLD_PX,
  }
}

export type WorkspaceSwipeHint = {
  side: "left" | "right"
  label: string
  ready: boolean
}

export type WorkspaceSwipeOptions = {
  enabled: boolean
  containerRef: RefObject<HTMLElement | null>
  page: AppPage
  canOpenSidebar: boolean
  onOpenSidebar: () => void
  onChangePage: (next: AppPage) => void
}

/** 移动端主工作区横向手势：左边缘右滑呼出筛选栏，主内容区左右轻滑切换一级板块，自动避让横滚控件。 */
export function useWorkspaceSwipe({
  enabled,
  containerRef,
  page,
  canOpenSidebar,
  onOpenSidebar,
  onChangePage,
}: WorkspaceSwipeOptions) {
  const [hint, setHint] = useState<WorkspaceSwipeHint | null>(null)
  const hintRef = useRef<WorkspaceSwipeHint | null>(null)
  const stateRef = useRef({ enabled, page, canOpenSidebar, onOpenSidebar, onChangePage })
  stateRef.current = { enabled, page, canOpenSidebar, onOpenSidebar, onChangePage }

  useEffect(() => {
    const el = containerRef.current
    if (!enabled || !el) {
      hintRef.current = null
      setHint(null)
      return
    }
    let startX = 0
    let startY = 0
    let startAt = 0
    let mode: "idle" | "edge-sidebar" | "page-pending" | "page-swipe" | "ignore" = "idle"
    let hapticFired = false

    const updateHint = (next: WorkspaceSwipeHint | null) => {
      const cur = hintRef.current
      if (
        cur?.side === next?.side &&
        cur?.label === next?.label &&
        cur?.ready === next?.ready
      ) {
        return
      }
      hintRef.current = next
      setHint(next)
    }

    const reset = () => {
      mode = "idle"
      hapticFired = false
      updateHint(null)
    }

    const onTouchStart = (e: TouchEvent) => {
      if (!stateRef.current.enabled || e.touches.length !== 1) {
        reset()
        return
      }
      const t = e.touches[0]
      if (!t) return
      startX = t.clientX
      startY = t.clientY
      startAt = Date.now()
      hapticFired = false
      if (startX <= EDGE_SWIPE_ZONE_PX && stateRef.current.canOpenSidebar) {
        if (hasScrolledHorizontalOrInputAncestor(e.target, el)) {
          mode = "ignore"
          return
        }
        mode = "edge-sidebar"
        return
      }
      if (hasHorizontalScrollAncestor(e.target, el)) {
        mode = "ignore"
        return
      }
      mode = "page-pending"
    }

    const onTouchMove = (e: TouchEvent) => {
      if (mode === "idle" || mode === "ignore") return
      if (e.touches.length !== 1) {
        reset()
        return
      }
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - startX
      const dy = t.clientY - startY

      if (mode === "edge-sidebar") {
        if (Math.abs(dy) > Math.abs(dx) * 0.9 && Math.abs(dy) > 16) {
          reset()
          return
        }
        if (dx >= 18) {
          const ready = dx >= 48
          if (ready && !hapticFired) {
            hapticFired = true
            triggerHaptic(8)
          }
          updateHint({ side: "left", label: "筛选栏", ready })
        } else {
          updateHint(null)
        }
        return
      }

      if (mode === "page-pending") {
        if (Math.abs(dx) < 14 && Math.abs(dy) < 14) return
        if (Math.abs(dx) <= Math.abs(dy) * 1.45) {
          mode = "ignore"
          return
        }
        mode = "page-swipe"
      }

      const dir: "left" | "right" = dx < 0 ? "left" : "right"
      const targetPage = adjacentMobilePage(stateRef.current.page, dir)
      if (!targetPage || Math.abs(dx) < 22) {
        updateHint(null)
        return
      }
      const ready = Math.abs(dx) >= 68
      if (ready && !hapticFired) {
        hapticFired = true
        triggerHaptic(8)
      } else if (!ready) {
        hapticFired = false
      }
      updateHint({
        side: dir === "right" ? "left" : "right",
        label: MOBILE_PAGE_LABELS[targetPage],
        ready,
      })
    }

    const onTouchEnd = (e: TouchEvent) => {
      const curMode = mode
      const alreadyBuzzed = hapticFired
      const endTouch = e.changedTouches[0]
      const dx = endTouch ? endTouch.clientX - startX : 0
      const dy = endTouch ? endTouch.clientY - startY : 0
      const elapsed = Math.max(1, Date.now() - startAt)
      reset()

      if (curMode === "edge-sidebar") {
        if (dx >= 48 && Math.abs(dx) > Math.abs(dy) * 1.25 && stateRef.current.canOpenSidebar) {
          if (!alreadyBuzzed) triggerHaptic(8)
          stateRef.current.onOpenSidebar()
        }
        return
      }
      if (curMode === "page-swipe") {
        const dir = shouldTriggerHorizontalSwipe(dx, dy, elapsed, 68, 44, 260, 1.5)
        if (!dir) return
        const target = adjacentMobilePage(stateRef.current.page, dir)
        if (target) {
          if (!alreadyBuzzed) triggerHaptic(8)
          stateRef.current.onChangePage(target)
        }
      }
    }

    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: true })
    el.addEventListener("touchend", onTouchEnd, { passive: true })
    el.addEventListener("touchcancel", reset, { passive: true })
    return () => {
      reset()
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", onTouchEnd)
      el.removeEventListener("touchcancel", reset)
    }
  }, [enabled, containerRef])

  return { hint }
}
