import { memo, useMemo, useState } from "react"
import "./WorkspaceSidebar.css"
import {
  BUILTIN_FILTER_PRESETS,
  matchesPreset,
  type FilterPreset,
} from "../filterPresets"
import {
  AUTO_REFRESH_OPTIONS,
  type AutoRefreshInterval,
} from "../tradingClock"
import type { BoardKind, FilterState, HighlightRule, Snapshot } from "../types"
import { AutoRefreshText } from "./AutoRefreshText"
import { RelativeTime } from "./RelativeTime"

type Props = {
  open: boolean
  board: BoardKind
  snapshot: Snapshot
  filters: FilterState
  rule: HighlightRule
  customPresets: FilterPreset[]
  days: number[]
  dayCounts: Record<number, number>
  dayTotal: number
  industries: Array<{ name: string; count: number }>
  activeMoreCount: number
  hasActiveFilters: boolean
  autoRefreshSec: AutoRefreshInterval
  autoRefreshAnytime: boolean
  autoRefreshStatus: string
  autoRefreshDueAt?: number | null
  showLogBar: boolean
  onChangeFilters: (patch: Partial<FilterState>) => void
  onResetFilters: () => void
  onApplyPreset: (preset: FilterPreset) => void
  onSavePreset: (name: string) => void
  onDeletePreset: (id: string) => void
  onOpenMoreFilters: () => void
  onOpenSectorHeat: () => void
  onChangeAutoRefreshSec: (sec: AutoRefreshInterval) => void
  onToggleAutoRefreshAnytime: () => void
  onExport: (format: "html" | "csv" | "json") => void
  onToggleLogBar: () => void
  onCloseMobile: () => void
}

const PRICE_CHIPS = [
  { value: "0-10", label: "<10" },
  { value: "10-20", label: "10-20" },
  { value: "20-50", label: "20-50" },
  { value: "50-100", label: "50-100" },
  { value: "100+", label: "100+" },
]

function shortRefreshLabel(sec: AutoRefreshInterval): string {
  if (sec === 60) return "1m"
  if (sec === 180) return "3m"
  if (sec === 300) return "5m"
  return "关"
}

