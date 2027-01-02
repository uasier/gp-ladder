import { memo, useEffect, useMemo, useRef, useState } from "react"
import "./WorkspaceSidebar.css"
import { hasHorizontalScrollAncestor, triggerHaptic } from "../gestures"
import { useDialogFocus } from "../hooks/useDialogFocus"
import {
  matchesPreset,
  type FilterPreset,
} from "../filterPresets"
import {
  DAILY_PCT_MAX_DAYS,
  DAILY_PCT_QUICK_PRESETS,
  isDailyPctFilterActive,
  toNullableNumber,
} from "../stock"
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
  industryTotal?: number
  filteredCount?: number
  industries: Array<{ name: string; count: number }>
  totalIndustryCount?: number
  showAllIndustries?: boolean
  onToggleAllIndustries?: () => void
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
  industryTotal,
  filteredCount,
  industries,
  totalIndustryCount,
  showAllIndustries = false,
  onToggleAllIndustries,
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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [dragX, setDragX] = useState(0)
  const [isNarrowDrawer, setIsNarrowDrawer] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth <= 960 : false,
  )
  const sidebarRef = useRef<HTMLElement>(null)
  const maskRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const dragXRef = useRef(0)
  const onCloseMobileRef = useRef(onCloseMobile)
  onCloseMobileRef.current = onCloseMobile
  const swipeRef = useRef<{ x: number; y: number; at: number; locked: "pending" | "horizontal" | "ignore" } | null>(null)

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia("(max-width: 960px)")
    const sync = () => setIsNarrowDrawer(mq.matches)
    sync()
    mq.addEventListener("change", sync)
    return () => mq.removeEventListener("change", sync)
  }, [])

  useDialogFocus(open && isNarrowDrawer, sidebarRef, closeBtnRef)

  useEffect(() => {
    if (!open || !isNarrowDrawer) return
    const sidebarEl = sidebarRef.current
    const maskEl = maskRef.current
    if (!sidebarEl && !maskEl) return

    const resetDrag = () => {
      swipeRef.current = null
      dragXRef.current = 0
      setDragX(0)
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        resetDrag()
        return
      }
      if (sidebarEl && e.currentTarget === sidebarEl && hasHorizontalScrollAncestor(e.target, sidebarEl)) {
        return
      }
      const t = e.touches[0]
      if (!t) return
      dragXRef.current = 0
      swipeRef.current = { x: t.clientX, y: t.clientY, at: Date.now(), locked: "pending" }
    }

    const onTouchMove = (e: TouchEvent) => {
      const s = swipeRef.current
      if (!s || s.locked === "ignore") return
      if (e.touches.length !== 1) {
        resetDrag()
        return
      }
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - s.x
      const dy = t.clientY - s.y
      if (s.locked === "pending") {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (dx >= 0 || Math.abs(dx) <= Math.abs(dy) * 1.25) {
          s.locked = "ignore"
          return
        }
        s.locked = "horizontal"
      }
      if (e.cancelable) e.preventDefault()
      const next = Math.max(0, Math.min(-dx, 280))
      if (next !== dragXRef.current) {
        dragXRef.current = next
        setDragX(next)
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      const s = swipeRef.current
      if (!s) return
      const endTouch = e.changedTouches[0]
      const rawLeft = endTouch ? Math.max(0, s.x - endTouch.clientX) : dragXRef.current
      const finalDx = s.locked === "horizontal" ? Math.min(rawLeft, 280) : 0
      const elapsed = Math.max(1, Date.now() - s.at)
      resetDrag()
      if (finalDx >= 64 || (finalDx >= 32 && elapsed <= 260)) {
        triggerHaptic(8)
        onCloseMobileRef.current()
      }
    }

    const targets = [sidebarEl, maskEl].filter((el): el is HTMLElement => el != null)
    for (const el of targets) {
      el.addEventListener("touchstart", onTouchStart, { passive: true })
      el.addEventListener("touchmove", onTouchMove, { passive: false })
      el.addEventListener("touchend", onTouchEnd, { passive: true })
      el.addEventListener("touchcancel", resetDrag, { passive: true })
    }
    return () => {
      for (const el of targets) {
        el.removeEventListener("touchstart", onTouchStart)
        el.removeEventListener("touchmove", onTouchMove)
        el.removeEventListener("touchend", onTouchEnd)
        el.removeEventListener("touchcancel", resetDrag)
      }
    }
  }, [open, isNarrowDrawer])

  useEffect(() => {
    if (!open) {
      setCreatingPreset(false)
      setPresetName("")
      setConfirmDeleteId(null)
      swipeRef.current = null
      dragXRef.current = 0
      setDragX(0)
    }
  }, [open])
  const [dailyDraft, setDailyDraft] = useState({
    days: filters.dailyPctDays != null ? String(filters.dailyPctDays) : "",
    min: filters.dailyPctMin != null ? String(filters.dailyPctMin) : "",
    max: filters.dailyPctMax != null ? String(filters.dailyPctMax) : "",
  })

  useEffect(() => {
    setDailyDraft((prev) => {
      const sync = (raw: string, target: number | null) => {
        if (target === null) return raw === "-" || raw === "-." || raw === "." ? raw : ""
        const parsed = toNullableNumber(raw)
        if (parsed !== null && parsed === target) return raw
        return String(target)
      }
      return {
        days: sync(prev.days, filters.dailyPctDays),
        min: sync(prev.min, filters.dailyPctMin),
        max: sync(prev.max, filters.dailyPctMax),
      }
    })
  }, [filters.dailyPctDays, filters.dailyPctMin, filters.dailyPctMax])

  const hasDailyPctSeries = useMemo(
    () => snapshot.rows.some((row) => Boolean(row["近日涨幅"]?.trim())),
    [snapshot.rows],
  )
  const draftMinNum = toNullableNumber(dailyDraft.min)
  const draftMaxNum = toNullableNumber(dailyDraft.max)
  const dailyAnySet =
    filters.dailyPctDays !== null ||
    filters.dailyPctMin !== null ||
    filters.dailyPctMax !== null ||
    dailyDraft.days.trim() !== "" ||
    dailyDraft.min.trim() !== "" ||
    dailyDraft.max.trim() !== ""
  const dailyInvalidRange =
    (draftMinNum !== null && draftMaxNum !== null && draftMinNum > draftMaxNum) ||
    (filters.dailyPctMin !== null &&
      filters.dailyPctMax !== null &&
      filters.dailyPctMin > filters.dailyPctMax)
  const dailyNeedsRefresh =
    isDailyPctFilterActive(filters) &&
    (filters.dailyPctDays ?? 0) >= 2 &&
    snapshot.rows.length > 0 &&
    !hasDailyPctSeries

  const unit = board === "lxsz" ? "天" : "板"
  const marketStats = useMemo(() => {
    let rising = 0
    let nonRising = 0
    for (let i = 0; i < snapshot.rows.length; i += 1) {
      if ((Number(snapshot.rows[i]["连涨天数"]) || 0) > 0) rising += 1
      else nonRising += 1
    }
    return { rising, nonRising, isFullMarket: board === "lxsz" && nonRising > 0 }
  }, [snapshot.rows, board])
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

  const closeIfMobile = () => {
    if (typeof window !== "undefined" && window.innerWidth <= 960) {
      onCloseMobile()
    }
  }

  const trimmedPreset = presetName.trim()
  const duplicatePreset = Boolean(trimmedPreset && customPresets.some((p) => p.name === trimmedPreset))
  const effectiveIndustryTotal = industryTotal ?? dayTotal
  const maxIndustryCount = useMemo(
    () => Math.max(1, ...industries.map((item) => item.count)),
    [industries],
  )
  const hasMoreIndustries =
    totalIndustryCount != null && totalIndustryCount > 12 && Boolean(onToggleAllIndustries)

  function submitPreset(e: React.FormEvent) {
    e.preventDefault()
    const clean = presetName.trim()
    if (!clean) return
    onSavePreset(clean)
    setPresetName("")
    setCreatingPreset(false)
  }

  const maskOpacity = isNarrowDrawer && dragX > 0 ? Math.max(0.08, 1 - dragX / 280) : undefined

  return (
    <>
      <div
        ref={maskRef}
        className="ws-sidebar-mask"
        style={maskOpacity != null ? { opacity: maskOpacity, transition: "none" } : undefined}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside
        ref={sidebarRef}
        className="ws-sidebar"
        style={
          isNarrowDrawer && dragX > 0
            ? { transform: `translateX(${-dragX}px)`, transition: "none" }
            : undefined
        }
        role={isNarrowDrawer ? "dialog" : undefined}
        aria-modal={isNarrowDrawer ? "true" : undefined}
        aria-label="筛选与控制台"
        tabIndex={isNarrowDrawer ? -1 : undefined}
      >
        <div className="ws-mobile-head">
          <strong>筛选与控制台</strong>
          <button
            ref={closeBtnRef}
            type="button"
            className="btn ws-mobile-close"
            onClick={onCloseMobile}
            aria-label="关闭筛选栏"
          >
            完成 ✕
          </button>
        </div>

        {/* 1. 盘面概览 (2列核心指标 + 单行时间元数据，释放首屏筛选空间) */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>盘面概览</span>
            {hasActiveFilters ? (
              <button type="button" className="ws-sec-link is-danger" onClick={onResetFilters}>
                清空筛选
              </button>
            ) : null}
          </div>
          <div className="ws-kpi-mini">
            <div
              className="ws-kpi-cell"
              title={
                marketStats.isFullMarket
                  ? `全市场 ${snapshot.count} 只（连涨 ${marketStats.rising} 只 · 平/回调 ${marketStats.nonRising} 只）`
                  : undefined
              }
            >
              <span className="ws-kpi-k">
                {board === "jjzt"
                  ? "昨涨今红"
                  : board === "zt"
                    ? "涨停数"
                    : marketStats.isFullMarket
                      ? "全市场"
                      : "连涨数"}
              </span>
              <strong className="ws-kpi-v font-mono">
                {snapshot.count}
                {marketStats.isFullMarket ? <em>涨{marketStats.rising}</em> : null}
              </strong>
            </div>
            <div className="ws-kpi-cell">
              <span className="ws-kpi-k">最高高度</span>
              <strong className="ws-kpi-v font-mono is-gold">
                {snapshot.maxDays}
                <em>{unit}</em>
              </strong>
            </div>
          </div>
          <div className="ws-kpi-meta font-mono">
            <span title={snapshot.quoteAt ? `行情时刻 ${snapshot.quoteAt}` : undefined}>
              行情 {shortQuoteAt}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              同步 <RelativeTime value={snapshot.updatedAt} />
            </span>
          </div>
        </section>

        {/* 2. 自定义筛选模板（内置战法已统一升级归口至顶栏「策略」板块） */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>自定义模板</span>
            {!creatingPreset ? (
              <button
                type="button"
                className="ws-sec-link"
                onClick={() => setCreatingPreset(true)}
                title="保存当前筛选与精选规则为自定义模板"
              >
                + 保存
              </button>
            ) : null}
          </div>
          {creatingPreset ? (
            <>
              <form className="ws-preset-form" onSubmit={submitPreset}>
                <input
                  type="text"
                  maxLength={24}
                  placeholder="输入模板名…"
                  aria-label="模板名称"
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
                <button
                  type="submit"
                  className="btn primary"
                  disabled={!trimmedPreset}
                  style={{ padding: "3px 8px", fontSize: 11.5 }}
                >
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
              {duplicatePreset ? (
                <small className="ws-daily-hint is-warn">同名模板已存在，保存将覆盖原模板</small>
              ) : null}
            </>
          ) : null}
          {customPresets.length > 0 ? (
            <div className="ws-chip-grid">
              {customPresets.map((preset) => {
                const active = matchesPreset(preset, filters, rule)
                const pendingDel = confirmDeleteId === preset.id
                return (
                  <span key={preset.id} className={`ws-preset-item${active ? " on" : ""}`}>
                    <button
                      type="button"
                      className="ws-preset-btn"
                      title={preset.description || `套用「${preset.name}」`}
                      aria-pressed={active}
                      onClick={() => {
                        setConfirmDeleteId(null)
                        onApplyPreset(preset)
                      }}
                    >
                      {preset.name}
                    </button>
                    {pendingDel ? (
                      <>
                        <button
                          type="button"
                          className="ws-preset-del is-confirm"
                          aria-label={`确认删除模板 ${preset.name}`}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.stopPropagation()
                              setConfirmDeleteId(null)
                            }
                          }}
                          onClick={() => {
                            setConfirmDeleteId(null)
                            onDeletePreset(preset.id)
                          }}
                        >
                          确认删
                        </button>
                        <button
                          type="button"
                          className="ws-preset-del"
                          aria-label={`取消删除模板 ${preset.name}`}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          ✕
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="ws-preset-del"
                        aria-label={`删除模板 ${preset.name}`}
                        onClick={() => setConfirmDeleteId(preset.id)}
                      >
                        ✕
                      </button>
                    )}
                  </span>
                )
              })}
            </div>
          ) : !creatingPreset ? (
            <small className="ws-daily-hint">点击右上「+ 保存」沉淀个人常用筛选组合</small>
          ) : null}
        </section>

        {/* 3. 快捷条件 */}
        <section className="ws-section">
          <div className="ws-sec-head">
            <span>快捷筛选</span>
            <button
              type="button"
              className="ws-sec-link"
              onClick={() => {
                closeIfMobile()
                onOpenMoreFilters()
              }}
            >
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
              className={`ws-toggle-chip is-up${filters.todayPctMin === 0 && filters.todayPctMax === null ? " on" : ""}`}
              aria-pressed={filters.todayPctMin === 0 && filters.todayPctMax === null}
              onClick={() => {
                const isTodayRed = filters.todayPctMin === 0 && filters.todayPctMax === null
                onChangeFilters({ todayPctMin: isTodayRed ? null : 0, todayPctMax: null })
              }}
            >
              今日红盘
            </button>
            <button
              type="button"
              className={`ws-toggle-chip${filters.retailRange === "out" ? " on" : ""}`}
              aria-pressed={filters.retailRange === "out"}
              onClick={() =>
                onChangeFilters({
                  retailRange: filters.retailRange === "out" ? "all" : "out",
                  retailMin: null,
                  retailMax: null,
                })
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

        {/* 3.5 连续每日涨幅速筛 */}
        <section className="ws-section" aria-label="连续每日涨幅筛选">
          <div className="ws-sec-head">
            <span>连续每日涨幅</span>
            {dailyAnySet ? (
              <button
                type="button"
                className="ws-sec-link is-danger"
                onClick={() => {
                  setDailyDraft({ days: "", min: "", max: "" })
                  onChangeFilters({ dailyPctDays: null, dailyPctMin: null, dailyPctMax: null })
                }}
              >
                清除
              </button>
            ) : (
              <span className="ws-sec-meta">近N日逐日</span>
            )}
          </div>
          <div className="ws-daily-presets" role="group" aria-label="连续每日涨幅快捷预设">
            {DAILY_PCT_QUICK_PRESETS.map((preset) => {
              const on =
                filters.dailyPctDays === preset.days &&
                filters.dailyPctMin === preset.min &&
                filters.dailyPctMax === preset.max
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`ws-daily-chip${on ? " on" : ""}`}
                  aria-pressed={on}
                  title={preset.title}
                  onClick={() =>
                    onChangeFilters(
                      on
                        ? { dailyPctDays: null, dailyPctMin: null, dailyPctMax: null }
                        : { dailyPctDays: preset.days, dailyPctMin: preset.min, dailyPctMax: preset.max },
                    )
                  }
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
          <div className="ws-daily-inputs">
            <label className="ws-daily-field ws-daily-days">
              <span>连</span>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={DAILY_PCT_MAX_DAYS}
                step={1}
                placeholder="3"
                aria-label="连续天数"
                value={dailyDraft.days}
                onChange={(e) => {
                  const raw = e.target.value
                  setDailyDraft((cur) => ({ ...cur, days: raw }))
                  const parsed = toNullableNumber(raw)
                  if (parsed === null) {
                    onChangeFilters({ dailyPctDays: null })
                  } else {
                    const clamped = Math.max(1, Math.min(DAILY_PCT_MAX_DAYS, Math.trunc(parsed)))
                    onChangeFilters({ dailyPctDays: clamped })
                  }
                }}
                onBlur={() => {
                  setDailyDraft((cur) => ({
                    ...cur,
                    days: filters.dailyPctDays != null ? String(filters.dailyPctDays) : "",
                  }))
                }}
              />
              <span>天</span>
            </label>
            <div className="ws-daily-range" role="group" aria-label="每日涨幅范围">
              <input
                type="text"
                inputMode="decimal"
                placeholder="最小"
                aria-label="每日涨幅下限(%)"
                value={dailyDraft.min}
                onChange={(e) => {
                  const raw = e.target.value
                  setDailyDraft((cur) => ({ ...cur, min: raw }))
                  const parsed = toNullableNumber(raw)
                  const maxNum = toNullableNumber(dailyDraft.max)
                  if (parsed !== null) {
                    const normalized = Object.is(parsed, -0) ? 0 : parsed
                    // 输入过程中若下限暂时大于上限，先留在草稿提示而不清零榜单，避免闪烁空态
                    if (maxNum !== null && normalized > maxNum) return
                    onChangeFilters({
                      dailyPctDays: filters.dailyPctDays ?? 3,
                      dailyPctMin: normalized,
                      ...(maxNum !== null && filters.dailyPctMax !== maxNum
                        ? { dailyPctMax: Object.is(maxNum, -0) ? 0 : maxNum }
                        : {}),
                    })
                  } else if (raw.trim() === "") {
                    onChangeFilters({
                      dailyPctMin: null,
                      ...(maxNum !== null && filters.dailyPctMax !== maxNum
                        ? {
                            dailyPctDays: filters.dailyPctDays ?? 3,
                            dailyPctMax: Object.is(maxNum, -0) ? 0 : maxNum,
                          }
                        : {}),
                    })
                  }
                }}
                onBlur={() => {
                  if (dailyInvalidRange) return
                  setDailyDraft((cur) => ({
                    ...cur,
                    min: filters.dailyPctMin != null ? String(filters.dailyPctMin) : "",
                  }))
                }}
              />
              <span className="ws-daily-sep">～</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="最大"
                aria-label="每日涨幅上限(%)"
                value={dailyDraft.max}
                onChange={(e) => {
                  const raw = e.target.value
                  setDailyDraft((cur) => ({ ...cur, max: raw }))
                  const parsed = toNullableNumber(raw)
                  const minNum = toNullableNumber(dailyDraft.min)
                  if (parsed !== null) {
                    const normalized = Object.is(parsed, -0) ? 0 : parsed
                    if (minNum !== null && minNum > normalized) return
                    onChangeFilters({
                      dailyPctDays: filters.dailyPctDays ?? 3,
                      dailyPctMax: normalized,
                      ...(minNum !== null && filters.dailyPctMin !== minNum
                        ? { dailyPctMin: Object.is(minNum, -0) ? 0 : minNum }
                        : {}),
                    })
                  } else if (raw.trim() === "") {
                    onChangeFilters({
                      dailyPctMax: null,
                      ...(minNum !== null && filters.dailyPctMin !== minNum
                        ? {
                            dailyPctDays: filters.dailyPctDays ?? 3,
                            dailyPctMin: Object.is(minNum, -0) ? 0 : minNum,
                          }
                        : {}),
                    })
                  }
                }}
                onBlur={() => {
                  if (dailyInvalidRange) return
                  setDailyDraft((cur) => ({
                    ...cur,
                    max: filters.dailyPctMax != null ? String(filters.dailyPctMax) : "",
                  }))
                }}
              />
              <span className="ws-daily-unit">%</span>
            </div>
          </div>
          {dailyInvalidRange ? (
            <small className="ws-daily-hint is-warn" role="status">
              下限不能大于上限（暂未生效）
              {draftMinNum !== null && draftMaxNum !== null ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="ws-clear-link"
                    onClick={() => {
                      const lo = Object.is(draftMaxNum, -0) ? 0 : draftMaxNum
                      const hi = Object.is(draftMinNum, -0) ? 0 : draftMinNum
                      setDailyDraft((cur) => ({ ...cur, min: String(lo), max: String(hi) }))
                      onChangeFilters({
                        dailyPctDays: filters.dailyPctDays ?? 3,
                        dailyPctMin: lo,
                        dailyPctMax: hi,
                      })
                    }}
                  >
                    互换
                  </button>
                </>
              ) : null}
            </small>
          ) : filters.dailyPctDays != null && filters.dailyPctMin === null && filters.dailyPctMax === null ? (
            <small className="ws-daily-hint">填写涨幅下限或上限即生效</small>
          ) : dailyNeedsRefresh ? (
            <small className="ws-daily-hint is-warn" role="status">
              当前快照缺逐日涨幅，刷新行情后生效
            </small>
          ) : null}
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
                  className={`ws-rail-row${on ? " on" : ""}${day >= 4 ? " is-high" : ""}${day === 0 && board === "lxsz" ? " is-muted" : ""}`}
                  aria-pressed={on}
                  onClick={() => onChangeFilters({ exactDay: on ? null : day })}
                >
                  <span className="ws-rail-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
                  <span className="ws-rail-label font-mono">
                    {day === 0 && board === "lxsz" ? "今日平/跌" : `${day} ${unit}`}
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
            <span>行业板块{hasMoreIndustries && !showAllIndustries ? ` (Top ${industries.length})` : ""}</span>
            <button
              type="button"
              className="ws-sec-link"
              onClick={() => {
                closeIfMobile()
                onOpenSectorHeat()
              }}
            >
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
              <span className="ws-rail-count font-mono">{effectiveIndustryTotal}</span>
            </button>
            {industries.map((item) => {
              const on = filters.industry === item.name
              const pct = Math.max(4, Math.round((item.count / maxIndustryCount) * 100))
              return (
                <button
                  key={item.name}
                  type="button"
                  className={`ws-rail-row${on ? " on" : ""}`}
                  aria-pressed={on}
                  onClick={() => onChangeFilters({ industry: on ? "all" : item.name })}
                >
                  <span className="ws-rail-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
                  <span className="ws-rail-label">{item.name}</span>
                  <span className="ws-rail-count font-mono">{item.count}</span>
                </button>
              )
            })}
            {hasMoreIndustries ? (
              <button
                type="button"
                className="ws-sec-link ws-more-ind-btn"
                onClick={onToggleAllIndustries}
              >
                {showAllIndustries ? "收起至 Top 12" : `展开全部 ${totalIndustryCount} 个行业`}
              </button>
            ) : null}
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
                aria-pressed={autoRefreshSec === sec}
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
              <button
                type="button"
                onClick={() => {
                  closeIfMobile()
                  onExport("html")
                }}
                title="导出当前榜单交互式 HTML 单页"
              >
                HTML
              </button>
              <button
                type="button"
                onClick={() => {
                  closeIfMobile()
                  onExport("csv")
                }}
                title={`导出当前筛选的 ${filteredCount ?? snapshot.count} 只股票为 CSV`}
              >
                CSV
              </button>
              <button
                type="button"
                onClick={() => {
                  closeIfMobile()
                  onExport("json")
                }}
                title={`导出当前筛选的 ${filteredCount ?? snapshot.count} 只股票为 JSON`}
              >
                JSON
              </button>
            </div>
            <button
              type="button"
              className={`ws-log-btn${showLogBar ? " on" : ""}`}
              onClick={() => {
                closeIfMobile()
                onToggleLogBar()
              }}
            >
              {showLogBar ? "隐藏运行日志" : "显示运行日志"}
            </button>
          </div>
        </section>

        {filteredCount != null ? (
          <div className="ws-mobile-foot">
            <button type="button" className="btn primary ws-mobile-apply" onClick={onCloseMobile}>
              查看 {filteredCount} 只标的
            </button>
          </div>
        ) : null}
      </aside>
    </>
  )
})
