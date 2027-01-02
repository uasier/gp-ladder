import { useEffect, useRef, useState } from "react"
import "./AnalyzeFloat.css"
import { useCopyFeedback } from "../hooks/useCopyFeedback"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import type { AnalyzeResult, BoardKind } from "../types"
import { AnalysisArticle } from "./AnalysisArticle"

type Props = {
  open: boolean
  loading: boolean
  streamText?: string
  error: string | null
  result: AnalyzeResult | null
  title: string
  board?: BoardKind
  trapFocus?: boolean
  onClose: () => void
  onCancel?: () => void
  onRetry: () => void
}

/** 流式输出阶段剥离末尾正在生成的 <!--GP_SCORE:... 标记，避免原始注释闪现。 */
export function stripStreamingScoreTail(text: string): string {
  const markerIdx = text.lastIndexOf("<!--GP_SCORE")
  if (markerIdx !== -1) return text.slice(0, markerIdx).trimEnd()
  const partialIdx = text.lastIndexOf("<!--")
  if (partialIdx !== -1 && text.length - partialIdx <= 20) {
    const tail = text.slice(partialIdx)
    if ("<!--GP_SCORE:".startsWith(tail)) {
      return text.slice(0, partialIdx).trimEnd()
    }
  }
  return text
}

const SCENE_NAMES: Record<BoardKind, { name: string; tag: string }> = {
  lxsz: { name: "连涨动能模型", tag: "连涨短线" },
  zt: { name: "涨停接力模型", tag: "连板硬度" },
  jjzt: { name: "竞价弱转强模型", tag: "昨强今红" },
}

const MIN_VISIBLE_HEIGHT = 232

function clampPos(x: number, y: number, panelWidth?: number) {
  const w = panelWidth && panelWidth > 0 ? panelWidth : Math.min(540, Math.max(280, window.innerWidth - 28))
  return {
    x: Math.max(8, Math.min(Math.max(8, window.innerWidth - w - 8), x)),
    y: Math.max(8, Math.min(Math.max(8, window.innerHeight - MIN_VISIBLE_HEIGHT), y)),
  }
}

