import { memo, useEffect, useRef, useState } from "react"
import "./StockDrawer.css"
import { isTauri } from "../api"
import {
  dampedOffset,
  hasHorizontalScrollAncestor,
  hasScrolledVerticalAncestor,
  isInteractiveTouchTarget,
  shouldDismissSheet,
  shouldTriggerHorizontalSwipe,
  triggerHaptic,
} from "../gestures"
import { useAsyncStockResource } from "../hooks/useAsyncStockResource"
import { useCopyFeedback } from "../hooks/useCopyFeedback"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { clearStockKline, loadStockKline, peekStockKline } from "../kline"
import { HolderCountCard } from "./HolderCountCard"
import { StockCharacterCard } from "./StockCharacterCard"
import { StockChipCard } from "./StockChipCard"
import { StockKlineCard } from "./StockKlineCard"
import { TonghuashunButton } from "./TonghuashunButton"
import type { HighlightRule, StockRow } from "../types"
import {
  formatAlertSummary,
  formatWatchPrice,
  sourceLabel,
  watchAlertStatus,
  type WatchEntry,
} from "../watchlist"
import {
  buildDetailUrl,
  formatUptrendSummary,
  formatVolumeRatio,
  getAvgPct,
  getAvgTurnover,
  getBodyPct,
  getPrice,
  getRecentDailyPcts,
  getRecentUptrend,
  getRetailIndex,
  getTodayPct,
  normalizeNumber,
  parseMetricNumber,
  pctClass,
  shouldHighlight,
} from "../stock"

type Props = {
  item: StockRow | null
  rule: HighlightRule
  inline?: boolean
  dailyPctDays?: number | null
  recentUptrend?: boolean
  onClose: () => void
  onAnalyze?: (item: StockRow) => void
  analyzeLabel?: string
  watchEntry?: WatchEntry | null
  onWatch?: () => void
  onRemoveWatch?: () => void
  lastAiRecord?: { score: number | null; scoreLabel?: string; createdAt: string } | null
  onOpenAiHistory?: (code: string) => void
  onPrev?: () => void
  onNext?: () => void
  positionLabel?: string
}

export const StockDrawer = memo(function StockDrawer(props: Props) {
  if (!props.item) return null
  return <StockDrawerContent {...props} item={props.item} />
})

