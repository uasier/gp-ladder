import { useEffect, useMemo, useState } from "react"
import "./StockKlineCard.css"
import { buildKlineGeometry, clearStockKline, loadStockKline } from "../kline"
import { pctClass } from "../stock"
import { errorMessage } from "../storage"
import type { StockKlineView } from "../types"

type Props = {
  code: string
}

type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ok"; data: StockKlineView }

export function StockKlineCard({ code }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" })
  const [attempt, setAttempt] = useState(0)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    setPhase({ kind: "loading" })
    setHoverIdx(null)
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

  const geom = useMemo(
    () => (phase.kind === "ok" ? buildKlineGeometry(phase.data.bars, 360, 176) : null),
    [phase],
  )

  const activeCandle = useMemo(() => {
    if (!geom || geom.candles.length === 0) return null
    if (hoverIdx != null && geom.candles[hoverIdx]) return geom.candles[hoverIdx]
    return geom.candles[geom.candles.length - 1]
  }, [geom, hoverIdx])

  function handlePointer(clientX: number, rect: DOMRect) {
    if (!geom || geom.candles.length === 0 || rect.width <= 0) return
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const idx = Math.min(geom.candles.length - 1, Math.floor(ratio * geom.candles.length))
    setHoverIdx(idx)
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
          <span>近 45 日 K 线走势</span>
        </span>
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
                <span>{geom.useTurnoverForSub ? "下栏: 换手" : "下栏: 成交量"}</span>
              </span>
              <span className="kline-source">
                {phase.data.source} · {phase.data.bars.length}日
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
            </div>

            <div
              className="kline-svg-wrap"
              onPointerMove={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
              onPointerDown={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
              onPointerLeave={() => setHoverIdx(null)}
            >
              <svg
                className="kline-svg"
                viewBox={`0 0 ${geom.width} ${geom.height}`}
                role="img"
                aria-label={`${code} 近 ${phase.data.bars.length} 个交易日 K 线走势图`}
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
                        opacity={hoverIdx === c.index ? 0.95 : 0.45}
                        rx="0.5"
                      />
                    </g>
                  )
                })}
                {geom.ma5Path ? (
                  <polyline
                    points={geom.ma5Path}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                ) : null}
                {geom.ma10Path ? (
                  <polyline
                    points={geom.ma10Path}
                    fill="none"
                    stroke="#60a5fa"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                ) : null}
                {hoverIdx != null && activeCandle ? (
                  <line
                    x1={activeCandle.x}
                    y1={geom.priceTop - 4}
                    x2={activeCandle.x}
                    y2={geom.volBottom}
                    stroke="var(--accent)"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                ) : null}
              </svg>
            </div>

            <div className="kline-range-labels">
              <span>{phase.data.bars[0]?.date}</span>
              <span>
                区间低 {geom.minPrice.toFixed(2)} / 高 {geom.maxPrice.toFixed(2)}
              </span>
              <span>{phase.data.bars[phase.data.bars.length - 1]?.date}</span>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
