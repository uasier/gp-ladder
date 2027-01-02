import { useEffect, useMemo, useRef, useState } from "react"
import { useCopyFeedback } from "../hooks/useCopyFeedback"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import { getPrice, getTodayPct, pctClass } from "../stock"
import type { BoardKind, StockPickRequest, StockPickResult, StockRow } from "../types"
import { resolveStockPickWatch, type ResolvedStockPickWatch } from "../stockPickWatch"
import "./StockPickModal.css"

const BOARD_LABELS: Record<BoardKind, string> = {
  lxsz: "连涨天梯",
  zt: "涨停天梯",
  jjzt: "昨日涨停",
}

type Props = {
  open: boolean
  loading: boolean
  startedAt?: number | null
  error: string | null
  source: StockPickRequest | null
  result: StockPickResult | null
  onClose: () => void
  onCancel?: () => void
  onRetry: () => void
  onSettings: () => void
  isWatched?: (code: string) => boolean
  onAddWatch?: (resolved: ResolvedStockPickWatch) => void
  onInspectStock?: (code: string, item: StockRow | null, scene: BoardKind) => void
  onAnalyzeStock?: (item: StockRow, scene: BoardKind) => void
}

export function StockPickModal({
  open,
  loading,
  startedAt = null,
  error,
  source,
  result,
  onClose,
  onCancel,
  onRetry,
  onSettings,
  isWatched,
  onAddWatch,
  onInspectStock,
  onAnalyzeStock,
}: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const backdropDownRef = useRef(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const isMobile = useIsMobile()
  const [elapsedSec, setElapsedSec] = useState(0)
  const { copied, failed: copyFailed, copy } = useCopyFeedback(1800, `${open}-${result?.createdAt ?? ""}`)
  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: true,
    onDismiss: onClose,
  })

  useEffect(() => {
    if (!open || !loading) {
      setElapsedSec(0)
      return
    }
    const base = startedAt ?? Date.now()
    const sync = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)))
    sync()
    const id = window.setInterval(sync, 1000)
    return () => window.clearInterval(id)
  }, [open, loading, startedAt])

  useDialogFocus(open && source != null, panel, closeButton)

  const scene = result?.scene ?? source?.scene ?? "lxsz"
  const count = useMemo(
    () => result?.candidateCount ?? (source ? new Set(source.rows.map((row) => row["股票代码"])).size : 0),
    [result?.candidateCount, source],
  )
  const resolvedPicks = useMemo(
    () =>
      result && source
        ? result.picks.map((pick) => ({
            pick,
            resolved: resolveStockPickWatch(pick, source.rows, scene),
          }))
        : [],
    [result, source, scene],
  )

  if (!open || !source) return null
  const quoteAt = source.quoteAt || source.updatedAt

  function handleCopyResult() {
    if (!result) return
    const lines = [
      `【AI 选股 · ${BOARD_LABELS[scene]}】（${result.candidateCount} 选 ${result.picks.length}）`,
      result.summary,
      "",
      ...result.picks.map(
        (p, i) =>
          `${i + 1}. ${p.name}（${p.code}）相对评分 ${p.score}\n   入选理由：${p.reason}\n   主要风险：${p.risk}\n   观察条件：${p.watch}`,
      ),
    ]
    void copy(lines.join("\n"))
  }

  return (
    <div
      className="modal-backdrop stock-pick-backdrop"
      style={sheetSwipe.maskStyle}
      onMouseDown={(event) => {
        backdropDownRef.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (backdropDownRef.current && event.target === event.currentTarget) onClose()
        backdropDownRef.current = false
      }}
    >
      <div
        ref={panel}
        className="modal stock-pick-modal"
        style={sheetSwipe.sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="stock-pick-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === "Escape") {
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <div className="sheet-grab-bar" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header className="stock-pick-header" {...sheetSwipe.handleTouchProps}>
          <div className="stock-pick-header-title">
            <span className="stock-pick-eyebrow">DeepSeek · 短线候选</span>
            <h2 id="stock-pick-title">AI 快速选股</h2>
          </div>
          <div className="stock-pick-header-actions">
            {result && !loading ? (
              <button type="button" className="btn" onClick={handleCopyResult}>
                {copied ? "已复制 ✓" : copyFailed ? "复制失败" : "复制选股结果"}
              </button>
            ) : null}
            {loading && onCancel ? (
              <button type="button" className="btn" onClick={onCancel}>
                取消选股
              </button>
            ) : null}
            {loading ? (
              <button ref={closeButton} type="button" className="btn" onClick={onClose}>
                收起
              </button>
            ) : (
              <button
                ref={closeButton}
                type="button"
                className="modal-close"
                onClick={onClose}
                aria-label="关闭"
                title="关闭 (Esc)"
              >
                ✕
              </button>
            )}
          </div>
        </header>
        <div className="stock-pick-context">
          <span>{BOARD_LABELS[scene]} · 本次筛选 {count} 只</span>
          <span>行情时间：{quoteAt || "未知"}</span>
        </div>
        <div className="stock-pick-body" aria-busy={loading}>
          {loading ? (
            <div className="stock-pick-loading" role="status">
              <div className="an-loading-bar" />
              <strong>正在比较 {count} 只候选股票…{elapsedSec > 0 ? ` (${elapsedSec}s)` : ""}</strong>
              <p>将选出最多 4 只，并说明入选理由与主要风险。</p>
              <span>收起后可从顶部「选股中…」重新打开查看进度。</span>
              <div className="stock-pick-grid stock-pick-skeleton-grid" aria-hidden="true">
                {Array.from({ length: 4 }, (_, idx) => (
                  <div key={idx} className="stock-pick-card stock-pick-skeleton-card">
                    <div className="stock-pick-skeleton-head">
                      <span className="skeleton-block" style={{ width: 22, height: 16 }} />
                      <span className="skeleton-block" style={{ width: "44%", height: 16 }} />
                      <span className="skeleton-block" style={{ width: 34, height: 22, marginLeft: "auto" }} />
                    </div>
                    <span className="skeleton-block" style={{ width: "68%", height: 12 }} />
                    <span className="skeleton-block" style={{ width: "100%", height: 34 }} />
                    <span className="skeleton-block" style={{ width: "86%", height: 28 }} />
                  </div>
                ))}
              </div>
            </div>
          ) : error ? (
            <div className="stock-pick-error" role="alert">
              <strong>本次选股未完成</strong>
              <p>{error}</p>
              <button type="button" className="btn primary" onClick={onRetry}>重试这批候选</button>
            </div>
          ) : result ? (
            <>
              <p className="stock-pick-summary">{result.summary}</p>
              {count < 4 ? <p className="stock-pick-note">候选不足 4 只，已按实际数量分析。</p> : null}
              <div className="stock-pick-grid">
                {resolvedPicks.map(({ pick, resolved }, index) => {
                  const added = resolved.ok && (isWatched?.(resolved.code) ?? false)
                  const identity = resolved.ok ? `${resolved.name} ${resolved.code} ${resolved.marketLabel}` : ""
                  // 复用 resolveStockPickWatch 核验后的真实标的，防止 AI 幻觉错配代码或仅填名称时误查/失联
                  const sourceRow = resolved.ok ? resolved.row : null
                  const inspectCode = resolved.ok ? resolved.code : null
                  const hasAnalyzeFacts = sourceRow != null && Object.keys(sourceRow).length > 2
                  const priceVal = sourceRow ? getPrice(sourceRow) : null
                  const todayPctVal = sourceRow ? getTodayPct(sourceRow) : null
                  const daysVal = sourceRow ? Number(sourceRow["连板天数"] || sourceRow["连涨天数"]) || 0 : 0
                  const industryVal = sourceRow?.["所属行业"]?.trim() || ""
                  const hasQuoteStrip =
                    priceVal != null || todayPctVal != null || daysVal > 0 || industryVal !== ""
                  return (
                    <article className="stock-pick-card" key={`${pick.code}-${index}`}>
                      <div className="stock-pick-card-heading">
                        <span className="stock-pick-rank">{String(index + 1).padStart(2, "0")}</span>
                        <div className="stock-pick-identity">
                          {onInspectStock && inspectCode ? (
                            <button
                              type="button"
                              className="stock-pick-identity-btn"
                              onClick={() => onInspectStock(inspectCode, sourceRow, scene)}
                              title="点击查看 K 线与标的详情"
                            >
                              <h3>
                                {resolved.ok ? resolved.name : pick.name} <em className="stock-pick-inspect-cue">↗</em>
                              </h3>
                              <span>{inspectCode}</span>
                            </button>
                          ) : (
                            <>
                              <h3>{pick.name}</h3>
                              <span>{pick.code || "--"}</span>
                            </>
                          )}
                        </div>
                        <div className="stock-pick-score"><strong className="font-mono">{pick.score}</strong><span>相对评分</span></div>
                      </div>
                      {hasQuoteStrip ? (
                        <div className="stock-pick-telemetry font-mono">
                          {priceVal != null ? <span>现价 {priceVal.toFixed(2)}</span> : null}
                          {todayPctVal != null ? (
                            <span className={pctClass(todayPctVal)}>
                              今日 {todayPctVal > 0 ? "+" : ""}{todayPctVal.toFixed(2)}%
                            </span>
                          ) : null}
                          {daysVal > 0 ? (
                            <span>{daysVal}{scene === "lxsz" ? "天" : "板"}</span>
                          ) : null}
                          {industryVal ? <span className="stock-pick-ind">{industryVal}</span> : null}
                        </div>
                      ) : null}
                      {onAddWatch && !resolved.ok ? <p className="stock-pick-watch-note">{resolved.message}</p> : null}
                      <dl>
                        <div><dt>入选理由</dt><dd>{pick.reason}</dd></div>
                        <div className="stock-pick-risk"><dt>主要风险</dt><dd>{pick.risk}</dd></div>
                        <div><dt>观察条件</dt><dd>{pick.watch}</dd></div>
                      </dl>
                      {(onAnalyzeStock && sourceRow && hasAnalyzeFacts) || onAddWatch ? (
                        <div className="stock-pick-actions-row">
                          {onAnalyzeStock && sourceRow && hasAnalyzeFacts ? (
                            <button
                              type="button"
                              className="btn stock-pick-watch"
                              onClick={() => onAnalyzeStock(sourceRow, scene)}
                              title={`对 ${resolved.ok ? resolved.name : pick.name} 发起单股深度复盘`}
                            >
                              深度复盘
                            </button>
                          ) : null}
                          {onAddWatch ? (
                            resolved.ok ? (
                              <button
                                type="button"
                                className={`btn stock-pick-watch${added ? " is-added" : ""}`}
                                aria-pressed={added}
                                aria-label={added ? `已加入自选 ${identity}，点击编辑` : `加入自选 ${identity}`}
                                title={added ? `已在自选池，点击编辑 · ${identity}` : `加入自选池 · ${identity}`}
                                onClick={() => onAddWatch(resolved)}
                              >
                                <WatchMark added={added} />
                                {added ? "已加入" : "加入自选"}
                              </button>
                            ) : (
                              <button type="button" className="btn stock-pick-watch" disabled title={resolved.message} aria-label={resolved.message}>
                                无法加入
                              </button>
                            )
                          ) : null}
                        </div>
                      ) : null}
                    </article>
                  )
                })}
              </div>
              <p className="stock-pick-meta">{result.model} · 生成于 {result.createdAt}</p>
            </>
          ) : null}
        </div>
        <footer className="stock-pick-footer">
          <p>基于本次快照的相对比较，仅供研究参考。</p>
          <button type="button" className="btn" onClick={onSettings} disabled={loading}>选股提示词</button>
        </footer>
      </div>
    </div>
  )
}

function WatchMark({ added }: { added: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill={added ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  )
}
