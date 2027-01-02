import { memo } from "react"
import { useAsyncStockResource } from "../hooks/useAsyncStockResource"
import {
  clearStockCharacter,
  formatCharacterScore,
  loadStockCharacter,
  peekStockCharacter,
  presentStockCharacter,
  type CharacterPresentation,
  type StockCharacter,
} from "../stockCharacter"

function scoreTone(score: number | null | undefined): string {
  if (typeof score !== "number" || !Number.isFinite(score)) return ""
  if (score >= 70) return " is-high"
  if (score >= 45) return " is-mid"
  return ""
}

function fmtPct(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—"
  return `${v.toFixed(2)}%`
}

export const StockCharacterCard = memo(function StockCharacterCard({ code }: { code: string }) {
  const { phase, retry } = useAsyncStockResource(
    code,
    loadStockCharacter,
    clearStockCharacter,
    "日 K 数据源暂时无法访问",
    peekStockCharacter,
  )
  const raw = phase.kind === "ok" ? phase.data : null
  const view = presentStockCharacter(phase.kind === "ok" ? phase.data : phase)
  return (
    <div className="drawer-card-group character-card">
      <div className="drawer-group-title">
        <span>{view.title}</span>
      </div>
      <CharacterBody view={view} raw={raw} onRetry={retry} />
    </div>
  )
})

function CharacterBody({
  view,
  raw,
  onRetry,
}: {
  view: CharacterPresentation
  raw: StockCharacter | null
  onRetry: () => void
}) {
  if (view.kind === "ready" && raw) {
    const totalNum = typeof raw.total === "number" && Number.isFinite(raw.total) ? raw.total : null
    const dims = [
      {
        label: "涨停表现",
        score: raw.limitScore,
        stat: `涨停 ${raw.limitUpDays} / 可判 ${raw.limitJudgedDays}`,
        title: `收盘涨停 ${raw.limitUpDays} / 可判断 ${raw.limitJudgedDays} / 无法判断 ${raw.limitUnknownDays}`,
      },
      {
        label: "连涨韧性",
        score: raw.streakScore,
        stat: `最长 ${raw.maxUpStreak} 天 · 阳 ${raw.upDays}/${raw.upPairs || 0}`,
        title: `最长连涨 ${raw.maxUpStreak} 天，上涨 ${raw.upDays}/${raw.upPairs || 0}`,
      },
      {
        label: "弹性波动",
        score: raw.volatilityScore,
        stat: `标准差 ${fmtPct(raw.dailyStdevPct)} · 振幅 ${fmtPct(raw.avgAmplitudePct)}`,
        title: `日收益标准差 ${fmtPct(raw.dailyStdevPct)}，平均振幅 ${fmtPct(raw.avgAmplitudePct)}`,
      },
      {
        label: "成交活跃",
        score: raw.activityScore,
        stat: `均换手 ${fmtPct(raw.avgTurnoverPct)} (${raw.turnoverDays}天)`,
        title: `平均换手 ${fmtPct(raw.avgTurnoverPct)}，样本 ${raw.turnoverDays} 天`,
      },
    ]
    const extraTags: string[] = []
    if (raw.droppedToday) extraTags.push("已排除未收盘当日")
    if (raw.suspendedDays > 0) extraTags.push(`停牌/零成交 ${raw.suspendedDays} 天`)
    if (raw.longGaps > 0) extraTags.push(`长间隔 ${raw.longGaps} 处`)

    return (
      <div className="char-card-box">
        <div className="char-total-head">
          <div className="char-total-row">
            <span className="kv-k">股性总分</span>
            <strong
              className={`char-total-score font-mono${totalNum == null ? " is-muted" : scoreTone(totalNum)}`}
            >
              {view.total}
              {totalNum != null ? <span style={{ fontSize: 10.5, fontWeight: 500, marginLeft: 2 }}>/100</span> : null}
            </strong>
          </div>
          {totalNum != null ? (
            <div className="char-bar-track" aria-hidden="true">
              <div
                className={`char-bar-fill${scoreTone(totalNum)}`}
                style={{ width: `${Math.max(2, Math.min(100, totalNum))}%` }}
              />
            </div>
          ) : null}
          <div className="char-total-meta font-mono">
            近 {raw.windowDays || 60} 日 · 有效样本 {raw.sampleDays}/{raw.minDays || 40} 天 · 截至 {raw.asOf || "—"}
          </div>
        </div>

        <div className="char-dim-list">
          {dims.map((dim) => {
            const text = formatCharacterScore(dim.score)
            const hasScore = typeof dim.score === "number" && Number.isFinite(dim.score)
            return (
              <div className="char-dim-item" key={dim.label} title={dim.title}>
                <div className="char-dim-top">
                  <span className="char-dim-name">{dim.label}</span>
                  <span className="char-dim-stat font-mono">{dim.stat}</span>
                  <span className={`char-dim-val font-mono${hasScore ? "" : " is-na"}`}>{text}</span>
                </div>
                <div className="char-bar-track char-dim-track" aria-hidden="true">
                  <div
                    className={`char-bar-fill${scoreTone(dim.score)}`}
                    style={{ width: hasScore ? `${Math.max(3, Math.min(100, dim.score!))}%` : "0%" }}
                  />
                </div>
              </div>
            )
          })}
        </div>

        {extraTags.length > 0 ? (
          <div className="char-meta-tags">
            {extraTags.map((tag) => (
              <span key={tag} className="char-meta-tag">
                {tag}
              </span>
            ))}
          </div>
        ) : null}

        <details className="character-details">
          <summary>查看股性说明与评分细则</summary>
          <p className="character-note">{view.message}</p>
          <p className="character-note">{view.ruleNote}</p>
          <p className="character-source">来源：{view.source}</p>
        </details>
      </div>
    )
  }
  if (view.kind === "loading") {
    return (
      <div className="char-card-box char-skeleton-pad" role="status" aria-live="polite" aria-busy="true">
        <div className="char-total-row">
          <span className="kv-k">股性总分</span>
          <span className="skeleton-block" style={{ width: 42, height: 18 }} />
        </div>
        <span className="skeleton-block" style={{ width: "100%", height: 5, borderRadius: 99 }} />
        <span className="skeleton-block" style={{ width: "100%", height: 22 }} />
        <span className="skeleton-block" style={{ width: "100%", height: 22 }} />
        <span className="skeleton-block" style={{ width: "100%", height: 22 }} />
        <span className="char-total-meta">正在计算股性指标…</span>
      </div>
    )
  }
  if (view.kind === "error") {
    return (
      <div className="modern-kv-grid">
        <div className="kv-box full-col">
          <span className="kv-k">股性指标</span>
          <span className="kv-v">暂不可用</span>
        </div>
        <p className="character-note">{view.note}</p>
        <div className="kv-box full-col holder-retry-row">
          <button type="button" className="btn holder-retry" onClick={onRetry}>
            重试
          </button>
        </div>
      </div>
    )
  }
  return null
}
