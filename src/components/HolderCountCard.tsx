import { memo } from "react"
import { useAsyncStockResource } from "../hooks/useAsyncStockResource"
import { clearHolderCount, loadHolderCount, presentHolder, type HolderPresentation } from "../holders"

export const HolderCountCard = memo(function HolderCountCard({ code }: { code: string }) {
  const { phase, retry } = useAsyncStockResource(code, loadHolderCount, clearHolderCount, "股东人数数据源暂时无法访问")
  const view = presentHolder(phase.kind === "ok" ? phase.data : phase)
  return (
    <div className="drawer-card-group holder-card">
      <div className="drawer-group-title">
        <span>{view.title}</span>
      </div>
      <HolderBody view={view} onRetry={retry} />
    </div>
  )
})

function HolderBody({ view, onRetry }: { view: HolderPresentation; onRetry: () => void }) {
  if (view.kind === "ok") {
    return (
      <div className="modern-kv-grid">
        <div className="kv-box full-col">
          <span className="kv-k">股东人数</span>
          <span className="kv-v font-mono">{view.value}</span>
        </div>
        <div className="kv-box">
          <span className="kv-k">统计截止日</span>
          <span className="kv-v font-mono">{view.endDate}</span>
        </div>
        <div className="kv-box">
          <span className="kv-k">公告日期</span>
          <span className="kv-v font-mono">{view.noticeDate}</span>
        </div>
        <p className="holder-note">{view.note}</p>
      </div>
    )
  }
  return (
    <div className="modern-kv-grid">
      <div className="kv-box full-col">
        <span className="kv-k">股东人数</span>
        <span className="kv-v">{view.value}</span>
      </div>
      <p className="holder-note">{view.note}</p>
      {view.kind === "error" ? (
        <div className="kv-box full-col holder-retry-row">
          <button type="button" className="btn holder-retry" onClick={onRetry}>
            重试
          </button>
        </div>
      ) : null}
    </div>
  )
}
