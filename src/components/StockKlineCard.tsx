import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import "./StockKlineCard.css"
import { analyzeStockChips, MIN_CYQ_BARS } from "../chipAnalysis"
import { stepPinchSpan, touchDistance, triggerHaptic } from "../gestures"
import { useAsyncStockResource, type AsyncResourcePhase } from "../hooks/useAsyncStockResource"
import { buildKlineGeometry, clearStockKline, loadStockKline, peekStockKline, type KlineChartGeometry } from "../kline"
import { pctClass } from "../stock"
import type { StockKlineView } from "../types"
import type { WatchEntry } from "../watchlist"

type Props = {
  code: string
  watchEntry?: WatchEntry | null
  klinePhase?: AsyncResourcePhase<StockKlineView>
  onRetryKline?: () => void
}

type KlineSpan = 20 | 45 | 90 | 260
const KLINE_SPANS: KlineSpan[] = [20, 45, 90, 260]
const KLINE_SPAN_KEY = "gp.kline.span"
const KLINE_CYQ_KEY = "gp.kline.cyq"

function readStoredSpan(): KlineSpan {
  try {
    const raw = Number(localStorage.getItem(KLINE_SPAN_KEY))
    if (raw === 20 || raw === 45 || raw === 90 || raw === 260) return raw
  } catch {
    // ignore storage errors
  }
  return 45
}

function readStoredCyq(): boolean {
  try {
    const raw = localStorage.getItem(KLINE_CYQ_KEY)
    if (raw === "0" || raw === "false") return false
    if (raw === "1" || raw === "true") return true
  } catch {
    // ignore storage errors
  }
  return true
}

export const StockKlineCard = memo(function StockKlineCard(props: Props) {
  if (props.klinePhase) {
    return (
      <StockKlineCardView
        code={props.code}
        watchEntry={props.watchEntry ?? null}
        phase={props.klinePhase}
        retry={props.onRetryKline}
      />
    )
  }
  return <StockKlineCardSelfLoad code={props.code} watchEntry={props.watchEntry ?? null} />
})

function StockKlineCardSelfLoad({ code, watchEntry }: { code: string; watchEntry: WatchEntry | null }) {
  const { phase, retry } = useAsyncStockResource(
    code,
    loadStockKline,
    clearStockKline,
    "日 K 数据暂时不可用",
    peekStockKline,
  )
  return <StockKlineCardView code={code} watchEntry={watchEntry} phase={phase} retry={retry} />
}

