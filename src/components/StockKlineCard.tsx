import { memo, useEffect, useMemo, useState } from "react"
import "./StockKlineCard.css"
import { buildKlineGeometry, clearStockKline, loadStockKline } from "../kline"
import { pctClass } from "../stock"
import { errorMessage } from "../storage"
import type { StockKlineView } from "../types"
import type { WatchEntry } from "../watchlist"

type Props = {
  code: string
  watchEntry?: WatchEntry | null
}

type KlineSpan = 20 | 45 | 90
const KLINE_SPANS: KlineSpan[] = [20, 45, 90]

type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ok"; data: StockKlineView }

export const StockKlineCard = memo(function StockKlineCard({ code, watchEntry = null }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" })
  const [attempt, setAttempt] = useState(0)
  const [span, setSpan] = useState<KlineSpan>(45)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    setPhase({ kind: "loading" })
    setHoverIdx(null)
    setPinnedIdx(null)
    void loadStockKline(code)
      .then((data) => {
        if (!cancelled) setPhase({ kind: "ok", data })
      })
      .catch((err) => {
        if (!cancelled) setPhase({ kind: "error", message: errorMessage(err, "日 K 数据暂时不可用") })
      })
    return () => {
      cancelled = true
    }
  }, [code, attempt])

  const slicedBars = useMemo(() => {
    if (phase.kind !== "ok") return []
    const all = phase.data.bars
    return all.length > span ? all.slice(all.length - span) : all
  }, [phase, span])

  const geom = useMemo(() => {
    if (phase.kind !== "ok" || slicedBars.length === 0) return null
    const refs = watchEntry
      ? [
          { label: "成本", price: watchEntry.addedPrice, tone: "cost" as const },
          { label: "目标", price: watchEntry.targetPrice, tone: "target" as const },
          { label: "止损", price: watchEntry.stopPrice, tone: "stop" as const },
        ]
      : []
    return buildKlineGeometry(slicedBars, 360, 184, refs)
  }, [phase, slicedBars, watchEntry])

  const focusIdx = hoverIdx ?? pinnedIdx
  const activeCandle = useMemo(() => {
    if (!geom || geom.candles.length === 0) return null
    if (focusIdx != null && geom.candles[focusIdx]) return geom.candles[focusIdx]
    return geom.candles[geom.candles.length - 1]
  }, [geom, focusIdx])

  function indexFromClientX(clientX: number, rect: DOMRect): number | null {
    if (!geom || geom.candles.length === 0 || rect.width <= 0) return null
    const svgX = ((clientX - rect.left) / rect.width) * geom.width
    const plotW = Math.max(1, geom.width - geom.padX * 2)
    const ratio = Math.max(0, Math.min(1, (svgX - geom.padX) / plotW))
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
          <span>近 {slicedBars.length || span} 日 K 线走势</span>
        </span>
        <div className="kline-span-tabs" role="group" aria-label="K 线周期">
          {KLINE_SPANS.map((days) => (
            <button
              key={days}
              type="button"
              className={span === days ? "on" : ""}
              onClick={() => {
                setSpan(days)
                setHoverIdx(null)
                setPinnedIdx(null)
              }}
            >
              {days}日
            </button>
          ))}
        </div>
      </div>

      <div className="kline-card-box">
        {phase.kind === "loading" ? (
          <div className="kline-status">正在读取日 K 走势…</div>
        ) : phase.kind === "error" ? (
          <div className="kline-status">
            <span>{phase.message}</span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                clearStockKline(code)
                setAttempt((n) => n + 1)
              }}
            >
              重试
            </button>
          </div>
        ) : !geom || !activeCandle ? (
          <div className="kline-status">暂无可用日 K 数据</div>
        ) : (
          <>
            <div className="kline-head-bar">
              <span className="kline-legend">
                <span className="kline-ma5">━ MA5</span>
                <span className="kline-ma10">━ MA10</span>
                <span className="kline-ma20">━ MA20</span>
                <span>{geom.useTurnoverForSub ? "下栏: 换手" : "下栏: 量"}</span>
              </span>
              <span className="kline-source">
                {phase.data.source} · {slicedBars.length}日
              </span>
            </div>

            <div className="kline-readout">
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
              {activeCandle.bar.turnover != null ? (
                <span>换 {activeCandle.bar.turnover.toFixed(2)}%</span>
              ) : null}
              {activeCandle.ma5 != null ? <span className="kline-ma5">M5 {activeCandle.ma5.toFixed(2)}</span> : null}
              {activeCandle.ma10 != null ? <span className="kline-ma10">M10 {activeCandle.ma10.toFixed(2)}</span> : null}
              {activeCandle.ma20 != null ? <span className="kline-ma20">M20 {activeCandle.ma20.toFixed(2)}</span> : null}
            </div>

            <div
              className="kline-svg-wrap"
              onPointerMove={(e) => {
                if (e.pointerType === "touch") return
                setHoverIdx(indexFromClientX(e.clientX, e.currentTarget.getBoundingClientRect()))
              }}
              onPointerDown={(e) => {
                const idx = indexFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())
                if (idx != null) {
                  setPinnedIdx((cur) => (cur === idx ? null : idx))
                }
              }}
              onPointerLeave={() => setHoverIdx(null)}
            >
              <svg
                className="kline-svg"
                viewBox={`0 0 ${geom.width} ${geom.height}`}
                role="img"
                aria-label={`${code} 近 ${slicedBars.length} 个交易日 K 线走势图`}
              >
                <line
                  x1="4"
                  y1={geom.priceBottom + 4}
                  x2={geom.width - 4}
                  y2={geom.priceBottom + 4}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
                {geom.refLines.map((line) => {
                  const color =
                    line.tone === "target"
                      ? "var(--up)"
                      : line.tone === "stop"
                        ? "var(--down)"
                        : "var(--gold)"
                  return (
                    <g key={`${line.tone}-${line.label}`}>
                      <line
                        x1={geom.padX}
                        y1={line.y}
                        x2={geom.width - geom.padX}
                        y2={line.y}
                        stroke={color}
                        strokeWidth="0.9"
                        strokeDasharray="3 2"
                        opacity="0.72"
                      />
                      <text
                        x={geom.width - geom.padX - 2}
                        y={Math.max(geom.priceTop + 8, line.y - 2)}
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
                        strokeWidth="1.1"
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
                        opacity={focusIdx === c.index ? 0.95 : 0.45}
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
                {focusIdx != null && activeCandle ? (
                  <g>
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
                      x1={geom.padX}
                      y1={activeCandle.closeY}
                      x2={geom.width - geom.padX}
                      y2={activeCandle.closeY}
                      stroke="var(--accent)"
                      strokeWidth="0.85"
                      strokeDasharray="2 2"
                      opacity="0.7"
                    />
                    <rect
                      x={geom.padX}
                      y={Math.max(2, activeCandle.closeY - 7)}
                      width="40"
                      height="13"
                      rx="2"
                      fill="var(--accent)"
                    />
                    <text
                      x={geom.padX + 20}
                      y={Math.max(11, activeCandle.closeY + 2.5)}
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize="8.5"
                      fontFamily="var(--font-mono)"
                    >
                      {activeCandle.bar.close.toFixed(2)}
                    </text>
                  </g>
                ) : null}
              </svg>
            </div>

            <div className="kline-range-labels">
              <span>{slicedBars[0]?.date}</span>
              <span>
                区间低 {geom.minPrice.toFixed(2)} / 高 {geom.maxPrice.toFixed(2)}
              </span>
              <span>{slicedBars[slicedBars.length - 1]?.date}</span>
            </div>
          </>
        )}
      </div>
    </div>
  )
})
