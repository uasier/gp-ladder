import { memo, useEffect, useRef, useState } from "react"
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
  includeBreakoutAccel?: boolean
  refreshing: boolean
  onSelect: (id: StrategyId) => void
  onTogglePullback: () => void
  onToggleAccel?: () => void
  onRefresh: () => void
}

export const StrategyBar = memo(function StrategyBar({
  activeId,
  counts,
  sourceTotals,
  hasChipMetrics,
  maxSampleDays,
  uptrendWithPullback,
  includeBreakoutAccel = false,
  refreshing,
  onSelect,
  onTogglePullback,
  onToggleAccel,
  onRefresh,
}: Props) {
  // 默认折叠详细规则，确保移动端与小屏桌面始终优先露出筛选结果列表；用户按需展开查看完整规则明细。
  const [rulesOpen, setRulesOpen] = useState(false)
  const activeTabRef = useRef<HTMLButtonElement | null>(null)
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

  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "nearest",
      inline: "nearest",
    })
  }, [activeId])

  return (
    <section className="strategy-bar" aria-label="策略板块切换与规则">
      {/* 单行横滑策略条：移动端不折行堆叠，桌面端紧凑一排，分组以轻量分隔呈现 */}
      <div className="strategy-rail" role="tablist" aria-label="量化筛选策略切换">
        {STRATEGY_GROUPS.map((group, groupIdx) => {
          const items = STRATEGIES.filter((s) => s.group === group.id)
          if (items.length === 0) return null
          return (
            <div key={group.id} className="strategy-rail-group">
              {groupIdx > 0 ? <span className="strategy-rail-sep" aria-hidden="true" /> : null}
              <span className="strategy-group-label">{group.label}</span>
              {items.map((strategy) => {
                const globalIdx = STRATEGIES.findIndex((s) => s.id === strategy.id) + 1
                const on = strategy.id === activeId
                const srcLoaded = (sourceTotals[strategy.source] ?? 0) > 0
                const count = counts[strategy.id] ?? 0
                return (
                  <button
                    key={strategy.id}
                    ref={on ? activeTabRef : undefined}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className={`strategy-tab${on ? " on" : ""}`}
                    onClick={() => onSelect(strategy.id)}
                    title={`${strategy.name}：${strategy.tagline}（数据源：${strategy.sourceLabel}）`}
                  >
                    <span className="strategy-tab-idx font-mono">S{globalIdx}</span>
                    <span className="strategy-tab-name">{strategy.name}</span>
                    <span className="strategy-tab-short">{strategy.shortName}</span>
                    <span className="strategy-tab-count font-mono">
                      {srcLoaded ? count : "--"}
                    </span>
                  </button>
                )
              })}
            </div>
          )
        })}
      </div>

      {/* 极简摘要条：固定单行，右侧按需展开/收起详细筛选规则 */}
      <div className="strategy-summary-bar">
        <div className="strategy-summary-left">
          <span className="strategy-source-pill">{active.sourceLabel}</span>
          <span className="strategy-summary-meta font-mono">
            {activeSourceCount} 只
            {active.source === "lxsz" && maxSampleDays > 0 ? ` · ${maxSampleDays}日库` : ""}
          </span>
          <span className="strategy-summary-tagline">{active.tagline}</span>
        </div>

        <div className="strategy-summary-right">
          {active.supportsAccelToggle && onToggleAccel ? (
            <button
              type="button"
              className={`strategy-subtoggle${includeBreakoutAccel ? " on" : ""}`}
              aria-pressed={includeBreakoutAccel}
              onClick={onToggleAccel}
              title="同时纳入筹码真空但已放量加速突破的标的（如达梦数据型）"
            >
              {includeBreakoutAccel ? "✓ 含已加速" : "+ 含已加速"}
            </button>
          ) : null}
          {active.supportsPullbackToggle ? (
            <button
              type="button"
              className={`strategy-subtoggle${uptrendWithPullback ? " on" : ""}`}
              aria-pressed={uptrendWithPullback}
              onClick={onTogglePullback}
              title="仅保留近 3–5 日趋势中包含回调/下跌日的震荡上涨股"
            >
              {uptrendWithPullback ? "✓ 仅含回调" : "+ 仅含回调"}
            </button>
          ) : null}
          <button
            type="button"
            className={`strategy-rules-toggle${rulesOpen ? " on" : ""}`}
            aria-expanded={rulesOpen}
            onClick={() => setRulesOpen((v) => !v)}
          >
            <span>规则 ({active.rules.length})</span>
            <span className="strategy-caret" aria-hidden="true">
              {rulesOpen ? "▴" : "▾"}
            </span>
          </button>
        </div>
      </div>

      {/* 按需展开的规则说明与条件胶囊（有界高度，绝不挤没下方列表） */}
      {rulesOpen ? (
        <div className="strategy-detail-panel" aria-label="当前策略规则明细">
          <div className="strategy-detail-head">
            <span className="strategy-tagline">{active.tagline}</span>
            <span className="strategy-ref">{active.referenceNote}</span>
          </div>
          <div className="strategy-rules">
            {active.rules.map((rule) => (
              <span key={rule} className="strategy-rule-chip">
                {rule}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {needsSourceSync || needsChipRefresh ? (
        <div className="strategy-refresh-notice" role="status">
          <span>
            {needsSourceSync
              ? `尚未拉取「${active.sourceLabel}」快照，刷新后开始扫描。`
              : !hasChipMetrics
                ? "当前全市场缓存缺筹码指标，刷新即可计算 CYQ 与均线乖离。"
                : `本地行情仅 ${maxSampleDays} 日（建议 ≥ 20 日），刷新补齐历史日线。`}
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