function StockKlineCardView({
  code,
  watchEntry,
  phase,
  retry,
}: {
  code: string
  watchEntry: WatchEntry | null
  phase: AsyncResourcePhase<StockKlineView>
  retry?: () => void
}) {
  const [span, setSpan] = useState<KlineSpan>(readStoredSpan)
  const [showCyq, setShowCyq] = useState<boolean>(readStoredCyq)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null)
  const [pinchToast, setPinchToast] = useState<string | null>(null)
  const svgWrapRef = useRef<HTMLDivElement>(null)
  const spanRef = useRef(span)
  spanRef.current = span
  const lastTapAtRef = useRef(0)
  const pinchActiveRef = useRef(false)
  const activeTouchesRef = useRef(0)
  const pinchToastTimerRef = useRef<number | null>(null)
  const touchRef = useRef<{
    pointerId: number
    x: number
    y: number
    mode: "pending" | "scrub" | "scroll"
    wasPinnedAt: number | null
  } | null>(null)

  useEffect(() => {
    setHoverIdx(null)
    setPinnedIdx(null)
    touchRef.current = null
    pinchActiveRef.current = false
    activeTouchesRef.current = 0
  }, [code])

  useEffect(() => {
    return () => {
      if (pinchToastTimerRef.current != null) window.clearTimeout(pinchToastTimerRef.current)
    }
  }, [])

  const changeSpan = useCallback((days: KlineSpan) => {
    setSpan(days)
    setHoverIdx(null)
    setPinnedIdx(null)
    touchRef.current = null
    try {
      localStorage.setItem(KLINE_SPAN_KEY, String(days))
    } catch {
      // ignore
    }
  }, [])

  // 双指捏合缩放周期（20 / 45 / 90 / 260 日）：独立于单指十字线擦动，并阻止双指页面缩放与单指擦动时的垂直滚动干扰。
  useEffect(() => {
    const el = svgWrapRef.current
    if (!el || phase.kind !== "ok") return
    let pinchDist = 0
    const onTouchStart = (e: TouchEvent) => {
      activeTouchesRef.current = e.touches.length
      if (e.touches.length >= 2) {
        pinchActiveRef.current = true
        const prev = touchRef.current
        if (prev && el.hasPointerCapture?.(prev.pointerId)) {
          try {
            el.releasePointerCapture(prev.pointerId)
          } catch {
            // ignore
          }
        }
        touchRef.current = null
        const d = touchDistance(e.touches[0], e.touches[1])
        pinchDist = d >= 12 ? d : 0
      }
    }
    const onTouchMove = (e: TouchEvent) => {
      activeTouchesRef.current = e.touches.length
      if (e.touches.length === 1 && touchRef.current?.mode === "scrub") {
        if (e.cancelable) e.preventDefault()
        return
      }
      if (e.touches.length !== 2) return
      if (e.cancelable) e.preventDefault()
      const curDist = touchDistance(e.touches[0], e.touches[1])
      if (pinchDist < 12) {
        if (curDist >= 12) pinchDist = curDist
        return
      }
      const next = stepPinchSpan(KLINE_SPANS, spanRef.current, curDist / pinchDist)
      if (next != null) {
        pinchDist = curDist
        triggerHaptic(8)
        changeSpan(next)
        setPinchToast(`${next}日`)
        if (pinchToastTimerRef.current != null) window.clearTimeout(pinchToastTimerRef.current)
        pinchToastTimerRef.current = window.setTimeout(() => {
          pinchToastTimerRef.current = null
          setPinchToast(null)
        }, 650)
      }
    }
    const onTouchEnd = (e: TouchEvent) => {
      activeTouchesRef.current = e.touches.length
      if (e.touches.length < 2) pinchDist = 0
      if (e.touches.length === 0) pinchActiveRef.current = false
    }
    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: false })
    el.addEventListener("touchend", onTouchEnd, { passive: true })
    el.addEventListener("touchcancel", onTouchEnd, { passive: true })
    return () => {
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", onTouchEnd)
      el.removeEventListener("touchcancel", onTouchEnd)
    }
  }, [phase.kind, changeSpan])

  function toggleCyq() {
    setShowCyq((v) => {
      const next = !v
      try {
        localStorage.setItem(KLINE_CYQ_KEY, next ? "1" : "0")
      } catch {
        // ignore
      }
      return next
    })
  }

  const cyqAvailable = phase.kind !== "ok" || phase.data.bars.length >= MIN_CYQ_BARS

  const visibleCount = useMemo(() => {
    if (phase.kind !== "ok") return 0
    return Math.min(phase.data.bars.length, span)
  }, [phase, span])

  const chipOverlay = useMemo(() => {
    if (!showCyq || phase.kind !== "ok" || phase.data.bars.length < MIN_CYQ_BARS) return null
    // 与 StockChipCard 统一使用默认 120 档分箱，100% 共享 baseChipStatsCache 并保证均价成本线口径完全一致。
    return analyzeStockChips(phase.data.bars, null)
  }, [phase, showCyq])

  const hasVisibleCyq = useMemo(() => {
    if (!chipOverlay || phase.kind !== "ok" || phase.data.bars.length === 0) return false
    const start = phase.data.bars.length > span ? phase.data.bars.length - span : 0
    const bars = start > 0 ? phase.data.bars.slice(start) : phase.data.bars
    let lo = Infinity
    let hi = -Infinity
    for (const b of bars) {
      if (b.low < lo) lo = b.low
      if (b.high > hi) hi = b.high
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false
    const range = Math.max(hi - lo, hi * 0.02, 0.01)
    const padMin = lo - range * 0.06
    const padMax = hi + range * 0.06
    const bins = chipOverlay.cyqBins
    const halfStep = bins.length >= 2 ? Math.abs(bins[1].price - bins[0].price) / 2 : 0
    return bins.some((b) => b.ratio > 0 && b.price + halfStep >= padMin && b.price - halfStep <= padMax)
  }, [chipOverlay, phase, span])

  const geom = useMemo(() => {
    if (phase.kind !== "ok" || phase.data.bars.length === 0) return null
    const refs = watchEntry
      ? [
          { label: "成本", price: watchEntry.addedPrice, tone: "cost" as const },
          { label: "目标", price: watchEntry.targetPrice, tone: "target" as const },
          { label: "止损", price: watchEntry.stopPrice, tone: "stop" as const },
        ]
      : []
    const reserve = hasVisibleCyq ? 76 : 0
    return buildKlineGeometry(phase.data.bars, 360, 184, refs, span, reserve)
  }, [phase, span, watchEntry, hasVisibleCyq])

  const cyqRenderBars = useMemo(() => {
    if (!geom || !chipOverlay || geom.cyqWidth <= 0) return null
    const priceRange = geom.paddedMax - geom.paddedMin
    const priceH = Math.max(1, geom.priceBottom - geom.priceTop)
    if (priceRange <= 0) return null
    const yOf = (price: number) => geom.priceTop + ((geom.paddedMax - price) / priceRange) * priceH
    const bins = chipOverlay.cyqBins
    const binStep = bins.length >= 2 ? Math.abs(bins[1].price - bins[0].price) : 0
    const halfStep = binStep / 2
    const visible = bins.filter(
      (b) => b.price + halfStep >= geom.paddedMin && b.price - halfStep <= geom.paddedMax,
    )
    const maxRatio = visible.reduce((best, b) => Math.max(best, b.ratio), 0)
    if (maxRatio <= 0 || visible.length === 0) return null
    const stepPx = binStep > 0 ? (binStep / priceRange) * priceH : priceH / Math.max(1, visible.length)
    const barH = Math.max(1.2, Math.min(8, stepPx * 0.88))
    const rects = visible
      .map((b) => {
        const w = (b.ratio / maxRatio) * geom.cyqWidth
        const rawTop = yOf(b.price) - barH / 2
        const top = Math.max(geom.priceTop, Math.min(geom.priceBottom - 0.8, rawTop))
        const bottom = Math.min(geom.priceBottom, rawTop + barH)
        return {
          y: top,
          w,
          h: bottom - top,
          profit: b.price <= chipOverlay.close,
        }
      })
      .filter((r) => r.w >= 0.4 && r.h >= 0.6)
    if (rects.length === 0) return null
    const avgCostY =
      chipOverlay.avgCost >= geom.paddedMin && chipOverlay.avgCost <= geom.paddedMax
        ? yOf(chipOverlay.avgCost)
        : null
    const curY =
      chipOverlay.close >= geom.paddedMin && chipOverlay.close <= geom.paddedMax
        ? yOf(chipOverlay.close)
        : null
    return { rects, avgCostY, curY }
  }, [geom, chipOverlay])

  const rawFocusIdx = hoverIdx ?? pinnedIdx
  const focusIdx =
    rawFocusIdx != null && geom && rawFocusIdx >= 0 && rawFocusIdx < geom.candles.length
      ? rawFocusIdx
      : null
  const activeCandle = useMemo(() => {
    if (!geom || geom.candles.length === 0) return null
    if (focusIdx != null && geom.candles[focusIdx]) return geom.candles[focusIdx]
    return geom.candles[geom.candles.length - 1]
  }, [geom, focusIdx])

  const refLineLabelYs = useMemo(() => {
    if (!geom || geom.refLines.length === 0) return []
    const items = geom.refLines.map((line, idx) => ({
      idx,
      y: Math.max(geom.priceTop + 8, line.y - 2),
    }))
    items.sort((a, b) => a.y - b.y)
    const minGap = 11
    for (let i = 1; i < items.length; i += 1) {
      if (items[i].y - items[i - 1].y < minGap) {
        items[i].y = Math.min(geom.priceBottom - 2, items[i - 1].y + minGap)
      }
    }
    for (let i = items.length - 2; i >= 0; i -= 1) {
      if (items[i + 1].y - items[i].y < minGap) {
        items[i].y = Math.max(geom.priceTop + 8, items[i + 1].y - minGap)
      }
    }
    const out = new Array<number>(geom.refLines.length)
    for (const item of items) out[item.idx] = item.y
    return out
  }, [geom])

  function indexFromClientX(clientX: number, rect: DOMRect): number | null {
    if (!geom || geom.candles.length === 0 || rect.width <= 0) return null
    const svgX = ((clientX - rect.left) / rect.width) * geom.width
    const plotW = Math.max(1, geom.plotRight - geom.plotLeft)
    const ratio = Math.max(0, Math.min(1, (svgX - geom.plotLeft) / plotW))
    return Math.min(geom.candles.length - 1, Math.floor(ratio * geom.candles.length))
  }

  return (
    <div className="drawer-card-group">
      <div className="drawer-group-title">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M3 3v18h18" />
            <path d="M7 14v-4" />
            <path d="M12 16V8" />
            <path d="M17 12V6" />
          </svg>
          <span>近 {visibleCount || span} 日 K 线走势</span>
        </span>
        <div className="kline-span-tabs" role="group" aria-label="K 线周期">
          {KLINE_SPANS.map((days) => (
            <button
              key={days}
              type="button"
              className={span === days ? "on" : ""}
              aria-pressed={span === days}
              onClick={() => changeSpan(days)}
            >
              {days}日
            </button>
          ))}
          <button
            type="button"
            className={showCyq && cyqAvailable ? "on" : ""}
            aria-pressed={showCyq && cyqAvailable}
            disabled={!cyqAvailable}
            title={
              cyqAvailable
                ? "在 K 线右侧叠加 CYQ 筹码峰分布"
                : "样本不足 15 个交易日，暂无法计算 CYQ 筹码峰"
            }
            onClick={toggleCyq}
          >
            筹码峰
          </button>
        </div>
      </div>

      <div className="kline-card-box">
        {phase.kind === "loading" ? (
          <div className="kline-skeleton" role="status" aria-live="polite" aria-busy="true">
            <div className="kline-skeleton-row">
              <span className="skeleton-block" style={{ width: 130, height: 11 }} />
              <span className="skeleton-block" style={{ width: 72, height: 11 }} />
            </div>
            <span className="skeleton-block" style={{ width: "100%", height: 38, borderRadius: 4 }} />
            <span className="skeleton-block" style={{ width: "100%", height: 146, borderRadius: 4 }} />
            <span className="kline-skeleton-text">正在读取日 K 走势…</span>
          </div>
        ) : phase.kind === "error" ? (
          <div className="kline-status kline-status-skeleton">
            <span>{phase.message}</span>
            {retry ? (
              <button type="button" className="btn" onClick={retry}>
                重试
              </button>
            ) : null}
          </div>
        ) : !geom || !activeCandle ? (
          <div className="kline-status kline-status-skeleton">
            <span>暂无可用日 K 数据</span>
            {retry ? (
              <button type="button" className="btn" onClick={retry}>
                重试
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="kline-head-bar">
              <span className="kline-legend">
                <span className="kline-ma5">━ MA5</span>
                <span className="kline-ma10">━ MA10</span>
                <span className="kline-ma20">━ MA20</span>
                {cyqRenderBars ? (
                  <>
                    <span className="kline-cyq-profit">■ 获利</span>
                    <span className="kline-cyq-overhead">■ 套牢</span>
                  </>
                ) : (
                  <span>{geom.useTurnoverForSub ? "下栏: 换手" : "下栏: 量"}</span>
                )}
              </span>
              <span className="kline-source">
                {phase.data.source} · {visibleCount}日
              </span>
            </div>

            <div className="kline-readout">
              <div className="kline-readout-row">
                <strong>{activeCandle.bar.date}</strong>
                <span>开 {activeCandle.bar.open.toFixed(2)}</span>
                <span>高 {activeCandle.bar.high.toFixed(2)}</span>
                <span>低 {activeCandle.bar.low.toFixed(2)}</span>
                <span>收 {activeCandle.bar.close.toFixed(2)}</span>
                {activeCandle.bar.changePct != null ? (
                  <span className={pctClass(activeCandle.bar.changePct)}>
                    {activeCandle.bar.changePct > 0 ? "+" : ""}
                    {activeCandle.bar.changePct.toFixed(2)}%
                  </span>
                ) : null}
              </div>
              <div className="kline-readout-row">
                {activeCandle.bar.turnover != null ? (
                  <span>换 {activeCandle.bar.turnover.toFixed(2)}%</span>
                ) : null}
                {activeCandle.ma5 != null ? <span className="kline-ma5">M5 {activeCandle.ma5.toFixed(2)}</span> : null}
                {activeCandle.ma10 != null ? <span className="kline-ma10">M10 {activeCandle.ma10.toFixed(2)}</span> : null}
                {activeCandle.ma20 != null ? <span className="kline-ma20">M20 {activeCandle.ma20.toFixed(2)}</span> : null}
                {pinnedIdx != null ? (
                  <button
                    type="button"
                    className="kline-pin-clear"
                    title="解除十字线锁定"
                    onClick={() => {
                      setPinnedIdx(null)
                      setHoverIdx(null)
                    }}
                  >
                    已锁定 ✕
                  </button>
                ) : null}
              </div>
            </div>

            <div
              ref={svgWrapRef}
              className="kline-svg-wrap"
              data-gesture-ignore="horizontal"
              tabIndex={0}
              aria-label="交互式 K 线图，支持左右方向键、单指横滑查看或双指捏合缩放周期"
              onKeyDown={(e) => {
                if (!geom || geom.candles.length === 0) return
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault()
                  e.stopPropagation()
                  const cur = focusIdx ?? geom.candles.length - 1
                  const delta = e.key === "ArrowRight" ? 1 : -1
                  const next = Math.max(0, Math.min(geom.candles.length - 1, cur + delta))
                  setPinnedIdx(next)
                  setHoverIdx(null)
                } else if (e.key === "Escape" && (pinnedIdx != null || hoverIdx != null)) {
                  e.preventDefault()
                  e.stopPropagation()
                  setPinnedIdx(null)
                  setHoverIdx(null)
                }
              }}
              onPointerMove={(e) => {
                if (e.pointerType === "touch") {
                  if (pinchActiveRef.current || activeTouchesRef.current > 1) return
                  const t = touchRef.current
                  if (!t || t.pointerId !== e.pointerId || t.mode === "scroll") return
                  const dx = Math.abs(e.clientX - t.x)
                  const dy = Math.abs(e.clientY - t.y)
                  if (t.mode === "pending") {
                    if (dx < 6 && dy < 6) return
                    if (dy > dx) {
                      t.mode = "scroll"
                      return
                    }
                    t.mode = "scrub"
                    e.currentTarget.setPointerCapture?.(e.pointerId)
                  }
                  const idx = indexFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())
                  if (idx != null) setPinnedIdx(idx)
                  return
                }
                setHoverIdx(indexFromClientX(e.clientX, e.currentTarget.getBoundingClientRect()))
              }}
              onPointerDown={(e) => {
                if (e.pointerType === "touch") {
                  if (pinchActiveRef.current || activeTouchesRef.current > 1 || touchRef.current) return
                  touchRef.current = {
                    pointerId: e.pointerId,
                    x: e.clientX,
                    y: e.clientY,
                    mode: "pending",
                    wasPinnedAt: pinnedIdx,
                  }
                  return
                }
                const idx = indexFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())
                if (idx != null) {
                  if (pinnedIdx === idx) {
                    setPinnedIdx(null)
                    setHoverIdx(null)
                  } else {
                    setPinnedIdx(idx)
                  }
                }
              }}
              onPointerUp={(e) => {
                if (e.pointerType === "touch") {
                  if (pinchActiveRef.current) {
                    touchRef.current = null
                    return
                  }
                  const t = touchRef.current
                  if (t && t.pointerId === e.pointerId) {
                    if (t.mode === "pending") {
                      const now = Date.now()
                      const isDoubleTap = now - lastTapAtRef.current < 300
                      lastTapAtRef.current = now
                      if (isDoubleTap && t.wasPinnedAt != null) {
                        setPinnedIdx(null)
                      } else {
                        const idx = indexFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())
                        if (idx != null) {
                          setPinnedIdx(t.wasPinnedAt === idx ? null : idx)
                        }
                      }
                    }
                    touchRef.current = null
                  }
                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId)
                  }
                }
              }}
              onPointerCancel={(e) => {
                if (!touchRef.current || touchRef.current.pointerId === e.pointerId) {
                  touchRef.current = null
                }
              }}
              onPointerLeave={() => {
                touchRef.current = null
                setHoverIdx(null)
              }}
            >
              {pinchToast ? (
                <div className="kline-pinch-toast font-mono" aria-hidden="true">
                  {pinchToast}
                </div>
              ) : null}
              <svg
                className="kline-svg"
                viewBox={`0 0 ${geom.width} ${geom.height}`}
                role="img"
                aria-label={`${code} 近 ${visibleCount} 个交易日 K 线走势图`}
              >
                <StaticKlineSvgLayer
                  geom={geom}
                  refLineLabelYs={refLineLabelYs}
                  cyqRenderBars={cyqRenderBars}
                />
                {focusIdx != null && activeCandle ? (() => {
                  const priceLabel = activeCandle.bar.close.toFixed(2)
                  const badgeW = Math.max(40, Math.ceil(priceLabel.length * 5.6 + 8))
                  let placeRight =
                    geom.refLines.length > 0
                      ? activeCandle.x < geom.plotLeft + badgeW + 6
                      : activeCandle.x < geom.plotLeft + (geom.plotRight - geom.plotLeft) * 0.28
                  const badgeY = Math.max(2, activeCandle.closeY - 7)
                  if (
                    placeRight &&
                    refLineLabelYs.some((ry) => Math.abs(ry - (badgeY + 6)) < 12) &&
                    activeCandle.x > geom.plotLeft + badgeW + 10
                  ) {
                    placeRight = false
                  }
                  const badgeX = placeRight ? geom.plotRight - badgeW : geom.plotLeft
                  const half = activeCandle.width / 2
                  const bandW = Math.max(activeCandle.width + 2, 4)
                  const shortDate = activeCandle.bar.date.length >= 10 ? activeCandle.bar.date.slice(5) : activeCandle.bar.date
                  const dateW = Math.max(34, shortDate.length * 5.4 + 8)
                  const dateX = Math.max(
                    geom.plotLeft,
                    Math.min(geom.plotRight - dateW, activeCandle.x - dateW / 2),
                  )
                  return (
                    <g>
                      <rect
                        x={activeCandle.x - bandW / 2}
                        y={geom.priceTop - 2}
                        width={bandW}
                        height={geom.volBottom - geom.priceTop + 2}
                        fill="var(--accent)"
                        opacity="0.09"
                      />
                      <rect
                        x={activeCandle.x - half}
                        y={activeCandle.volTop}
                        width={activeCandle.width}
                        height={activeCandle.volHeight}
                        fill={activeCandle.up ? "var(--up)" : "var(--down)"}
                        opacity="0.95"
                        rx="0.5"
                      />
                      <line
                        x1={activeCandle.x}
                        y1={geom.priceTop - 4}
                        x2={activeCandle.x}
                        y2={geom.volBottom}
                        stroke="var(--accent)"
                        strokeWidth="1"
                        strokeDasharray="2 2"
                      />
                      <line
                        x1={geom.plotLeft}
                        y1={activeCandle.closeY}
                        x2={geom.plotRight}
                        y2={activeCandle.closeY}
                        stroke="var(--accent)"
                        strokeWidth="0.85"
                        strokeDasharray="2 2"
                        opacity="0.7"
                      />
                      <rect
                        x={badgeX}
                        y={badgeY}
                        width={badgeW}
                        height="13"
                        rx="2"
                        fill="var(--accent-solid, var(--accent))"
                      />
                      <text
                        x={badgeX + badgeW / 2}
                        y={badgeY + 9.5}
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="8.5"
                        fontFamily="var(--font-mono)"
                      >
                        {priceLabel}
                      </text>
                      <rect
                        x={dateX}
                        y={geom.volBottom - 12}
                        width={dateW}
                        height="12"
                        rx="2"
                        fill="var(--surface)"
                        stroke="var(--accent-border)"
                        strokeWidth="0.75"
                      />
                      <text
                        x={dateX + dateW / 2}
                        y={geom.volBottom - 3.5}
                        textAnchor="middle"
                        fill="var(--accent-light)"
                        fontSize="8"
                        fontFamily="var(--font-mono)"
                      >
                        {shortDate}
                      </text>
                    </g>
                  )
                })() : null}
              </svg>
            </div>

            <div className="kline-range-labels">
              <span>{geom.candles[0]?.bar.date}</span>
              <span>
                区间低 {geom.minPrice.toFixed(2)} / 高 {geom.maxPrice.toFixed(2)}
              </span>
              <span>{geom.candles[geom.candles.length - 1]?.bar.date}</span>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

