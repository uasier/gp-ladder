import { memo, useCallback, useEffect, useRef, useState } from "react"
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
  loading?: boolean
  historyDate?: string | null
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
  loading = false,
  historyDate = null,
  refreshing,
  onSelect,
  onTogglePullback,
  onToggleAccel,
  onRefresh,
}: Props) {
  // 默认折叠详细规则，确保移动端与小屏桌面始终优先露出筛选结果列表；用户按需展开查看完整规则明细。
  const [rulesOpen, setRulesOpen] = useState(false)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const railRef = useRef<HTMLDivElement | null>(null)
  const activeTabRef = useRef<HTMLButtonElement | null>(null)
  const tabRefs = useRef<Partial<Record<StrategyId, HTMLButtonElement | null>>>({})
  const active = getStrategy(activeId)
  const activeSourceCount = sourceTotals[active.source] ?? 0
  const needsSourceSync = !historyDate && !loading && activeSourceCount === 0
  const needsChipRefresh =
    !historyDate &&
    !loading &&
    !needsSourceSync &&
    active.requiresChipMetrics &&
    (!hasChipMetrics || maxSampleDays < 20)

  const refreshBtnLabel =
    active.source === "jjzt"
      ? "刷新昨涨今红"
      : active.source === "zt"
        ? "刷新涨停池"
        : "刷新全市场"

  const syncScrollState = useCallback(() => {
    const el = railRef.current
    if (!el) return
    setCanScrollLeft(el.scrollLeft > 4)
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }, [])

  useEffect(() => {
    syncScrollState()
    const el = railRef.current
    if (!el) return
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(syncScrollState)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener("resize", syncScrollState)
    return () => window.removeEventListener("resize", syncScrollState)
  }, [syncScrollState])

  useEffect(() => {
    const frame = window.requestAnimationFrame(syncScrollState)
    return () => window.cancelAnimationFrame(frame)
  }, [counts, sourceTotals, historyDate, syncScrollState])

  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "nearest",
      inline: "nearest",
    })
    const t = window.setTimeout(syncScrollState, 180)
    return () => window.clearTimeout(t)
  }, [activeId, syncScrollState])

  useEffect(() => {
    const el = railRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        // 滚动到两端边界时不再拦截垂直滚轮，避免困住页面主滚动
        const atStart = e.deltaY < 0 && el.scrollLeft <= 0
        const atEnd = e.deltaY > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
        if (atStart || atEnd) return
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  const nudgeRail = (delta: number) => {
    railRef.current?.scrollBy?.({ left: delta, behavior: "smooth" })
  }

  return (
    <section className="strategy-bar" aria-label="策略板块切换与规则">
      {/* 单行横滑策略条：移动端触控横滑，桌面端支持滚轮横滑与左右箭头提示，防止右侧策略被静默裁切 */}
      <div
        className={`strategy-rail-wrap${canScrollLeft ? " can-left" : ""}${canScrollRight ? " can-right" : ""}`}
      >
        {canScrollLeft ? (
          <button
            type="button"
            className="strategy-rail-arrow is-left"
            aria-label="向左查看更多策略"
            title="向左滚动策略条"
            onClick={() => nudgeRail(-260)}
          >
            ‹
          </button>
        ) : null}
        <div
          ref={railRef}
          className="strategy-rail"
          role="tablist"
          aria-label="量化筛选策略切换"
          onScroll={syncScrollState}
        >
          {STRATEGY_GROUPS.map((group, groupIdx) => {
            const items = STRATEGIES.filter((s) => s.group === group.id)
            if (items.length === 0) return null
            return (
              <div key={group.id} className="strategy-rail-group" role="none">
                {groupIdx > 0 ? <span className="strategy-rail-sep" aria-hidden="true" /> : null}
                <span className="strategy-group-label" aria-hidden="true">{group.label}</span>
                {items.map((strategy) => {
                  const globalIdx = STRATEGIES.findIndex((s) => s.id === strategy.id)
                  const on = strategy.id === activeId
                  const srcLoaded = (sourceTotals[strategy.source] ?? 0) > 0
                  const count = counts[strategy.id] ?? 0
                  const maskedByHistory = Boolean(historyDate && strategy.source !== active.source)
                  const isZero = !on && !maskedByHistory && srcLoaded && count === 0
                  return (
                    <button
                      key={strategy.id}
                      ref={(node) => {
                        tabRefs.current[strategy.id] = node
                        if (on) activeTabRef.current = node
                      }}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      tabIndex={on ? 0 : -1}
                      className={`strategy-tab${on ? " on" : ""}${isZero ? " is-zero" : ""}`}
                      onClick={() => onSelect(strategy.id)}
                      onKeyDown={(e) => {
                        let nextIdx = -1
                        if (e.key === "ArrowRight") nextIdx = (globalIdx + 1) % STRATEGIES.length
                        else if (e.key === "ArrowLeft") nextIdx = (globalIdx - 1 + STRATEGIES.length) % STRATEGIES.length
                        else if (e.key === "Home") nextIdx = 0
                        else if (e.key === "End") nextIdx = STRATEGIES.length - 1
                        if (nextIdx >= 0) {
                          e.preventDefault()
                          const nextId = STRATEGIES[nextIdx].id
                          onSelect(nextId)
                          tabRefs.current[nextId]?.focus()
                        }
                      }}
                      title={`${strategy.name}：${strategy.tagline}（数据源：${strategy.sourceLabel}）`}
                    >
                      <span className="strategy-tab-idx font-mono">S{globalIdx + 1}</span>
                      <span className="strategy-tab-name">{strategy.name}</span>
                      <span className="strategy-tab-short">{strategy.shortName}</span>
                      <span className="strategy-tab-count font-mono">
                        {maskedByHistory || !srcLoaded ? "--" : count}
                      </span>
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
        {canScrollRight ? (
          <button
            type="button"
            className="strategy-rail-arrow is-right"
            aria-label="向右查看更多策略"
            title="向右滚动策略条"
            onClick={() => nudgeRail(260)}
          >
            ›
          </button>
        ) : null}
      </div>

      {/* 极简摘要条：固定单行，右侧按需展开/收起详细筛选规则 */}
      <div className="strategy-summary-bar">
        <div className="strategy-summary-left">
          <span className="strategy-source-pill">{active.sourceLabel}</span>
          <span className="strategy-summary-meta font-mono">
            {loading ? "加载中…" : `${activeSourceCount} 只`}
            {!loading && active.source === "lxsz" && maxSampleDays > 0 ? ` · ${maxSampleDays}日库` : ""}
          </span>
          {!rulesOpen ? (
            <span className="strategy-summary-tagline" title={active.tagline}>
              {active.tagline}
            </span>
          ) : null}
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
