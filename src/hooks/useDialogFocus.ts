import { useEffect, useRef, type RefObject } from "react"

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'

/** 模块级嵌套弹窗焦点栈：仅栈顶弹窗拦截 Tab，且后台弹窗卸载时绝不抢夺顶层弹窗焦点。 */
const activeTrapStack: Array<{ token: symbol; panelRef: RefObject<HTMLElement | null> }> = []

function isTopTrap(token: symbol): boolean {
  return activeTrapStack.length > 0 && activeTrapStack[activeTrapStack.length - 1].token === token
}

function visibleFocusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute("disabled")) return false
    if (el.offsetParent !== null) return true
    if (typeof window === "undefined") return false
    const style = window.getComputedStyle(el)
    return style.position === "fixed" && style.display !== "none" && style.visibility !== "hidden"
  })
}

/**
 * 统一的弹窗/抽屉焦点管理：打开时聚焦指定元素或面板容器，Tab/Shift+Tab 在最顶层面板内循环，关闭时恢复原焦点。
 */
export function useDialogFocus(
  open: boolean,
  panelRef: RefObject<HTMLElement | null>,
  initialFocusRef?: RefObject<HTMLElement | null>,
) {
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    const trapToken = Symbol("dialog-focus-trap")
    activeTrapStack.push({ token: trapToken, panelRef })
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    const frame = window.requestAnimationFrame(() => {
      if (!isTopTrap(trapToken)) return
      const target = initialFocusRef?.current ?? panelRef.current
      if (target) target.focus({ preventScroll: true })
    })

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return
      if (!isTopTrap(trapToken)) return
      const container = panelRef.current
      if (!container) return
      const items = visibleFocusables(container)
      if (items.length === 0) {
        e.preventDefault()
        container.focus({ preventScroll: true })
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey) {
        if (active === first || active === container || !container.contains(active)) {
          e.preventDefault()
          last.focus()
        }
      } else if (active === last || !container.contains(active)) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener("keydown", onKeyDown)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener("keydown", onKeyDown)
      const idx = activeTrapStack.findIndex((entry) => entry.token === trapToken)
      const wasTop = idx >= 0 && idx === activeTrapStack.length - 1
      if (idx >= 0) activeTrapStack.splice(idx, 1)
      const prev = previousFocusRef.current
      previousFocusRef.current = null
      if (!wasTop) return
      window.requestAnimationFrame(() => {
        if (activeTrapStack.length > 0) {
          const nextTopPanel = activeTrapStack[activeTrapStack.length - 1].panelRef.current
          if (nextTopPanel && nextTopPanel.isConnected && !nextTopPanel.contains(document.activeElement)) {
            nextTopPanel.focus({ preventScroll: true })
          }
          return
        }
        if (prev && prev.isConnected) prev.focus({ preventScroll: true })
      })
    }
  }, [open, panelRef, initialFocusRef])
}