export function AnalyzeFloat({
  open,
  loading,
  streamText = "",
  error,
  result,
  title,
  board = "lxsz",
  trapFocus,
  onClose,
  onCancel,
  onRetry,
}: Props) {
  const isMobile = useIsMobile()
  const panel = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: 48, y: 72 })
  const [wide, setWide] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [maskCloseHint, setMaskCloseHint] = useState(false)
  const stickToBottomRef = useRef(true)
  const hadStreamRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const programmaticScrollRef = useRef(false)
  const wasOpenRef = useRef(false)
  const posRef = useRef(pos)
  posRef.current = pos
  const drag = useRef<{ pointerId: number; startX: number; startY: number; baseX: number; baseY: number; lastX: number; lastY: number } | null>(null)
  const rafRef = useRef<number | null>(null)
  const { copied, failed: copyFailed, copy } = useCopyFeedback(2000, `${open}-${title}`)

  const sceneInfo = SCENE_NAMES[board] || SCENE_NAMES.lxsz

  useEffect(() => {
    if (!open || !loading) {
      setElapsedSec(0)
      return
    }
    const startedAt = Date.now()
    setElapsedSec(0)
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [open, loading, title])

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      hadStreamRef.current = false
      setMaskCloseHint(false)
      setShowScrollBottom(false)
      stickToBottomRef.current = true
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    const targetW = wide ? 740 : 540
    const width = Math.min(targetW, Math.max(280, window.innerWidth - 28))
    // 宽屏分屏模式下优先错开右侧 404px 详情抽屉，避免遮挡 K 线与筹码卡
    const preferLeftOfInspector = window.innerWidth >= 1180 && window.innerWidth - width - 424 >= 16
    setPos({
      x: preferLeftOfInspector
        ? window.innerWidth - width - 424
        : Math.max(8, window.innerWidth - width - 16),
      y: 64,
    })
  }, [open, wide])

  useEffect(() => {
    if (!open) return
    if (loading) {
      hadStreamRef.current = false
      stickToBottomRef.current = true
      setShowScrollBottom(false)
      if (bodyRef.current) {
        programmaticScrollRef.current = true
        bodyRef.current.scrollTop = 0
        lastScrollTopRef.current = 0
        window.requestAnimationFrame(() => {
          programmaticScrollRef.current = false
        })
      }
    } else {
      setMaskCloseHint(false)
      setShowScrollBottom(false)
      stickToBottomRef.current = true
    }
  }, [open, loading, title])

  useEffect(() => {
    if (!open || loading || !result) return
    // 流式输出自然收尾时保留用户当前阅读位置，避免内容瞬间弹回顶部打断阅读
    if (hadStreamRef.current) {
      hadStreamRef.current = false
      return
    }
    if (bodyRef.current) {
      programmaticScrollRef.current = true
      bodyRef.current.scrollTop = 0
      lastScrollTopRef.current = 0
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false
      })
    }
  }, [open, loading, result])

  useEffect(() => {
    if (!open) return
    const onResize = () => {
      setPos((cur) => clampPos(cur.x, cur.y, panel.current?.offsetWidth))
    }
    const finishDrag = () => {
      if (!drag.current) return
      const final = clampPos(drag.current.lastX, drag.current.lastY, panel.current?.offsetWidth)
      drag.current = null
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      if (panel.current) panel.current.style.transform = ""
      setPos(final)
    }
    window.addEventListener("resize", onResize)
    window.addEventListener("blur", finishDrag)
    return () => {
      finishDrag()
      window.removeEventListener("resize", onResize)
      window.removeEventListener("blur", finishDrag)
    }
  }, [open])

  function handleCopy() {
    if (!result?.analysis) return
    const header = [
      `# ${title}（${sceneInfo.name}）`,
      result.score != null
        ? `短线评分：${result.score} 分${result.scoreLabel ? ` · ${result.scoreLabel}` : ""}`
        : result.scoreLabel || "",
      result.scoreReason || "",
    ]
      .filter(Boolean)
      .join("\n")
    void copy(`${header}\n\n${result.analysis}`)
  }

  function toggleWide() {
    setWide((prev) => {
      const next = !prev
      const nextW = Math.min(next ? 740 : 540, Math.max(280, window.innerWidth - 28))
      setPos((cur) => clampPos(cur.x, cur.y, nextW))
      return next
    })
  }

  const visibleStreamText = loading ? stripStreamingScoreTail(streamText) : ""
  const effectiveTrapFocus = trapFocus ?? isMobile

  useDialogFocus(open && effectiveTrapFocus, panel)
  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: !loading,
    onDismiss: onClose,
    onBlocked: () => setMaskCloseHint(true),
  })

  useEffect(() => {
    if (!loading || !visibleStreamText) return
    hadStreamRef.current = true
    const el = bodyRef.current
    if (!el) return
    if (stickToBottomRef.current) {
      programmaticScrollRef.current = true
      el.scrollTop = el.scrollHeight
      lastScrollTopRef.current = el.scrollTop
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false
      })
    } else {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight
      setShowScrollBottom(dist > 24)
    }
  }, [loading, visibleStreamText])

  if (!open) return null

  const score = result?.score ?? null
  const tone = scoreTone(score)
  const isPartialStop = !loading && result?.scoreLabel === "已手动停止（部分结果）"

  return (
    <>
      {isMobile ? (
        <div
          className="analyze-mobile-mask"
          style={sheetSwipe.maskStyle}
          onClick={() => {
            if (loading) {
              setMaskCloseHint(true)
              return
            }
            onClose()
          }}
        />
      ) : null}
      <div
        ref={panel}
        className={`analyze-float${wide ? " is-wide" : ""}`}
        style={
          isMobile
            ? sheetSwipe.sheetStyle
            : {
                left: pos.x,
                top: pos.y,
                maxHeight: `min(84vh, 840px, max(220px, calc(100vh - ${pos.y}px - 12px)))`,
              }
        }
        role="dialog"
        aria-modal={effectiveTrapFocus || undefined}
        aria-label="DeepSeek 分析"
        tabIndex={-1}
      >
        <div className="sheet-grab-bar is-flush" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header
          className="analyze-float-bar"
          style={{ touchAction: "none" }}
          {...(isMobile ? sheetSwipe.handleTouchProps : {})}
          onPointerDown={(e) => {
            if (isMobile) return
            if (e.pointerType === "mouse" && e.button !== 0) return
          if ((e.target as HTMLElement).closest("button")) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            baseX: posRef.current.x,
            baseY: posRef.current.y,
            lastX: posRef.current.x,
            lastY: posRef.current.y,
          }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || d.pointerId !== e.pointerId) return
          const next = clampPos(
            d.baseX + (e.clientX - d.startX),
            d.baseY + (e.clientY - d.startY),
            panel.current?.offsetWidth,
          )
          d.lastX = next.x
          d.lastY = next.y
          if (rafRef.current == null) {
            rafRef.current = window.requestAnimationFrame(() => {
              rafRef.current = null
              const cur = drag.current
              if (cur && panel.current) {
                panel.current.style.transform = `translate3d(${cur.lastX - cur.baseX}px, ${cur.lastY - cur.baseY}px, 0)`
              }
            })
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d || d.pointerId !== e.pointerId) return
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId)
          }
          const final = clampPos(d.lastX, d.lastY, panel.current?.offsetWidth)
          drag.current = null
          if (rafRef.current != null) {
            window.cancelAnimationFrame(rafRef.current)
            rafRef.current = null
          }
          if (panel.current) panel.current.style.transform = ""
          setPos(final)
        }}
        onPointerCancel={(e) => {
          const d = drag.current
          if (!d || d.pointerId !== e.pointerId) return
          const final = clampPos(d.lastX, d.lastY, panel.current?.offsetWidth)
          drag.current = null
          if (rafRef.current != null) {
            window.cancelAnimationFrame(rafRef.current)
            rafRef.current = null
          }
          if (panel.current) panel.current.style.transform = ""
          setPos(final)
        }}
      >
        <div className="analyze-float-title">
          <div className="analyze-float-kicker">
            {!isMobile ? (
              <svg
                className="analyze-drag-grip"
                width="10"
                height="12"
                viewBox="0 0 10 14"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="2.5" cy="2.5" r="1.2" />
                <circle cx="7.5" cy="2.5" r="1.2" />
                <circle cx="2.5" cy="7" r="1.2" />
                <circle cx="7.5" cy="7" r="1.2" />
                <circle cx="2.5" cy="11.5" r="1.2" />
                <circle cx="7.5" cy="11.5" r="1.2" />
              </svg>
            ) : null}
            <span>DeepSeek · {sceneInfo.name}</span>
            <span className="badge" style={{ fontSize: 9.5, padding: "0 5px", textTransform: "none" }}>
              {sceneInfo.tag}
            </span>
          </div>
          <strong>{title}</strong>
        </div>
        <div className="analyze-float-actions">
          {result?.analysis && !loading ? (
            <button
              type="button"
              className="btn analyze-act-btn"
              onClick={handleCopy}
              title="复制分析报告内容"
            >
              {copied ? (
                <>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  已复制
                </>
              ) : copyFailed ? (
                "复制失败"
              ) : (
                <>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                  {isMobile ? "复制" : "复制分析"}
                </>
              )}
            </button>
          ) : null}
          {!loading && result && !error ? (
            <button
              type="button"
              className={`${isPartialStop ? "btn primary" : "btn"} analyze-act-btn`}
              onClick={onRetry}
              title={isPartialStop ? "重新生成完整 AI 短线研判" : "基于当前行情重新运行 AI 分析"}
            >
              {isPartialStop ? "重新生成" : isMobile ? "重跑" : "重新分析"}
            </button>
          ) : null}
          {loading && onCancel ? (
            <button
              type="button"
              className="btn analyze-act-btn"
              onClick={onCancel}
              title="停止生成并保留已输出内容"
            >
              停止生成
            </button>
          ) : null}
          {!isMobile ? (
            <button
              type="button"
              className={`btn analyze-act-btn${wide ? " is-wide-on" : ""}`}
              aria-pressed={wide}
              onClick={toggleWide}
              title={wide ? "切回标准浮窗宽度 (540px)" : "切换宽屏阅读宽度 (740px)"}
            >
              {wide ? "标准" : "宽屏"}
            </button>
          ) : null}
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="关闭"
            title="关闭 (Esc)"
          >
            ✕
          </button>
        </div>
      </header>
      {maskCloseHint && loading ? (
        <div className="analyze-stream-guard-hint" role="status">
          AI 正在流式生成中，如需中止请点右上角「停止生成」或「关闭」。
        </div>
      ) : null}
      <div className="analyze-float-score">
        <div className={`score-ring ${tone}`}>
          <em>{loading ? "…" : score == null ? "--" : score}</em>
          <span>短线评分</span>
        </div>
        <div className="score-meta">
          <div className="score-label">
            {loading
              ? `${visibleStreamText ? "实时生成中…" : "深度研判中…"}${elapsedSec > 0 ? ` (${elapsedSec}s)` : ""}`
              : result?.scoreLabel
                ? result.scoreLabel
                : error
                  ? "未完成评分"
                  : "待评分"}
          </div>
          {!loading ? (
            <div className="muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span>{result?.scoreReason || "短线博弈研判"}</span>
              {result?.model ? (
                <span className="badge" style={{ fontSize: 10, padding: "0 6px" }}>
                  {result.model}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 11.5 }}>
              {visibleStreamText
                ? `已流式输出 ${visibleStreamText.length} 字，完成后自动解析短线评分`
                : "正在连接模型并流式生成短线研判（推理模型首字稍慢）"}
            </div>
          )}
        </div>
      </div>
      <div
        ref={bodyRef}
        className="analyze-float-body"
        onScroll={(e) => {
          const el = e.currentTarget
          if (programmaticScrollRef.current) {
            lastScrollTopRef.current = el.scrollTop
            return
          }
          const prevTop = lastScrollTopRef.current
          lastScrollTopRef.current = el.scrollTop
          if (!loading) return
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight
          if (el.scrollTop < prevTop - 1) {
            stickToBottomRef.current = false
            setShowScrollBottom(dist > 12)
          } else if (dist < 24) {
            stickToBottomRef.current = true
            setShowScrollBottom(false)
          } else if (!stickToBottomRef.current) {
            setShowScrollBottom(true)
          }
        }}
      >
        {loading ? (
          <div className="an-loading">
            <div className="an-loading-bar" />
            {visibleStreamText ? (
              <div className="an-streaming-wrap">
                <AnalysisArticle text={visibleStreamText} streaming />
                <span className="an-stream-cursor" aria-hidden="true" />
              </div>
            ) : null}
          </div>
        ) : error ? (
          <div className="analyze-error" role="alert">
            <p>{error}</p>
            <button type="button" className="btn primary" onClick={onRetry}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                <path d="M16 16h5v5" />
              </svg>
              重试分析
            </button>
          </div>
        ) : (
          <AnalysisArticle text={result?.analysis || ""} />
        )}
        {showScrollBottom ? (
          <button
            type="button"
            className="an-scroll-bottom-btn"
            onClick={() => {
              stickToBottomRef.current = true
              setShowScrollBottom(false)
              if (bodyRef.current) {
                programmaticScrollRef.current = true
                bodyRef.current.scrollTop = bodyRef.current.scrollHeight
                lastScrollTopRef.current = bodyRef.current.scrollTop
                window.requestAnimationFrame(() => {
                  programmaticScrollRef.current = false
                })
              }
            }}
          >
            回到底部 ↓
          </button>
        ) : null}
      </div>
      </div>
    </>
  )
}

function scoreTone(score: number | null): string {
  if (score == null) return "unknown"
  if (score >= 75) return "good"
  if (score >= 55) return "mid"
  return "bad"
}