type CyqRenderBars = {
  rects: Array<{ y: number; h: number; w: number; profit: boolean }>
  curY: number | null
  avgCostY: number | null
}

/** 静态 K 线、均线、参考线与 CYQ 筹码柱层：与十字线 hover/pinned 状态解耦，滑动查价时零重绘 850+ SVG 节点。 */
const StaticKlineSvgLayer = memo(function StaticKlineSvgLayer({
  geom,
  refLineLabelYs,
  cyqRenderBars,
}: {
  geom: KlineChartGeometry
  refLineLabelYs: number[]
  cyqRenderBars: CyqRenderBars | null
}) {
  const priceRange = Math.max(geom.paddedMax - geom.paddedMin, 0.0001)
  const priceH = Math.max(1, geom.priceBottom - geom.priceTop)
  const yOf = (p: number) => geom.priceTop + ((geom.paddedMax - p) / priceRange) * priceH
  const midPrice = (geom.maxPrice + geom.minPrice) / 2
  const gridLevels = [
    { price: geom.maxPrice, y: yOf(geom.maxPrice) },
    { price: midPrice, y: yOf(midPrice) },
    { price: geom.minPrice, y: yOf(geom.minPrice) },
  ]
  return (
    <>
      {gridLevels.map((lv, idx) => (
        <g key={idx} aria-hidden="true">
          <line
            x1={geom.plotLeft}
            y1={lv.y}
            x2={geom.plotRight}
            y2={lv.y}
            stroke="var(--border-subtle)"
            strokeDasharray="2 3"
            strokeWidth="0.75"
          />
          <text
            x={geom.plotLeft + 2}
            y={Math.max(geom.priceTop + 7, Math.min(geom.priceBottom - 2, lv.y - 2))}
            fill="var(--muted)"
            opacity="0.6"
            fontSize="7.5"
            fontFamily="var(--font-mono)"
          >
            {lv.price.toFixed(2)}
          </text>
        </g>
      ))}
      <line
        x1="4"
        y1={geom.priceBottom + 4}
        x2={geom.plotRight}
        y2={geom.priceBottom + 4}
        stroke="var(--border)"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      {geom.refLines.map((line, idx) => {
        const color =
          line.tone === "target"
            ? "var(--up)"
            : line.tone === "stop"
              ? "var(--down)"
              : "var(--gold)"
        const labelY = refLineLabelYs[idx] ?? Math.max(geom.priceTop + 8, line.y - 2)
        return (
          <g key={`${line.tone}-${line.label}`}>
            <line
              x1={geom.plotLeft}
              y1={line.y}
              x2={geom.plotRight}
              y2={line.y}
              stroke={color}
              strokeWidth="0.9"
              strokeDasharray="3 2"
              opacity="0.72"
            />
            <text
              x={geom.plotRight - 2}
              y={labelY}
              textAnchor="end"
              fill={color}
              fontSize="8.5"
              fontFamily="var(--font-mono)"
            >
              {line.label} {line.price.toFixed(2)}
            </text>
          </g>
        )
      })}
      {geom.candles.map((c) => {
        const color = c.up ? "var(--up)" : "var(--down)"
        const half = c.width / 2
        return (
          <g key={c.bar.date}>
            <line
              x1={c.x}
              y1={c.wickTop}
              x2={c.x}
              y2={c.wickBottom}
              stroke={color}
              strokeWidth={c.width < 1.5 ? 0.7 : 1.1}
            />
            <rect
              x={c.x - half}
              y={c.bodyTop}
              width={c.width}
              height={c.bodyHeight}
              fill={color}
              rx="0.6"
            />
            <rect
              x={c.x - half}
              y={c.volTop}
              width={c.width}
              height={c.volHeight}
              fill={color}
              opacity="0.45"
              rx="0.5"
            />
          </g>
        )
      })}
      {geom.ma5Path ? (
        <polyline
          points={geom.ma5Path}
          fill="none"
          stroke="var(--gold)"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      ) : null}
      {geom.ma10Path ? (
        <polyline
          points={geom.ma10Path}
          fill="none"
          stroke="var(--accent-light)"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      ) : null}
      {geom.ma20Path ? (
        <polyline
          points={geom.ma20Path}
          fill="none"
          stroke="var(--kline-ma20, #a855f7)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      ) : null}
      {cyqRenderBars ? (
        <g aria-label="右侧 CYQ 筹码分布峰">
          <line
            x1={geom.cyqLeft - 4}
            y1={geom.priceTop}
            x2={geom.cyqLeft - 4}
            y2={geom.priceBottom}
            stroke="var(--border)"
            strokeWidth="0.9"
          />
          {cyqRenderBars.rects.map((r, i) => (
            <rect
              key={i}
              x={geom.cyqLeft}
              y={r.y}
              width={r.w}
              height={r.h}
              fill={r.profit ? "var(--up)" : "var(--cyq-overhead, #38bdf8)"}
              opacity={r.profit ? 0.62 : 0.72}
            />
          ))}
          {cyqRenderBars.curY != null ? (
            <line
              x1={geom.cyqLeft - 4}
              y1={cyqRenderBars.curY}
              x2={geom.cyqLeft + geom.cyqWidth}
              y2={cyqRenderBars.curY}
              stroke="var(--up)"
              strokeWidth="0.9"
              strokeDasharray="2 2"
              opacity="0.8"
            />
          ) : null}
          {cyqRenderBars.avgCostY != null ? (
            <line
              x1={geom.cyqLeft}
              y1={cyqRenderBars.avgCostY}
              x2={geom.cyqLeft + geom.cyqWidth}
              y2={cyqRenderBars.avgCostY}
              stroke="var(--gold)"
              strokeWidth="1.15"
              strokeDasharray="2 2"
            />
          ) : null}
          <text
            x={geom.cyqLeft + geom.cyqWidth / 2}
            y={geom.volBottom - 2}
            textAnchor="middle"
            fill="var(--muted)"
            fontSize="8.5"
            fontFamily="var(--font-mono)"
          >
            CYQ峰
          </text>
        </g>
      ) : null}
    </>
  )
})
