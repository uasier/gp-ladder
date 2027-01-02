import { useEffect, useLayoutEffect, useRef, useState } from "react"
import "./StockContextMenu.css"
import { useIsMobile } from "../hooks/useIsMobile"
import { TonghuashunButton } from "./TonghuashunButton"

type Props = {
  x: number
  y: number
  name: string
  code: string
  onAnalyze: () => void
  analyzeLabel?: string
  watched?: boolean
  onWatch?: () => void
  onDetail: () => void
  onClose: () => void
}

const MASK_DISMISS_GRACE_MS = 360

export function StockContextMenu({
  x,
  y,
  name,
  code,
  onAnalyze,
  analyzeLabel = "短线分析",
  watched = false,
  onWatch,
  onDetail,
  onClose,
}: Props) {
  const isMobile = useIsMobile()
  const menuRef = useRef<HTMLDivElement>(null)
  const mountedAtRef = useRef(Date.now())
  const restoreFocusRef = useRef(true)
  const [pos, setPos] = useState(() => ({
    left: Math.max(8, Math.min(x, window.innerWidth - 220)),
    top: Math.max(8, Math.min(y, window.innerHeight - 240)),
  }))

  useLayoutEffect(() => {
    const syncPos = () => {
      const el = menuRef.current
      if (!el) return
      const width = el.offsetWidth || el.getBoundingClientRect().width
      const height = el.offsetHeight || el.getBoundingClientRect().height
      const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
      const top = Math.max(8, Math.min(y, window.innerHeight - height - 8))
      setPos({ left, top })
    }
    syncPos()
    window.addEventListener("resize", syncPos)
    return () => window.removeEventListener("resize", syncPos)
  }, [x, y, isMobile, onWatch])

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].filter(
      (el) => el.offsetParent !== null,
    )
    items[0]?.focus({ preventScroll: true })
    return () => {
      if (restoreFocusRef.current && previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  function handleMaskDismiss() {
    // 移动端长按 480ms 弹出菜单后，浏览器可能滞后 20–150ms 补发原生 contextmenu/click，避免误关菜单；桌面端立即响应关闭
    if (isMobile && Date.now() - mountedAtRef.current < MASK_DISMISS_GRACE_MS) return
    onClose()
  }

  function handleMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].filter(
      (el) => el.offsetParent !== null,
    )
    if (!items.length) return
    const idx = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === "ArrowDown") {
      e.preventDefault()
      e.stopPropagation()
      items[(idx + 1 + items.length) % items.length]?.focus()
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      e.stopPropagation()
      items[idx <= 0 ? items.length - 1 : idx - 1]?.focus()
    } else if (e.key === "Home") {
      e.preventDefault()
      e.stopPropagation()
      items[0]?.focus()
    } else if (e.key === "End") {
      e.preventDefault()
      e.stopPropagation()
      items[items.length - 1]?.focus()
    } else if (e.key === "Tab") {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
  }

  return (
    <>
      <div
        className="ctx-mask"
        onClick={handleMaskDismiss}
        onContextMenu={(e) => {
          e.preventDefault()
          handleMaskDismiss()
        }}
      />
      <div
        ref={menuRef}
        className="ctx-menu"
        style={{ left: pos.left, top: pos.top }}
        role="menu"
        aria-label={`${name || code} 快捷操作`}
        onKeyDown={handleMenuKeyDown}
      >
        <div className="ctx-title">
          <span>{name}</span>
          <span className="muted code">{code}</span>
        </div>
        {onWatch ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              restoreFocusRef.current = false
              onWatch()
            }}
          >
            <svg
              className={watched ? "ctx-star-on" : undefined}
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill={watched ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="2"
            >
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
            {watched ? "编辑自选" : "加入自选"}
          </button>
        ) : null}
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            restoreFocusRef.current = false
            onAnalyze()
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
          </svg>
          {analyzeLabel}
        </button>
        <TonghuashunButton code={code} name={name} label="打开同花顺" role="menuitem" onOpen={onClose} />
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            restoreFocusRef.current = false
            onDetail()
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
          查看标的详情
        </button>
        {isMobile ? (
          <button type="button" role="menuitem" className="ctx-cancel-btn" onClick={onClose}>
            取消
          </button>
        ) : null}
      </div>
    </>
  )
}
