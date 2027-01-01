import { memo } from "react"
import "./StrategyBar.css"
import {
  STRATEGIES,
  STRATEGY_GROUPS,
  getStrategy,
  type StrategyId,
} from "../strategies"
import type { BoardKind } from "../types"

type Props = {
  activeId: StrategyId
  counts: Record<StrategyId, number>
  sourceTotals: Partial<Record<BoardKind, number>>
  hasChipMetrics: boolean
  maxSampleDays: number
  uptrendWithPullback: boolean
  refreshing: boolean
  onSelect: (id: StrategyId) => void
  onTogglePullback: () => void
  onRefresh: () => void
}

export const StrategyBar = memo(function StrategyBar({
  activeId,
  counts,
  sourceTotals,
  hasChipMetrics,
  maxSampleDays,
  uptrendWithPullback,
  refreshing,
  onSelect,
  onTogglePullback,
  onRefresh,
}: Props) {
  const active = getStrategy(activeId)
  const activeSourceCount = sourceTotals[active.source] ?? 0
  const needsSourceSync = activeSourceCount === 0
  const needsChipRefresh =
    !needsSourceSync &&
    active.requiresChipMetrics &&
    (!hasChipMetrics || maxSampleDays < 20)

  const refreshBtnLabel =
    active.source === "jjzt"
      ? "刷新昨涨今红"
      : active.source === "zt"
        ? "刷新涨停池"
        : "刷新全市场"

  return (
    <section className="strategy-bar" aria-label="策略板块切换与规则">
      <div className="strategy-groups">
        {STRATEGY_GROUPS.map((group) => {
          const items = STRATEGIES.filter((s) => s.group === group.id)
          if (items.length === 0) return null
          return (
            <div key={group.id} className="strategy-group-row">
              <span className="strategy-group-label">{group.label}</span>
              <div className="strategy-tabs" role="tablist" aria-label={`${group.label}策略`}>
                {items.map((strategy) => {
                  const globalIdx = STRATEGIES.findIndex((s) => s.id === strategy.id) + 1
                  const on = strategy.id === activeId
                  const srcLoaded = (sourceTotals[strategy.source] ?? 0) > 0
                  const count = counts[strategy.id] ?? 0
                  return (
                    <button
                      key={strategy.id}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      className={`strategy-tab${on ? " on" : ""}`}
                      onClick={() => onSelect(strategy.id)}
                      title={`${strategy.tagline}（数据源：${strategy.sourceLabel}）`}
                    >
                      <span className="strategy-tab-idx font-mono">S{globalIdx}</span>
                      <span className="strategy-tab-name">{strategy.name}</span>
                      <span className="strategy-tab-count font-mono">
                        {srcLoaded ? count : "--"}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      <div className="strategy-detail-row">
        <div className="strategy-desc">
          <div className="strategy-desc-left">
            <span className="strategy-source-pill">{active.sourceLabel}</span>
            <span className="strategy-tagline">{active.tagline}</span>
          </div>
          <span className="strategy-meta font-mono">
            扫描 {active.sourceLabel} {activeSourceCount} 只
            {active.source === "lxsz" && maxSampleDays > 0 ? ` · 本地 ${maxSampleDays} 日筹码库` : ""}
          </span>
        </div>

        <div className="strategy-rules" aria-label="当前策略规则明细">
          {active.rules.map((rule) => (
            <span key={rule} className="strategy-rule-chip">
              {rule}
            </span>
          ))}
          {active.supportsPullbackToggle ? (
            <button
              type="button"
              className={`strategy-subtoggle${uptrendWithPullback ? " on" : ""}`}
              aria-pressed={uptrendWithPullback}
              onClick={onTogglePullback}
              title="仅保留近 3–5 日趋势中包含回调/下跌日的震荡上涨股"
            >
              {uptrendWithPullback ? "✓ 仅看含回调" : "+ 仅看含回调"}
            </button>
          ) : null}
        </div>
      </div>

      {needsSourceSync || needsChipRefresh ? (
        <div className="strategy-refresh-notice" role="status">
          <span>
            {needsSourceSync
              ? `尚未拉取「${active.sourceLabel}」快照数据，点击右侧「${refreshBtnLabel}」即可开始策略扫描。`
              : !hasChipMetrics
                ? "当前全市场缓存尚未生成筹码指标，点击右侧「刷新全市场」即可从本地行情库计算 CYQ 筹码与均线乖离。"
                : `当前本地行情库仅有 ${maxSampleDays} 个交易日（建议 ≥ 20 日以完整计算均线与 CYQ 筹码峰），点击右侧「刷新全市场」补齐历史日线。`}
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={onRefresh}
            disabled={refreshing}
          >
            {refreshing ? "同步中…" : refreshBtnLabel}
          </button>
        </div>
      ) : null}
    </section>
  )
})
