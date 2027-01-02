import { memo } from "react"
import { useAsyncStockResource } from "../hooks/useAsyncStockResource"
import {
  clearStockCharacter,
  loadStockCharacter,
  presentStockCharacter,
  type CharacterPresentation,
} from "../stockCharacter"

export const StockCharacterCard = memo(function StockCharacterCard({ code }: { code: string }) {
  const { phase, retry } = useAsyncStockResource(
    code,
    loadStockCharacter,
    clearStockCharacter,
    "日 K 数据源暂时无法访问",
  )
  const view = presentStockCharacter(phase.kind === "ok" ? phase.data : phase)
  return (
    <div className="drawer-card-group character-card">
      <div className="drawer-group-title">
        <span>{view.title}</span>
      </div>
      <CharacterBody view={view} onRetry={retry} />
    </div>
  )
})

function CharacterBody({ view, onRetry }: { view: CharacterPresentation; onRetry: () => void }) {
  if (view.kind === "ready") {
    return (
      <div className="modern-kv-grid">
        <div className="kv-box">
          <span className="kv-k">股性总分</span>
          <span className="kv-v font-mono">{view.total}</span>
        </div>
        {view.rows.map((row) => (
          <div className="kv-box" key={row.label}>
            <span className="kv-k">{row.label}</span>
            <span className="kv-v font-mono">{row.value}</span>
          </div>
        ))}
        <details className="character-details">
          <summary>查看股性说明与评分细则</summary>
          <p className="character-note">{view.message}</p>
          <p className="character-note">{view.ruleNote}</p>
          <p className="character-source">来源：{view.source}</p>
        </details>
      </div>
    )
  }
  return (
    <div className="modern-kv-grid">
      <div className="kv-box full-col">
        <span className="kv-k">股性指标</span>
        <span className="kv-v">{view.kind === "loading" ? "正在计算…" : "暂不可用"}</span>
      </div>
      <p className="character-note">{view.note}</p>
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
