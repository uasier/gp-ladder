import { memo } from "react"
import "./HistoryBar.css"

type Props = {
  dates: string[]
  selectedDate: string
  loading: boolean
  onChangeDate: (date: string) => void
  onExit: () => void
}

export const HistoryBar = memo(function HistoryBar({
  dates,
  selectedDate,
  loading,
  onChangeDate,
  onExit,
}: Props) {
  const index = dates.indexOf(selectedDate)
  const hasOlder = index >= 0 && index < dates.length - 1
  const hasNewer = index > 0

  return (
    <div className="history-bar" role="region" aria-label="历史交易日回溯">
      <div className="history-bar-left">
        <span className="history-bar-tag">历史回溯</span>
        <span>
          正在查看 <strong>{selectedDate}</strong> 本地历史快照（零外网重建）
          {loading ? " · 加载中…" : ""}
        </span>
      </div>
      <div className="history-bar-controls">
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
  )
})