function StockDrawerContent({
  item,
  rule,
  inline = false,
  dailyPctDays = null,
  recentUptrend = false,
  onClose,
  onAnalyze,
  analyzeLabel = "AI 短线分析",
  watchEntry = null,
  onWatch,
  onRemoveWatch,
  lastAiRecord = null,
  onOpenAiHistory,
  onPrev,
  onNext,
  positionLabel,
}: Omit<Props, "item"> & { item: StockRow }) {
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [activeJump, setActiveJump] = useState<"chart" | "profile" | "momentum">("chart")
  const [dragY, setDragY] = useState(0)
  const [dragX, setDragX] = useState(0)
  const [swipeHint, setSwipeHint] = useState<{ side: "left" | "right"; label: string; ready: boolean } | null>(null)
  const isMobile = useIsMobile()
  const panelRef = useRef<HTMLElement>(null)
  const bodyScrollRef = useRef<HTMLDivElement>(null)
  const chartSecRef = useRef<HTMLDivElement>(null)
  const profileSecRef = useRef<HTMLDivElement>(null)
  const momentumSecRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const swipeStartRef = useRef<{
    x: number
    y: number
    at: number
    fromHeader: boolean
    canDragDown: boolean
    canSwipeHorizontal: boolean
    mode: "pending" | "down" | "horizontal" | "ignore"
    hapticFired: boolean
    peakDy: number
  } | null>(null)
  const dragYRef = useRef(0)
  const itemCode = item["股票代码"]
  const { copied, copy } = useCopyFeedback(1600, itemCode)
  const { phase: klinePhase, retry: retryKline } = useAsyncStockResource(
    itemCode,
    loadStockKline,
    clearStockKline,
    "日 K 数据暂时不可用",
    peekStockKline,
  )

  useEffect(() => {
    setConfirmRemove(false)
    setActiveJump("chart")
    swipeStartRef.current = null
    dragYRef.current = 0
    setDragY(0)
    setDragX(0)
    setSwipeHint(null)
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0
    }
  }, [itemCode])

  function jumpToSection(key: "chart" | "profile" | "momentum") {
    setActiveJump(key)
    const target =
      key === "chart"
        ? chartSecRef.current
        : key === "profile"
          ? profileSecRef.current
          : momentumSecRef.current
    target?.scrollIntoView?.({ behavior: "smooth", block: "start" })
  }

  useEffect(() => {
    setConfirmRemove(false)
  }, [watchEntry?.code])

  const gestureCbRef = useRef({ onClose, onPrev, onNext })
  gestureCbRef.current = { onClose, onPrev, onNext }

  // 仅在浮层抽屉模式下捕获对话框焦点；宽屏内嵌分屏模式允许自由点选左侧榜单与方向键切股
  useDialogFocus(Boolean(itemCode) && !inline, panelRef, closeBtnRef)

  // 使用原生非 passive touchmove 监听，锁定下拉关闭/横滑切股后立即 preventDefault，避免 iOS 橡皮筋与 Android touchcancel 竞争。
  useEffect(() => {
    const el = panelRef.current
    if (inline || !isMobile || !el) return

    const resetSwipe = () => {
      swipeStartRef.current = null
      dragYRef.current = 0
      setDragY(0)
      setDragX(0)
      setSwipeHint(null)
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        resetSwipe()
        return
      }
      const targetEl = e.target instanceof Element ? e.target : null
      const fromHeader = Boolean(targetEl?.closest(".drawer-handle-area, .inspector-head"))
      if (fromHeader && isInteractiveTouchTarget(e.target)) return
      const touch = e.touches[0]
      if (!touch) return
      const { onPrev: prevFn, onNext: nextFn } = gestureCbRef.current
      const canDragDown =
        fromHeader ||
        ((bodyScrollRef.current?.scrollTop ?? 0) <= 1 &&
          !hasScrolledVerticalAncestor(e.target, bodyScrollRef.current))
      const canSwipeHorizontal =
        (Boolean(prevFn) || Boolean(nextFn)) &&
        !hasHorizontalScrollAncestor(e.target, el)
      if (!canDragDown && !canSwipeHorizontal) return
      dragYRef.current = 0
      swipeStartRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        at: Date.now(),
        fromHeader,
        canDragDown,
        canSwipeHorizontal,
        mode: "pending",
        hapticFired: false,
        peakDy: 0,
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      const s = swipeStartRef.current
      if (!s || s.mode === "ignore") return
      if (e.touches.length !== 1) {
        resetSwipe()
        return
      }
      const touch = e.touches[0]
      if (!touch) return
      const dx = touch.clientX - s.x
      const dy = touch.clientY - s.y
      if (s.mode === "pending") {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        const stillAtTop = s.fromHeader || (bodyScrollRef.current?.scrollTop ?? 0) <= 1
        if (s.canDragDown && stillAtTop && dy > 0 && dy >= Math.abs(dx) * 1.15) {
          s.mode = "down"
        } else if (s.canSwipeHorizontal && Math.abs(dx) > Math.abs(dy) * 1.35) {
          s.mode = "horizontal"
        } else {
          s.mode = "ignore"
          return
        }
      }
      if (e.cancelable) e.preventDefault()
      if (s.mode === "down") {
        const clamped = dy > 0 ? Math.min(dy, 320) : 0
        if (clamped > s.peakDy) s.peakDy = clamped
        dragYRef.current = clamped
        setDragY(clamped)
        return
      }
      const { onPrev: prevFn, onNext: nextFn } = gestureCbRef.current
      const hasTarget = dx > 0 ? Boolean(prevFn) : Boolean(nextFn)
      const peek = (dx > 0 ? 1 : -1) * dampedOffset(Math.abs(dx), hasTarget ? 48 : 16)
      setDragX(peek)
      if (hasTarget && Math.abs(dx) >= 24) {
        const ready = Math.abs(dx) >= 64
        if (ready && !s.hapticFired) {
          s.hapticFired = true
          triggerHaptic(8)
        } else if (!ready) {
          s.hapticFired = false
        }
        setSwipeHint({
          side: dx > 0 ? "left" : "right",
          label: dx > 0 ? "上一只" : "下一只",
          ready,
        })
      } else {
        setSwipeHint(null)
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      const start = swipeStartRef.current
      if (!start) return
      const endTouch = e.changedTouches[0]
      const dx = endTouch ? endTouch.clientX - start.x : 0
      const dy = endTouch ? endTouch.clientY - start.y : 0
      const elapsed = Math.max(1, Date.now() - start.at)
      const mode = start.mode
      const hapticFired = start.hapticFired
      const prevDragY = dragYRef.current
      const rawDown = Math.max(0, Math.min(dy, 320))
      const draggingBack = Boolean(endTouch && rawDown < start.peakDy - 12)
      const finalDy = mode === "down" ? (endTouch ? rawDown : prevDragY) : 0
      resetSwipe()
      const { onClose: closeFn, onPrev: prevFn, onNext: nextFn } = gestureCbRef.current
      if (mode === "down") {
        if (shouldDismissSheet(finalDy, draggingBack ? 9999 : elapsed, 85, 45, 260)) {
          triggerHaptic(8)
          closeFn()
        }
        return
      }
      if (mode === "horizontal") {
        const dir = shouldTriggerHorizontalSwipe(dx, dy, elapsed, 64, 40, 260, 1.35)
        if (dir === "right" && prevFn) {
          if (!hapticFired) triggerHaptic(8)
          prevFn()
        } else if (dir === "left" && nextFn) {
          if (!hapticFired) triggerHaptic(8)
          nextFn()
        }
      }
    }

    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: false })
    el.addEventListener("touchend", onTouchEnd, { passive: true })
    el.addEventListener("touchcancel", resetSwipe, { passive: true })
    return () => {
      resetSwipe()
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", onTouchEnd)
      el.removeEventListener("touchcancel", resetSwipe)
    }
  }, [inline, isMobile])
  const hasStreak = Boolean(item["连板天数"] || item["连涨天数"])
  const streakDays = Number(item["连板天数"] || item["连涨天数"]) || 0
  const hasStreakPct =
    parseMetricNumber(item["平均涨幅/天"]) !== null || parseMetricNumber(item["连续涨跌幅"]) !== null
  const hasStreakTurnover =
    parseMetricNumber(item["平均换手/天"]) !== null || parseMetricNumber(item["累计换手率"]) !== null
  const avgPct = getAvgPct(item)
  const avgTurnover = getAvgTurnover(item)
  const todayPct = getTodayPct(item)
  const bodyPct = getBodyPct(item)
  const recentDailyPcts = getRecentDailyPcts(item)
  const uptrend = getRecentUptrend(item)
  const highlightTrailDays =
    recentUptrend && uptrend ? uptrend.days : dailyPctDays
  const drawerDailyPcts =
    recentDailyPcts.length > 0
      ? recentDailyPcts.slice(
          Math.max(0, recentDailyPcts.length - Math.max(10, highlightTrailDays ?? 0)),
        )
      : []
  const hl = shouldHighlight(item, rule)
  const retail = getRetailIndex(item)
  const retailTrend =
    retail === null ? "" : retail > 0 ? "主力流出 / 散户追高" : "主力吸筹 / 散户离场"
  const code = item["股票代码"]
  const livePrice = getPrice(item)
  const watchAlert = watchEntry
    ? watchAlertStatus(
        watchEntry,
        livePrice != null ? { code, name: watchEntry.name, price: livePrice, changePct: todayPct, quoteAt: "" } : null,
      )
    : null
  const watchAlertText = watchEntry
    ? formatAlertSummary(
        watchEntry,
        livePrice != null ? { code, name: watchEntry.name, price: livePrice, changePct: todayPct, quoteAt: "" } : null,
      )
    : ""

  async function openQuote() {
    const url = buildDetailUrl(code)
    if (!url || url === "#") return
    try {
      if (isTauri()) {
        const { openUrl } = await import("@tauri-apps/plugin-opener")
        await openUrl(url)
        return
      }
    } catch {
      // 回退到浏览器
    }
    window.open(url, "_blank", "noopener,noreferrer")
  }

  return (
    <>
      {!inline ? (
        <div
          className="mask open"
          style={
            isMobile && dragY > 0
              ? { opacity: Math.max(0.1, 1 - dragY / 320), transition: "none" }
              : undefined
          }
          onClick={onClose}
        />
      ) : null}
      {!inline && swipeHint ? (
        <div
          className={`gesture-edge-pill is-${swipeHint.side}${swipeHint.ready ? " is-ready" : ""}`}
          aria-hidden="true"
        >
          {swipeHint.side === "left" ? `← ${swipeHint.label}` : `${swipeHint.label} →`}
        </div>
      ) : null}
      <aside
        ref={panelRef}
        className={inline ? "inspector-pane" : "drawer open modern-drawer"}
        style={
          !inline && isMobile && (dragY > 0 || dragX !== 0)
            ? {
                transform: dragY > 0 ? `translateY(${dragY}px)` : `translateX(${dragX}px)`,
                transition: "none",
              }
            : undefined
        }
        data-stock-drawer="true"
        role={inline ? "complementary" : "dialog"}
        aria-modal={inline ? undefined : "true"}
        aria-label={`${item["股票简称"] || code} 标的详情`}
        tabIndex={-1}
      >
        {!inline ? (
          <div className="drawer-handle-area">
            <div className="drawer-handle" />
          </div>
        ) : null}

        {/* 顶部标头 */}
        <div className="inspector-head">
          <div className="inspector-title-col">
            <div className="inspector-name-line">
              <h2>{item["股票简称"]}</h2>
              <button
                type="button"
                className={`inspector-code-btn font-mono${copied ? " copied" : ""}`}
                onClick={() => void copy(code)}
                title="点击复制股票代码"
              >
                {copied ? "已复制 ✓" : code}
              </button>
            </div>
            <div className="drawer-tag-row">
              <span className="modern-tag">{item["所属行业"] || "行业未知"}</span>
              {hasStreak ? (
                <span className={`modern-tag${streakDays > 0 ? " stage" : ""}`}>
                  {item["连板天数"]
                    ? `${item["连板天数"]}连板`
                    : streakDays > 0
                      ? `${streakDays}连涨天`
                      : "当日平/跌"}
                </span>
              ) : null}
              {uptrend ? (
                <span className="modern-tag is-trend" title="近 3–5 个交易日整体持续上涨趋势">
                  {formatUptrendSummary(uptrend)}
                </span>
              ) : null}
              {hl ? <span className="gold-pill-star">精选</span> : null}
              {lastAiRecord ? (
                <button
                  type="button"
                  className="drawer-ai-badge"
                  onClick={() => onOpenAiHistory?.(code)}
                  title="查看该股票的历史 AI 复盘档案与对比"
                >
                  AI {lastAiRecord.score ?? "--"}分 <span aria-hidden="true">›</span>
                </button>
              ) : null}
            </div>
          </div>

          <div className="inspector-head-actions">
            {onPrev || onNext ? (
              <div className="drawer-nav-group" role="group" aria-label="切换上下标的">
                <button
                  type="button"
                  className="drawer-nav-btn"
                  onClick={onPrev}
                  disabled={!onPrev}
                  title="上一只 (↑ / k)"
                  aria-label="上一只标的"
                >
                  ‹
                </button>
                {positionLabel ? (
                  <span className="drawer-nav-pos font-mono">{positionLabel}</span>
                ) : null}
                <button
                  type="button"
                  className="drawer-nav-btn"
                  onClick={onNext}
                  disabled={!onNext}
                  title="下一只 (↓ / j)"
                  aria-label="下一只标的"
                >
                  ›
                </button>
              </div>
            ) : null}
            <button
              ref={closeBtnRef}
              type="button"
              className="drawer-close-btn"
              onClick={onClose}
              title="关闭详情 (Esc)"
              aria-label="关闭详情"
            >
              ✕
            </button>
          </div>
        </div>

        {/* 快捷分段锚点导航 */}
        <nav className="drawer-jump-bar" aria-label="详情分区跳转">
          <button
            type="button"
            className={activeJump === "chart" ? "on" : ""}
            onClick={() => jumpToSection("chart")}
          >
            图表筹码
          </button>
          <button
            type="button"
            className={activeJump === "profile" ? "on" : ""}
            onClick={() => jumpToSection("profile")}
          >
            股东股性
          </button>
          <button
            type="button"
            className={activeJump === "momentum" ? "on" : ""}
            onClick={() => jumpToSection("momentum")}
          >
            动能资金
          </button>
        </nav>

        {/* 滚动主体 */}
        <div
          ref={bodyScrollRef}
          className="drawer-body-scroll"
          onScroll={(e) => {
            const containerTop = e.currentTarget.getBoundingClientRect().top + 36
            const momTop = momentumSecRef.current?.getBoundingClientRect().top
            const profTop = profileSecRef.current?.getBoundingClientRect().top
            if (momTop != null && momTop <= containerTop) {
              setActiveJump((cur) => (cur === "momentum" ? cur : "momentum"))
            } else if (profTop != null && profTop <= containerTop) {
              setActiveJump((cur) => (cur === "profile" ? cur : "profile"))
            } else {
              setActiveJump((cur) => (cur === "chart" ? cur : "chart"))
            }
          }}
        >
          {/* TradingView 风格实时报价带 */}
          <div ref={chartSecRef} className="inspector-quote-hero drawer-jump-anchor">
            <div className="inspector-quote-main">
              <span className={`inspector-price font-mono ${pctClass(todayPct ?? 0)}`}>
                {item["现价"] || "--"}
              </span>
              <div className="inspector-quote-deltas font-mono">
                <span className={pctClass(todayPct ?? 0)}>今日 {item["今日涨跌幅"] || "--"}</span>
                <span className={pctClass(bodyPct ?? 0)}>实体 {item["实体涨幅"] || "--"}</span>
              </div>
            </div>
            <div className="inspector-ohlc font-mono">
              <span>开 {item["今开"] || "--"}</span>
              <span>高 {item["今高"] || "--"}</span>
              <span>低 {item["今低"] || "--"}</span>
              <span>换 {item["今日换手率"] || "--"}</span>
              <span>量比 {formatVolumeRatio(item)}</span>
              <span>额 {item["成交额"] || "--"}</span>
            </div>
          </div>

          {/* 可切周期 20/45/90/260 日 SVG K 线迷你图 + 右侧 CYQ 筹码峰 + 自选参考线 */}
          <StockKlineCard
            code={code}
            watchEntry={watchEntry}
            klinePhase={klinePhase}
            onRetryKline={retryKline}
          />

          {/* 筹码结构与蓄势诊断卡（与 K 线共享同一次异步加载与重试） */}
          <StockChipCard
            code={code}
            item={item}
            klinePhase={klinePhase}
            onRetryKline={retryKline}
          />

          {/* 自选记录卡 */}
          {watchEntry ? (
            <div className="drawer-card-group watch-drawer-card">
              <div className="drawer-group-title">
                <span>自选记录</span>
                <em>{sourceLabel(watchEntry.source)}</em>
              </div>
              <div className="modern-kv-grid">
                <div className="kv-box">
                  <span className="kv-k">自选日期</span>
                  <span className="kv-v font-mono">{watchEntry.addedDate}</span>
                </div>
                <div className="kv-box">
                  <span className="kv-k">自选价格</span>
                  <span className="kv-v font-mono">{formatWatchPrice(watchEntry.addedPrice)}</span>
                </div>
                {watchEntry.group?.trim() ? (
                  <div className="kv-box">
                    <span className="kv-k">分组</span>
                    <span className="kv-v">{watchEntry.group.trim()}</span>
                  </div>
                ) : null}
                {watchAlertText ? (
                  <div className="kv-box">
                    <span className="kv-k">价格提醒</span>
                    <span className={`kv-v font-mono ${watchAlert === "hit-target" ? "up" : watchAlert === "hit-stop" ? "down" : ""}`}>
                      {watchAlertText}
                    </span>
                  </div>
                ) : null}
                <div className="kv-box full-col">
                  <span className="kv-k">自选原因</span>
                  <span className="kv-v watch-drawer-reason">{watchEntry.reason}</span>
                </div>
              </div>
              <div className="watch-drawer-actions">
                {onWatch ? <button type="button" className="btn" onClick={onWatch}>编辑自选</button> : null}
                {onRemoveWatch ? (
                  confirmRemove ? (
                    <>
                      <button type="button" className="btn danger" onClick={onRemoveWatch}>确认移除</button>
                      <button type="button" className="btn" onClick={() => setConfirmRemove(false)}>取消</button>
                    </>
                  ) : (
                    <button type="button" className="btn danger" onClick={() => setConfirmRemove(true)}>移出自选</button>
                  )
                ) : null}
              </div>
            </div>
          ) : null}

          <div ref={profileSecRef} className="drawer-section-anchor">
            <HolderCountCard code={code} />
            <StockCharacterCard code={code} />
          </div>

          {/* 连板/连涨梯队数据 */}
          <div ref={momentumSecRef} className="drawer-card-group drawer-jump-anchor">
            <div className="drawer-group-title">
              <span>{item["连板天数"] ? "连板接力数据" : "连涨动能数据"}</span>
            </div>
            <div className="modern-kv-grid">
              <div className="kv-box">
                <span className="kv-k">{item["连板天数"] ? "连板身位" : "连涨天数"}</span>
                <span className={`kv-v font-mono${streakDays > 0 ? " gold" : ""}`}>
                  {hasStreak
                    ? item["连板天数"]
                      ? `${item["连板天数"]} 连板`
                      : streakDays > 0
                        ? `${streakDays} 天`
                        : "当日平/跌"
                    : "--"}
                </span>
              </div>
              <div className="kv-box">
                <span className="kv-k">连续累计涨幅</span>
                <span className={`kv-v font-mono ${pctClass(normalizeNumber(item["连续涨跌幅"]))}`}>
                  {item["连续涨跌幅"] || "--"}
                </span>
              </div>
              <div className="kv-box">
                <span className="kv-k">日均涨幅</span>
                <span className="kv-v font-mono">{hasStreakPct ? `${avgPct.toFixed(2)}%` : "--"}</span>
              </div>
              <div className="kv-box">
                <span className="kv-k">日均换手</span>
                <span className="kv-v font-mono">{hasStreakTurnover ? `${avgTurnover.toFixed(2)}%` : "--"}</span>
              </div>
              {drawerDailyPcts.length > 0 ? (
                <div className="kv-box full-col">
                  <span className="kv-k">近 {drawerDailyPcts.length} 日逐日涨幅（旧 → 新）</span>
                  <div className="drawer-daily-pct-list font-mono">
                    {drawerDailyPcts.map((pct, idx) => {
                      const inWindow =
                        highlightTrailDays != null &&
                        highlightTrailDays >= 1 &&
                        idx >= drawerDailyPcts.length - highlightTrailDays
                      return (
                        <span
                          key={idx}
                          className={`drawer-daily-chip ${pctClass(pct)}${inWindow ? " is-matched" : ""}`}
                        >
                          {pct > 0 ? "+" : ""}
                          {pct.toFixed(2)}%
                        </span>
                      )
                    })}
                  </div>
                </div>
              ) : null}
              {item["涨停统计"] && !item["首次封板"] ? (
                <div className="kv-box full-col">
                  <span className="kv-k">涨停统计</span>
                  <span className="kv-v">{item["涨停统计"]}</span>
                </div>
              ) : null}
              {item["首次封板"] ? (
                <>
                  <div className="kv-box">
                    <span className="kv-k">首次封板</span>
                    <span className="kv-v gold font-mono">{item["首次封板"]}</span>
                  </div>
                  <div className="kv-box">
                    <span className="kv-k">最后封板</span>
                    <span className="kv-v font-mono">{item["最后封板"] || "--"}</span>
                  </div>
                  <div className="kv-box">
                    <span className="kv-k">盘中炸板</span>
                    <span className={`kv-v font-mono ${item["炸板次数"] && item["炸板次数"] !== "0" ? "up" : ""}`}>
                      {item["炸板次数"] || "0"} 次
                    </span>
                  </div>
                  <div className="kv-box">
                    <span className="kv-k">封板资金</span>
                    <span className="kv-v font-mono">{item["封板资金"] || "--"}</span>
                  </div>
                  <div className="kv-box full-col">
                    <span className="kv-k">涨停统计</span>
                    <span className="kv-v">{item["涨停统计"] || "--"}</span>
                  </div>
                </>
              ) : null}
              {item["今开涨幅"] || item["昨日封板"] ? (
                <>
                  <div className="kv-box">
                    <span className="kv-k">今开涨幅</span>
                    <span className="kv-v gold font-mono">{item["今开涨幅"] || "--"}</span>
                  </div>
                  <div className="kv-box">
                    <span className="kv-k">昨日封板</span>
                    <span className="kv-v font-mono">{item["昨日封板"] || "--"}</span>
                  </div>
                </>
              ) : null}
            </div>
          </div>

          {/* 资金与筹码 */}
          <div className="drawer-card-group">
            <div className="drawer-group-title">
              <span>资金流向与估值</span>
            </div>
            <div className="modern-kv-grid">
              <div className="kv-box">
                <span className="kv-k">散户指数</span>
                <span className={`kv-v font-mono ${pctClass(retail ?? 0)}`}>{item["散户指数"] || "--"}</span>
              </div>
              <div className="kv-box">
                <span className="kv-k">散户净额</span>
                <span className="kv-v font-mono">{item["散户净额"] || "--"}</span>
              </div>
              <div className="kv-box">
                <span className="kv-k">市盈率 (PE)</span>
                <span className="kv-v font-mono">{item["市盈率"] || "--"}</span>
              </div>
              <div className="kv-box">
                <span className="kv-k">撮合时间</span>
                <span className="kv-v font-mono">{item["行情时间"] || "--"}</span>
              </div>
              {retailTrend ? (
                <div className="kv-box full-col">
                  <span className="kv-k">筹码倾向</span>
                  <span className="kv-v">{retailTrend}</span>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* 底部精简动作条 */}
        <div className="modern-drawer-actions">
          {onWatch ? (
            <button type="button" className="btn" onClick={onWatch}>
              {watchEntry ? "编辑自选" : "+ 自选"}
            </button>
          ) : null}
          {onAnalyze ? (
            <button
              type="button"
              className="btn primary"
              style={{ flex: 1 }}
              onClick={() => onAnalyze(item)}
              title="DeepSeek AI 短线复盘"
            >
              {analyzeLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            onClick={() => void openQuote()}
            title="在东方财富打开分时与K线"
          >
            东财行情
          </button>
          {isMobile ? (
            <TonghuashunButton code={code} name={item["股票简称"]} label="同花顺" className="btn" />
          ) : null}
        </div>
      </aside>
    </>
  )
}
