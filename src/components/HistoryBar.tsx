import { memo, useEffect, useState } from "react"
import type { HistoryDiff } from "../historyDiff"
import "./HistoryBar.css"

type Props = {
  dates: string[]
  selectedDate: string
  loading: boolean
  diffOpen?: boolean
  diffLoading?: boolean
  diff?: HistoryDiff | null
  onChangeDate: (date: string) => void
  onToggleDiff?: () => void
  onSelectStock?: (code: string) => void
  onExit: () => void
}

export const HistoryBar = memo(function HistoryBar({
  dates,
  selectedDate,
  loading,
  diffOpen = false,
  diffLoading = false,
  diff = null,
  onChangeDate,
  onToggleDiff,
  onSelectStock,
  onExit,
}: Props) {
  const [showDropped, setShowDropped] = useState(false)
  const index = dates.indexOf(selectedDate)
  const hasOlder = index >= 0 && index < dates.length - 1
  const hasNewer = index > 0

  useEffect(() => {
    setShowDropped(false)
  }, [selectedDate, diffOpen])

  return (
    <div className="history-bar-wrap" role="region" aria-label="历史交易日回溯">
      <div className="history-bar">
        <div className="history-bar-left">
          <span className="history-bar-tag">历史回溯</span>
          <span>
            正在查看 <strong>{selectedDate}</strong> 本地历史快照（零外网重建）
            {loading ? " · 加载中…" : ""}
          </span>
        </div>
        <div className="history-bar-controls">
          {onToggleDiff ? (
            <button
              type="button"
              className={`btn${diffOpen ? " primary" : ""}`}
              style={{ padding: "4px 9px", fontSize: 12 }}
              disabled={!hasOlder || loading}
              aria-pressed={diffOpen}
              onClick={onToggleDiff}
              title={hasOlder ? `对比 ${dates[index + 1]} 的晋级、新进与断板变化` : "没有更早的交易日可对比"}
            >
              {diffLoading ? "对比加载…" : diffOpen ? "收起对比" : "对比前一日"}
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            style={{ padding: "4px 9px", fontSize: 12 }}
            disabled={!hasOlder || loading}
            onClick={() => hasOlder && onChangeDate(dates[index + 1])}
            title="查看更早一个交易日"
          >
            ← 前一日
          </button>
          <select
            className="history-date-select"
            aria-label="选择历史交易日"
            value={selectedDate}
            disabled={loading}
            onChange={(e) => onChangeDate(e.target.value)}
          >
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            style={{ padding: "4px 9px", fontSize: 12 }}
            disabled={!hasNewer || loading}
            onClick={() => hasNewer && onChangeDate(dates[index - 1])}
            title="查看更新一个交易日"
          >
            后一日 →
          </button>
          <button
            type="button"
            className="btn primary"
            style={{ padding: "4px 10px", fontSize: 12 }}
            onClick={onExit}
          >
            返回最新
          </button>
        </div>
      </div>

      {diffOpen && diff ? (
        <div className="history-diff-strip">
          <div className="history-diff-summary">
            <span className="muted">对比 {diff.prevDate} → {diff.currentDate}：</span>
            <span className="history-diff-pill is-promoted">
              晋级 <strong>{diff.promoted.length}</strong> 只（晋级率 {diff.promotionRate.toFixed(1)}%）
            </span>
            <span className="history-diff-pill is-entrant">
              新进 <strong>{diff.entrants.length}</strong> 只
            </span>
            {diff.dropped.length > 0 ? (
              <button
                type="button"
                className={`history-diff-pill is-dropped${showDropped ? " is-active" : ""}`}
                aria-expanded={showDropped}
                onClick={() => setShowDropped((v) => !v)}
                title="点击展开或收起断板/退出标的列表"
              >
                断板/退出 <strong>{diff.dropped.length}</strong> 只 {showDropped ? "▴" : "▾"}
              </button>
            ) : (
              <span className="history-diff-pill is-dropped">
                断板/退出 <strong>0</strong> 只
              </span>
            )}
            {diff.risingSectors.length > 0 ? (
              <span className="history-diff-sectors">
                升温：
                {diff.risingSectors.map((s) => (
                  <span key={`up-${s.industry}`} className="history-sector-chip is-up">
                    {s.industry} +{s.delta}
                  </span>
                ))}
              </span>
            ) : null}
            {diff.coolingSectors.length > 0 ? (
              <span className="history-diff-sectors">
                退潮：
                {diff.coolingSectors.map((s) => (
                  <span key={`dn-${s.industry}`} className="history-sector-chip is-down">
                    {s.industry} {s.delta}
                  </span>
                ))}
              </span>
            ) : null}
          </div>

          {diff.promoted.length > 0 ? (
            <div className="history-diff-list">
              <span className="history-diff-list-label">高标晋级</span>
              {diff.promoted.slice(0, 10).map((item) => (
                <button
                  key={`p-${item.code}`}
                  type="button"
                  className="history-stock-chip is-promoted"
                  onClick={() => onSelectStock?.(item.code)}
                  title={`${item.name}(${item.code}) · ${item.industry} · ${item.prevDays}→${item.currDays}天`}
                >
                  {item.name} <em>{item.prevDays}→{item.currDays}</em>
                </button>
              ))}
            </div>
          ) : null}

          {showDropped && diff.dropped.length > 0 ? (
            <div className="history-diff-list">
              <span className="history-diff-list-label">断板/退出 ({diff.dropped.length})</span>
              {diff.dropped.slice(0, 18).map((item) => (
                <span
                  key={`d-${item.code}`}
                  className="history-stock-chip is-dropped"
                  title={`${item.name}(${item.code}) · ${item.industry} · 前日 ${item.prevDays} 天`}
                >
                  {item.name} <em>前{item.prevDays}天</em>
                </span>
              ))}
              {diff.dropped.length > 18 ? (
                <span className="muted">等共 {diff.dropped.length} 只</span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