export const WorkspaceSidebar = memo(function WorkspaceSidebar({
  open,
  board,
  snapshot,
  filters,
  rule,
  customPresets,
  days,
  dayCounts,
  dayTotal,
  industries,
  activeMoreCount,
  hasActiveFilters,
  autoRefreshSec,
  autoRefreshAnytime,
  autoRefreshStatus,
  autoRefreshDueAt = null,
  showLogBar,
  onChangeFilters,
  onResetFilters,
  onApplyPreset,
  onSavePreset,
  onDeletePreset,
  onOpenMoreFilters,
  onOpenSectorHeat,
  onChangeAutoRefreshSec,
  onToggleAutoRefreshAnytime,
  onExport,
  onToggleLogBar,
  onCloseMobile,
}: Props) {
  const [creatingPreset, setCreatingPreset] = useState(false)
  const [presetName, setPresetName] = useState("")

  const unit = board === "lxsz" ? "天" : "板"
  const allPresets = useMemo(
    () => [...BUILTIN_FILTER_PRESETS, ...customPresets],
    [customPresets],
  )
  const maxDayCount = useMemo(
    () => days.reduce((best, d) => Math.max(best, dayCounts[d] || 0), 1),
    [days, dayCounts],
  )

  if (!open) return null

  const shortQuoteAt = snapshot.quoteAt
    ? snapshot.quoteAt.length > 10
      ? snapshot.quoteAt.slice(5, 16)
      : snapshot.quoteAt
    : "--"

  function submitPreset(e: React.FormEvent) {
    e.preventDefault()
    const clean = presetName.trim()
    if (!clean) return
    onSavePreset(clean)
    setPresetName("")
    setCreatingPreset(false)
  }

  return (
    <>
      <div className="ws-sidebar-mask" onClick={onCloseMobile} aria-hidden="true" />
      <aside className="ws-sidebar" aria-label="筛选与控制台">
        {/* 1. 盘面概览 (2×2 紧致微指标) */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>盘面概览</span>
            {hasActiveFilters ? (
              <button type="button" className="ws-sec-link is-danger" onClick={onResetFilters}>
                重置全部
              </button>
            ) : null}
          </div>
          <div className="ws-kpi-mini">
            <div className="ws-kpi-cell">
              <span className="ws-kpi-k">{board === "jjzt" ? "昨涨今红" : board === "zt" ? "涨停数" : "连涨数"}</span>
              <strong className="ws-kpi-v font-mono">{snapshot.count}</strong>
            </div>
            <div className="ws-kpi-cell">
              <span className="ws-kpi-k">最高高度</span>
              <strong className="ws-kpi-v font-mono is-gold">
                {snapshot.maxDays}
                <em>{unit}</em>
              </strong>
            </div>
            <div className="ws-kpi-cell">
              <span className="ws-kpi-k">行情时刻</span>
              <span className="ws-kpi-s font-mono" title={snapshot.quoteAt || ""}>{shortQuoteAt}</span>
            </div>
            <div className="ws-kpi-cell">
              <span className="ws-kpi-k">最近同步</span>
              <span className="ws-kpi-s font-mono">
                <RelativeTime value={snapshot.updatedAt} />
              </span>
            </div>
          </div>
        </section>

        {/* 2. 策略方案 */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>策略方案</span>
            {!creatingPreset ? (
              <button
                type="button"
                className="ws-sec-link"
                onClick={() => setCreatingPreset(true)}
                title="保存当前筛选与精选规则为模板"
              >
                + 保存
              </button>
            ) : null}
          </div>
          {creatingPreset ? (
            <form className="ws-preset-form" onSubmit={submitPreset}>
              <input
                type="text"
                maxLength={24}
                placeholder="输入策略名…"
                aria-label="策略名称"
                autoFocus
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation()
                    setCreatingPreset(false)
                    setPresetName("")
                  }
                }}
              />
              <button type="submit" className="btn primary" style={{ padding: "3px 8px", fontSize: 11.5 }}>
                存
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: "3px 6px", fontSize: 11.5 }}
                onClick={() => {
                  setCreatingPreset(false)
                  setPresetName("")
                }}
              >
                ✕
              </button>
            </form>
          ) : null}
          <div className="ws-chip-grid">
            {allPresets.map((preset) => {
              const active = matchesPreset(preset, filters, rule)
              return (
                <span key={preset.id} className={`ws-preset-item${active ? " on" : ""}`}>
                  <button
                    type="button"
                    className="ws-preset-btn"
                    title={preset.description || `套用「${preset.name}」`}
                    aria-pressed={active}
                    onClick={() => onApplyPreset(preset)}
                  >
                    {preset.name}
                  </button>
                  {!preset.builtin ? (
                    <button
                      type="button"
                      className="ws-preset-del"
                      aria-label={`删除策略 ${preset.name}`}
                      onClick={() => onDeletePreset(preset.id)}
                    >
                      ✕
                    </button>
                  ) : null}
                </span>
              )
            })}
          </div>
        </section>

        {/* 3. 快捷条件 */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>快捷筛选</span>
            <button type="button" className="ws-sec-link" onClick={onOpenMoreFilters}>
              高级量化{activeMoreCount > 0 ? ` (${activeMoreCount})` : ""}
            </button>
          </div>
          <div className="ws-toggle-list">
            <button
              type="button"
              className={`ws-toggle-chip${filters.excludeSt ? " on" : ""}`}
              aria-pressed={filters.excludeSt}
              onClick={() => onChangeFilters({ excludeSt: !filters.excludeSt })}
            >
              非 ST
            </button>
            <button
              type="button"
              className={`ws-toggle-chip is-gold${filters.onlyHighlight ? " on" : ""}`}
              aria-pressed={filters.onlyHighlight}
              onClick={() => onChangeFilters({ onlyHighlight: !filters.onlyHighlight })}
            >
              仅精选
            </button>
            <button
              type="button"
              className={`ws-toggle-chip is-up${filters.todayPctMin === 0 ? " on" : ""}`}
              aria-pressed={filters.todayPctMin === 0}
              onClick={() =>
                onChangeFilters({ todayPctMin: filters.todayPctMin === 0 ? null : 0 })
              }
            >
              今日红盘
            </button>
            <button
              type="button"
              className={`ws-toggle-chip${filters.retailRange === "out" ? " on" : ""}`}
              aria-pressed={filters.retailRange === "out"}
              onClick={() =>
                onChangeFilters({ retailRange: filters.retailRange === "out" ? "all" : "out" })
              }
            >
              散户净流出
            </button>
            <button
              type="button"
              className={`ws-toggle-chip${filters.nearDayHigh ? " on" : ""}`}
              aria-pressed={filters.nearDayHigh}
              onClick={() => onChangeFilters({ nearDayHigh: !filters.nearDayHigh })}
            >
              现价近最高
            </button>
          </div>

          <div className="ws-price-row" role="group" aria-label="股价区间（元）">
            {PRICE_CHIPS.map((chip) => {
              const on = filters.priceRange === chip.value
              return (
                <button
                  key={chip.value}
                  type="button"
                  className={on ? "on" : ""}
                  aria-pressed={on}
                  onClick={() =>
                    onChangeFilters({
                      priceRange: on ? "all" : chip.value,
                      priceMin: null,
                      priceMax: null,
                    })
                  }
                >
                  {chip.label}
                </button>
              )
            })}
          </div>
        </section>

        {/* 4. 梯队分布 (直方图式导航) */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>{board === "lxsz" ? "连涨梯队" : "连板梯队"}</span>
            <span className="ws-sec-meta font-mono">{dayTotal}</span>
          </div>
          <div className="ws-rail-list" role="navigation" aria-label="梯队层级筛选">
            <button
              type="button"
              className={`ws-rail-row${filters.exactDay === null ? " on" : ""}`}
              aria-pressed={filters.exactDay === null}
              onClick={() => onChangeFilters({ exactDay: null })}
            >
              <span className="ws-rail-label">全部阶梯</span>
              <span className="ws-rail-count font-mono">{dayTotal}</span>
            </button>
            {days.map((day) => {
              const count = dayCounts[day] || 0
              const pct = Math.max(4, Math.round((count / maxDayCount) * 100))
              const on = filters.exactDay === day
              return (
                <button
                  key={day}
                  type="button"
                  className={`ws-rail-row${on ? " on" : ""}${day >= 4 ? " is-high" : ""}`}
                  aria-pressed={on}
                  onClick={() => onChangeFilters({ exactDay: on ? null : day })}
                >
                  <span className="ws-rail-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
                  <span className="ws-rail-label font-mono">
                    {day} {unit}
                  </span>
                  <span className="ws-rail-count font-mono">{count}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* 5. 行业分布 */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>行业板块</span>
            <button type="button" className="ws-sec-link" onClick={onOpenSectorHeat}>
              热度透视 →
            </button>
          </div>
          <div className="ws-rail-list">
            <button
              type="button"
              className={`ws-rail-row${filters.industry === "all" ? " on" : ""}`}
              aria-pressed={filters.industry === "all"}
              onClick={() => onChangeFilters({ industry: "all" })}
            >
              <span className="ws-rail-label">全部行业</span>
              <span className="ws-rail-count font-mono">{dayTotal}</span>
            </button>
            {industries.map((item) => {
              const on = filters.industry === item.name
              return (
                <button
                  key={item.name}
                  type="button"
                  className={`ws-rail-row${on ? " on" : ""}`}
                  aria-pressed={on}
                  onClick={() => onChangeFilters({ industry: on ? "all" : item.name })}
                >
                  <span className="ws-rail-label">{item.name}</span>
                  <span className="ws-rail-count font-mono">{item.count}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* 6. 定时刷新 & 导出 & 日志 */}
        <section className="ws-section ws-section-foot">
          <div className="ws-sec-head">
            <span>定时刷新</span>
            <span className="ws-sec-meta font-mono">
              <AutoRefreshText dueAt={autoRefreshDueAt} fallback={autoRefreshStatus} prefix="下次刷新 " />
            </span>
          </div>
          <div className="ws-seg-4" role="group" aria-label="自动刷新间隔">
            {AUTO_REFRESH_OPTIONS.map((sec) => (
              <button
                key={sec}
                type="button"
                className={autoRefreshSec === sec ? "on" : ""}
                onClick={() => onChangeAutoRefreshSec(sec)}
              >
                {shortRefreshLabel(sec)}
              </button>
            ))}
          </div>
          {autoRefreshSec > 0 ? (
            <label className="ws-check-row">
              <input
                type="checkbox"
                checked={autoRefreshAnytime}
                onChange={onToggleAutoRefreshAnytime}
              />
              <span>非交易时段也保持刷新</span>
            </label>
          ) : null}

          <div className="ws-foot-actions">
            <div className="ws-export-row">
              <button type="button" onClick={() => onExport("html")} title="导出交互式 HTML 单页">
                HTML
              </button>
              <button type="button" onClick={() => onExport("csv")} title="导出 CSV 表格">
                CSV
              </button>
              <button type="button" onClick={() => onExport("json")} title="导出 JSON 数据">
                JSON
              </button>
            </div>
            <button
              type="button"
              className={`ws-log-btn${showLogBar ? " on" : ""}`}
              onClick={onToggleLogBar}
            >
              {showLogBar ? "隐藏运行日志" : "显示运行日志"}
            </button>
          </div>
        </section>
      </aside>
    </>
  )
})
