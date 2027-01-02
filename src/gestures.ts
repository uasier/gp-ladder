import type { AppPage } from "./types"

export const MOBILE_PAGE_ORDER: readonly AppPage[] = ["lxsz", "zt", "strategy", "watch"]

export const MOBILE_PAGE_LABELS: Record<AppPage, string> = {
  lxsz: "连涨天梯",
  zt: "涨停天梯",
  jjzt: "策略",
  strategy: "策略",
  watch: "自选池",
}

export const PULL_REFRESH_THRESHOLD_PX = 54
export const PULL_REFRESH_MAX_PX = 84
export const EDGE_SWIPE_ZONE_PX = 28

export function triggerHaptic(ms = 10): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return
  try {
    navigator.vibrate(ms)
  } catch {
    // 忽略无震动权限或不支持设备
  }
}

/** 橡皮筋阻尼位移：平滑收敛到 max，避免线性拉扯生硬。 */
export function dampedOffset(rawPx: number, maxPx: number): number {
  if (rawPx <= 0 || maxPx <= 0) return 0
  return Math.min(maxPx, Math.round(maxPx * (1 - Math.exp(-rawPx / (maxPx * 1.85)))))
}

export function shouldDismissSheet(
  dragY: number,
  elapsedMs: number,
  distanceThreshold = 80,
  flickDistance = 42,
  flickMaxMs = 260,
): boolean {
  if (dragY >= distanceThreshold) return true
  return dragY >= flickDistance && elapsedMs > 0 && elapsedMs <= flickMaxMs
}

export function shouldTriggerHorizontalSwipe(
  dx: number,
  dy: number,
  elapsedMs: number,
  distanceThreshold = 68,
  flickDistance = 44,
  flickMaxMs = 260,
  directionRatio = 1.45,
): "left" | "right" | null {
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX <= absY * directionRatio) return null
  const passed = absX >= distanceThreshold || (absX >= flickDistance && elapsedMs > 0 && elapsedMs <= flickMaxMs)
  if (!passed) return null
  return dx < 0 ? "left" : "right"
}

/** 根据滑动方向计算相邻一级板块：左滑去下一个板块，右滑回上一个板块。 */
export function adjacentMobilePage(
  current: AppPage,
  swipeDirection: "left" | "right",
): AppPage | null {
  const normalized: AppPage = current === "jjzt" ? "strategy" : current
  const idx = MOBILE_PAGE_ORDER.indexOf(normalized)
  if (idx < 0) return null
  const nextIdx = swipeDirection === "left" ? idx + 1 : idx - 1
  if (nextIdx < 0 || nextIdx >= MOBILE_PAGE_ORDER.length) return null
  return MOBILE_PAGE_ORDER[nextIdx]
}

/** 双指捏合缩放周期：双指张开（ratio >= 1.24）切更短周期放大，双指捏拢（ratio <= 0.80）切更长周期缩小。 */
export function stepPinchSpan<T>(spans: readonly T[], current: T, ratio: number): T | null {
  if (!Number.isFinite(ratio) || ratio <= 0) return null
  const idx = spans.indexOf(current)
  if (idx < 0) return null
  if (ratio >= 1.24 && idx > 0) return spans[idx - 1]
  if (ratio <= 0.8 && idx < spans.length - 1) return spans[idx + 1]
  return null
}

export function touchDistance(
  a: { clientX: number; clientY: number },
  b: { clientX: number; clientY: number },
): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function toElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target
  if (typeof Node !== "undefined" && target instanceof Node) return target.parentElement
  return null
}

function parentElementOf(node: Element): Element | null {
  if (node.parentElement) return node.parentElement
  return node.parentNode instanceof Element ? node.parentNode : null
}

/** 检查触摸起点是否位于横向滚动容器、输入控件或显式禁用横向手势的区域内，避免手势冲突。 */
export function hasHorizontalScrollAncestor(
  target: EventTarget | null,
  boundary: HTMLElement | null,
): boolean {
  let node = toElement(target)
  while (node && node !== boundary) {
    const tag = node.tagName.toUpperCase()
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
    const ignore = node.getAttribute("data-gesture-ignore")
    if (ignore === "horizontal" || ignore === "all") return true
    if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 4) {
      const style = typeof window !== "undefined" ? window.getComputedStyle?.(node) : null
      const ox = style?.overflowX
      if (ox === "auto" || ox === "scroll" || ox === "overlay") return true
    }
    node = parentElementOf(node)
  }
  return false
}

/** 检查触摸起点是否处于已有横向偏移或输入控件中（用于边缘右滑呼出侧栏的温和避让）。 */
export function hasScrolledHorizontalOrInputAncestor(
  target: EventTarget | null,
  boundary: HTMLElement | null,
): boolean {
  let node = toElement(target)
  while (node && node !== boundary) {
    const tag = node.tagName.toUpperCase()
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
    const ignore = node.getAttribute("data-gesture-ignore")
    if (ignore === "horizontal" || ignore === "all") return true
    if (node instanceof HTMLElement && node.scrollLeft > 2) return true
    node = parentElementOf(node)
  }
  return false
}

/** 检查触摸起点下方是否存在已向下滚动的内层容器，防止下拉刷新抢占内层滚动回顶。 */
export function hasScrolledVerticalAncestor(
  target: EventTarget | null,
  boundary: HTMLElement | null,
): boolean {
  let node = toElement(target)
  while (node && node !== boundary) {
    const ignore = node.getAttribute("data-gesture-ignore")
    if (ignore === "pull" || ignore === "all") return true
    if (node instanceof HTMLElement && node.scrollTop > 1) return true
    node = parentElementOf(node)
  }
  return false
}

export function isInteractiveTouchTarget(target: EventTarget | null): boolean {
  const el = toElement(target)
  if (!el) return false
  return Boolean(el.closest("button, a, input, select, textarea, label"))
}
