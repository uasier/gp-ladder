import { useEffect, useRef, useState } from "react"
import "./MoreFilters.css"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import { DEFAULT_HIGHLIGHT, type FilterState, type HighlightRule } from "../types"
import {
  DAILY_PCT_MAX_DAYS,
  DAILY_PCT_QUICK_PRESETS,
  countMoreFilters,
  toNullableNumber,
} from "../stock"

type Props = {
  open: boolean
  onClose: () => void
  filters: FilterState
  rule: HighlightRule
  matchCount?: number
  totalCount?: number
  onChange: (patch: Partial<FilterState>) => void
  onRuleChange: (patch: Partial<HighlightRule>) => void
}

function fmtNum(v: number | null): string {
  return v == null ? "" : String(v)
}

function syncDraft(prev: string, target: number | null): string {
  if (target == null) {
    const parsed = toNullableNumber(prev)
    // 保留用户正在输入的 "-" / "." 过渡字符，只有外部主动清空已生效数值时才清草稿
    if (parsed !== null) return ""
    return prev
  }
  const parsed = toNullableNumber(prev)
  if (parsed !== null && parsed === target) return prev
  return String(target)
}

function RangePair({
  minVal,
  maxVal,
  resetVersion = 0,
  minPlaceholder = "最小",
  maxPlaceholder = "最大",
  minLabel,
  maxLabel,
  invalidText = "最小值不能大于最大值（暂未生效）",
  onCommit,
  onClearExternal,
}: {
  minVal: number | null
  maxVal: number | null
  resetVersion?: number
  minPlaceholder?: string
  maxPlaceholder?: string
  minLabel: string
  maxLabel: string
  invalidText?: string
  onCommit: (min: number | null, max: number | null) => void
  onClearExternal?: () => void
}) {
  const [minText, setMinText] = useState(() => fmtNum(minVal))
  const [maxText, setMaxText] = useState(() => fmtNum(maxVal))

  useEffect(() => {
    setMinText((prev) => syncDraft(prev, minVal))
  }, [minVal])

  useEffect(() => {
    setMaxText((prev) => syncDraft(prev, maxVal))
  }, [maxVal])

  useEffect(() => {
    if (resetVersion === 0) return
    setMinText(fmtNum(minVal))
    setMaxText(fmtNum(maxVal))
    // 仅在显式重置/切换互斥下拉时强制清除可能残留的倒挂或无效草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetVersion])

  const parsedMin = toNullableNumber(minText)
  const parsedMax = toNullableNumber(maxText)
  const invalidMin = minText.trim() !== "" && parsedMin === null
  const invalidMax = maxText.trim() !== "" && parsedMax === null
  const inverted = parsedMin != null && parsedMax != null && parsedMin > parsedMax

  function handleMinChange(raw: string) {
    setMinText(raw)
    const nextMin = toNullableNumber(raw)
    if (raw.trim() !== "" && nextMin === null) return
    if (nextMin !== null && parsedMax !== null && nextMin > parsedMax) return
    if (nextMin !== null) onClearExternal?.()
    onCommit(nextMin, parsedMax)
  }

  function handleMaxChange(raw: string) {
    setMaxText(raw)
    const nextMax = toNullableNumber(raw)
    if (raw.trim() !== "" && nextMax === null) return
    if (parsedMin !== null && nextMax !== null && parsedMin > nextMax) return
    if (nextMax !== null) onClearExternal?.()
    onCommit(parsedMin, nextMax)
  }

  function handleSwap() {
    if (parsedMin == null || parsedMax == null) return
    setMinText(String(parsedMax))
    setMaxText(String(parsedMin))
    onClearExternal?.()
    onCommit(parsedMax, parsedMin)
  }

  return (
    <>
      <div className="filter-range">
        <input
          type="text"
          inputMode="decimal"
          placeholder={minPlaceholder}
          aria-label={minLabel}
          aria-invalid={inverted || invalidMin || undefined}
          value={minText}
          onChange={(e) => handleMinChange(e.target.value)}
          onBlur={() => {
            if (invalidMin) setMinText(fmtNum(minVal))
          }}
        />
        <span>～</span>
        <input
          type="text"
          inputMode="decimal"
          placeholder={maxPlaceholder}
          aria-label={maxLabel}
          aria-invalid={inverted || invalidMax || undefined}
          value={maxText}
          onChange={(e) => handleMaxChange(e.target.value)}
          onBlur={() => {
            if (invalidMax) setMaxText(fmtNum(maxVal))
          }}
        />
      </div>
      {inverted ? (
        <div className="range-error-row" role="status">
          <small className="up">{invalidText}</small>
          <button type="button" className="range-swap-btn" onClick={handleSwap}>
            互换
          </button>
        </div>
      ) : null}
    </>
  )
}

export function MoreFilters({
  open,
  onClose,
  filters,
  rule,
  matchCount,
  totalCount,
  onChange,
  onRuleChange,
}: Props) {
  const activeCount = countMoreFilters(filters)
  const isMobile = useIsMobile()
  const panelRef = useRef<HTMLDivElement>(null)
  const backdropDownRef = useRef(false)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: true,
    onDismiss: onClose,
  })
  const [resetVersion, setResetVersion] = useState(0)
  const [priceResetVersion, setPriceResetVersion] = useState(0)
  const [retailResetVersion, setRetailResetVersion] = useState(0)
  const [dailyDaysText, setDailyDaysText] = useState(() => fmtNum(filters.dailyPctDays))
  const [ruleDraft, setRuleDraft] = useState({
    retailMax: String(rule.retailMax),
    todayTurnoverMax: String(rule.todayTurnoverMax),
    avgPctMin: String(rule.avgPctMin),
  })

  useDialogFocus(open, panelRef, closeBtnRef)

  useEffect(() => {
    if (!open) return
    setResetVersion((v) => v + 1)
    setDailyDaysText(fmtNum(filters.dailyPctDays))
    // 每次重新打开时清掉可能残留的未提交草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    setDailyDaysText((prev) => syncDraft(prev, filters.dailyPctDays))
  }, [filters.dailyPctDays])

  useEffect(() => {
    if (!open) return
    setRuleDraft((prev) => {
      // 仅当外部数值真的与当前草稿数值不等时同步，避免输入 "-0.5" 或 "2.0" 时被覆写掉负号或小数点。
      const sync = (raw: string, target: number) => {
        const parsed = toNullableNumber(raw)
        if (parsed !== null && parsed === target) return raw
        return String(target)
      }
      return {
        retailMax: sync(prev.retailMax, rule.retailMax),
        todayTurnoverMax: sync(prev.todayTurnoverMax, rule.todayTurnoverMax),
        avgPctMin: sync(prev.avgPctMin, rule.avgPctMin),
      }
    })
  }, [open, rule.retailMax, rule.todayTurnoverMax, rule.avgPctMin])

  function updateRuleField(field: keyof HighlightRule, raw: string) {
    setRuleDraft((prev) => ({ ...prev, [field]: raw }))
    const parsed = toNullableNumber(raw)
    if (parsed !== null) {
      const normalized = Object.is(parsed, -0) ? 0 : parsed
      onRuleChange({ [field]: normalized })
    }
  }

  function commitRuleField(field: keyof HighlightRule) {
    const parsed = toNullableNumber(ruleDraft[field])
    if (parsed === null) {
      setRuleDraft((prev) => ({ ...prev, [field]: String(rule[field]) }))
    }
  }

  function resetMoreFilters() {
    setDailyDaysText("")
    setResetVersion((v) => v + 1)
    onChange({
      pctRange: "all",
      turnoverRange: "all",
      volumeRatioMin: null,
      volumeRatioMax: null,
      pctTotalMin: null,
      pctTotalMax: null,
      todayPctMin: null,
      todayPctMax: null,
      dailyPctDays: null,
      dailyPctMin: null,
      dailyPctMax: null,
      priceRange: "all",
      priceMin: null,
      priceMax: null,
      turnTotalMin: null,
      turnTotalMax: null,
      retailRange: "all",
      retailMin: null,
      retailMax: null,
    })
  }

  if (!open) return null

  const doneLabel =
    matchCount != null && totalCount != null
      ? `查看 ${matchCount} / ${totalCount} 只结果`
      : "完成"
  const isDefaultRule =
    rule.retailMax === DEFAULT_HIGHLIGHT.retailMax &&
    rule.todayTurnoverMax === DEFAULT_HIGHLIGHT.todayTurnoverMax &&
    rule.avgPctMin === DEFAULT_HIGHLIGHT.avgPctMin
  const dailyDraftDaysNum = toNullableNumber(dailyDaysText)
  const dailyDaysPendingRange =
    dailyDraftDaysNum != null &&
    dailyDraftDaysNum >= 1 &&
    filters.dailyPctMin == null &&
    filters.dailyPctMax == null
  const dailyActive =
    filters.dailyPctDays != null &&
    filters.dailyPctDays >= 1 &&
    (filters.dailyPctMin != null || filters.dailyPctMax != null)

  return (
    <div
      className="modal-backdrop"
      style={sheetSwipe.maskStyle}
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) onClose()
        backdropDownRef.current = false
      }}
      role="presentation"
    >
      <div
        ref={panelRef}
        className="modal more-filters-modal"
        style={sheetSwipe.sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="more-filters-title"
        tabIndex={-1}
      >
        <div className="sheet-grab-bar is-flush" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header className="modal-header" {...sheetSwipe.handleTouchProps}>
          <div className="modal-title-wrap">
            <h2 id="more-filters-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span>高级筛选</span>
              {activeCount > 0 ? (
                <span className="badge" style={{ fontSize: 11, padding: "1px 8px" }}>
                  {activeCount} 项已生效
                </span>
              ) : null}
            </h2>
          </div>
          <button ref={closeBtnRef} type="button" className="modal-close" onClick={onClose} aria-label="关闭高级筛选 (Esc)">
            ✕
          </button>
        </header>

        <div className="modal-body more-filters-body">
          <div className="more-filters-section-title">涨幅与股价</div>
          <section className="filters modal-filters-grid">
            <div className={`filter-item${filters.pctRange !== "all" ? " is-active" : ""}`}>
              <div className="filter-label-row">
                <label htmlFor="more-pct-range">平均涨幅</label>
                {filters.pctRange !== "all" ? (
                  <button type="button" className="filter-clear-btn" aria-label="清除平均涨幅" onClick={() => onChange({ pctRange: "all" })}>✕</button>
                ) : null}
              </div>
              <select id="more-pct-range" aria-label="平均涨幅" value={filters.pctRange} onChange={(e) => onChange({ pctRange: e.target.value })}>
                <option value="all">全部平均涨幅</option>
                <option value="0-5">0% - 5%</option>
                <option value="5-10">5% - 10%</option>
                <option value="10-15">10% - 15%</option>
                <option value="15+">15%+</option>
              </select>
            </div>
            <div className={`filter-item${filters.pctTotalMin != null || filters.pctTotalMax != null ? " is-active" : ""}`}>
              <div className="filter-label-row">
                <label>累计涨跌幅（%）</label>
                {filters.pctTotalMin != null || filters.pctTotalMax != null ? (
                  <button type="button" className="filter-clear-btn" aria-label="清除累计涨跌幅" onClick={() => onChange({ pctTotalMin: null, pctTotalMax: null })}>✕</button>
                ) : null}
              </div>
              <RangePair
                minVal={filters.pctTotalMin}
                maxVal={filters.pctTotalMax}
                resetVersion={resetVersion}
                minLabel="累计涨跌幅最小"
                maxLabel="累计涨跌幅最大"
                onCommit={(min, max) => onChange({ pctTotalMin: min, pctTotalMax: max })}
              />
            </div>
            <div className={`filter-item${filters.todayPctMin != null || filters.todayPctMax != null ? " is-active" : ""}`}>
              <div className="filter-label-row">
                <label>今日涨跌幅（%）</label>
                {filters.todayPctMin != null || filters.todayPctMax != null ? (
                  <button type="button" className="filter-clear-btn" aria-label="清除今日涨跌幅" onClick={() => onChange({ todayPctMin: null, todayPctMax: null })}>✕</button>
                ) : null}
              </div>
              <RangePair
                minVal={filters.todayPctMin}
                maxVal={filters.todayPctMax}
                resetVersion={resetVersion}
                minLabel="今日涨跌幅最小"
                maxLabel="今日涨跌幅最大"
                onCommit={(min, max) => onChange({ todayPctMin: min, todayPctMax: max })}
              />
            </div>
            <div className={`filter-item filter-item-wide${dailyActive ? " is-active" : ""}`}>
              <label>连续每日涨幅（近 N 天每天均落在区间内）</label>
              <div className="daily-pct-modal-row">
                <div className="filter-range daily-pct-days-box">
                  <span>连续</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="天数"
                    aria-label="连续每日涨幅天数"
                    value={dailyDaysText}
                    onChange={(e) => {
                      const raw = e.target.value
                      setDailyDaysText(raw)
                      const v = toNullableNumber(raw)
                      if (raw.trim() !== "" && v === null) return
                      if (v == null) {
                        onChange({ dailyPctDays: null })
                        return
                      }
                      const intVal = Math.trunc(v)
                      // 避免输入 0 或重输两位数中途被立刻强制夹回 1；失焦时再归一化
                      if (intVal < 1) return
                      const clamped = Math.min(DAILY_PCT_MAX_DAYS, intVal)
                      if (filters.dailyPctMin != null || filters.dailyPctMax != null) {
                        onChange({ dailyPctDays: clamped })
                      }
                    }}
                    onBlur={() => {
                      const v = toNullableNumber(dailyDaysText)
                      if (v != null) {
                        const clamped = Math.max(1, Math.min(DAILY_PCT_MAX_DAYS, Math.trunc(v)))
                        setDailyDaysText(String(clamped))
                        if (filters.dailyPctMin != null || filters.dailyPctMax != null) {
                          onChange({ dailyPctDays: clamped })
                        }
                      } else if (dailyDaysText.trim() !== "") {
                        setDailyDaysText(fmtNum(filters.dailyPctDays))
                      }
                    }}
                  />
                  <span>天</span>
                </div>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <RangePair
                    minVal={filters.dailyPctMin}
                    maxVal={filters.dailyPctMax}
                    resetVersion={resetVersion}
                    minPlaceholder="每日最小%"
                    maxPlaceholder="每日最大%"
                    minLabel="连续每日涨幅最小"
                    maxLabel="连续每日涨幅最大"
                    invalidText="每日最小涨幅不能大于最大涨幅（暂未生效）"
                    onCommit={(min, max) => {
                      if (min == null && max == null) {
                        setDailyDaysText("")
                        onChange({ dailyPctDays: null, dailyPctMin: null, dailyPctMax: null })
                        return
                      }
                      const draftDays = toNullableNumber(dailyDaysText)
                      const resolvedDays =
                        draftDays != null
                          ? Math.max(1, Math.min(DAILY_PCT_MAX_DAYS, Math.trunc(draftDays)))
                          : (filters.dailyPctDays ?? 3)
                      onChange({
                        dailyPctDays: resolvedDays,
                        dailyPctMin: min,
                        dailyPctMax: max,
                      })
                    }}
                  />
                </div>
              </div>
              <div className="daily-pct-modal-chips">
                {DAILY_PCT_QUICK_PRESETS.map((preset) => {
                  const on =
                    filters.dailyPctDays === preset.days &&
                    filters.dailyPctMin === preset.min &&
                    filters.dailyPctMax === preset.max
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`daily-pct-preset-btn${on ? " on" : ""}`}
                      onClick={() =>
                        onChange(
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
              {dailyDaysPendingRange ? (
                <small className="up" role="status">
                  请继续填写每日最小或最大涨幅，条件即可生效
                </small>
              ) : (
                <small className="muted">含边界 · 最多近 {DAILY_PCT_MAX_DAYS} 个连续交易日 · 停牌缺日不计入连续</small>
              )}
            </div>
            <div className={`filter-item${filters.priceRange !== "all" ? " is-active" : ""}`}>
              <label htmlFor="more-price-range">股价区间</label>
              <select
                id="more-price-range"
                aria-label="股价区间"
                value={filters.priceRange}
                onChange={(e) => {
                  const val = e.target.value
                  if (val !== "all") setPriceResetVersion((v) => v + 1)
                  onChange(
                    val === "all"
                      ? { priceRange: val }
                      : { priceRange: val, priceMin: null, priceMax: null },
                  )
                }}
              >
                <option value="all">全部股价</option>
                <option value="0-10">10 元以下</option>
                <option value="10-20">10 – 20 元</option>
                <option value="20-50">20 – 50 元</option>
                <option value="50-100">50 – 100 元</option>
                <option value="100+">100 元以上</option>
              </select>
            </div>
            <div className={`filter-item${filters.priceMin != null || filters.priceMax != null ? " is-active" : ""}`}>
              <div className="filter-label-row">
                <label>自定义股价（元）<span className="filter-mutex-hint">与预设互斥</span></label>
                {filters.priceMin != null || filters.priceMax != null ? (
                  <button type="button" className="filter-clear-btn" aria-label="清除自定义股价" onClick={() => onChange({ priceMin: null, priceMax: null })}>✕</button>
                ) : null}
              </div>
              <RangePair
                minVal={filters.priceMin}
                maxVal={filters.priceMax}
                resetVersion={resetVersion + priceResetVersion}
                minPlaceholder="最低价"
                maxPlaceholder="最高价"
                minLabel="自定义最低股价"
                maxLabel="自定义最高股价"
                invalidText="最低价不能高于最高价（暂未生效）"
                onCommit={(min, max) =>
                  onChange(
                    min != null || max != null
                      ? { priceRange: "all", priceMin: min, priceMax: max }
                      : { priceMin: min, priceMax: max },
                  )
                }
              />
            </div>
          </section>

          <div className="more-filters-section-title" style={{ marginTop: 20 }}>
            换手、量比与资金
          </div>
          <section className="filters modal-filters-grid">
            <div className={`filter-item${filters.turnoverRange !== "all" ? " is-active" : ""}`}>
              <label htmlFor="more-turnover-range">平均换手率</label>
              <select
                id="more-turnover-range"
                aria-label="平均换手率"
                value={filters.turnoverRange}
                onChange={(e) => onChange({ turnoverRange: e.target.value })}
              >
                <option value="all">全部平均换手率</option>
                <option value="0-5">0% - 5%</option>
                <option value="5-10">5% - 10%</option>
                <option value="10-20">10% - 20%</option>
                <option value="20+">20%+</option>
              </select>
            </div>
            <div className={`filter-item${filters.volumeRatioMin != null || filters.volumeRatioMax != null ? " is-active" : ""}`}>
              <label>量比区间（倍）</label>
              <RangePair
                minVal={filters.volumeRatioMin}
                maxVal={filters.volumeRatioMax}
                resetVersion={resetVersion}
                minPlaceholder="最小量比"
                maxPlaceholder="最大量比"
                minLabel="最小量比"
                maxLabel="最大量比"
                invalidText="最小量比不能大于最大量比（暂未生效）"
                onCommit={(min, max) => onChange({ volumeRatioMin: min, volumeRatioMax: max })}
              />
              <small className="muted">含边界 · 留空不限 · 筛选时排除缺失值</small>
            </div>
            <div className={`filter-item${filters.turnTotalMin != null || filters.turnTotalMax != null ? " is-active" : ""}`}>
              <label>累计换手率（%）</label>
              <RangePair
                minVal={filters.turnTotalMin}
                maxVal={filters.turnTotalMax}
                resetVersion={resetVersion}
                minLabel="累计换手率最小"
                maxLabel="累计换手率最大"
                onCommit={(min, max) => onChange({ turnTotalMin: min, turnTotalMax: max })}
              />
            </div>
            <div className={`filter-item${filters.retailRange !== "all" ? " is-active" : ""}`}>
              <label htmlFor="more-retail-range">散户指数</label>
              <select
                id="more-retail-range"
                aria-label="散户指数"
                value={filters.retailRange}
                onChange={(e) => {
                  const val = e.target.value
                  if (val !== "all") setRetailResetVersion((v) => v + 1)
                  onChange(
                    val === "all"
                      ? { retailRange: val }
                      : { retailRange: val, retailMin: null, retailMax: null },
                  )
                }}
              >
                <option value="all">全部散户指数</option>
                <option value="out">净流出（&lt; 0%）</option>
                <option value="-5-0">-5% ~ 0%</option>
                <option value="0-5">0% ~ 5%</option>
                <option value="5-10">5% ~ 10%</option>
                <option value="10+">10%+</option>
                <option value="in">净流入（&gt; 0%）</option>
              </select>
            </div>
            <div className={`filter-item${filters.retailMin != null || filters.retailMax != null ? " is-active" : ""}`}>
              <div className="filter-label-row">
                <label>自定义散户指数（%）<span className="filter-mutex-hint">与预设互斥</span></label>
                {filters.retailMin != null || filters.retailMax != null ? (
                  <button type="button" className="filter-clear-btn" aria-label="清除自定义散户指数" onClick={() => onChange({ retailMin: null, retailMax: null })}>✕</button>
                ) : null}
              </div>
              <RangePair
                minVal={filters.retailMin}
                maxVal={filters.retailMax}
                resetVersion={resetVersion + retailResetVersion}
                minLabel="自定义散户指数最小"
                maxLabel="自定义散户指数最大"
                onCommit={(min, max) =>
                  onChange(
                    min != null || max != null
                      ? { retailRange: "all", retailMin: min, retailMax: max }
                      : { retailMin: min, retailMax: max },
                  )
                }
              />
            </div>
          </section>

          <div className="more-filters-section-title" style={{ marginTop: 20 }}>
            精选规则
          </div>
          <section className="highlight-rule-box">
            <div className="rule-box-header">
              <span className="rule-box-hint">
                满足全部条件即为精选
              </span>
              <button
                type="button"
                className="btn"
                style={{ padding: "3px 10px", fontSize: 11 }}
                disabled={isDefaultRule}
                onClick={() => onRuleChange(DEFAULT_HIGHLIGHT)}
                title={isDefaultRule ? "当前已是系统默认规则" : "恢复为系统默认阈值"}
              >
                恢复默认规则
              </button>
            </div>
            <div className="rule-inputs-row">
              <div className="filter-item">
                <label htmlFor="rule-retail-max">散户指数上限</label>
                <div className="filter-range">
                  <span>&lt;</span>
                  <input
                    id="rule-retail-max"
                    type="text"
                    inputMode="decimal"
                    aria-label="散户指数上限"
                    value={ruleDraft.retailMax}
                    onChange={(e) => updateRuleField("retailMax", e.target.value)}
                    onBlur={() => commitRuleField("retailMax")}
                  />
                  <span>%</span>
                </div>
              </div>
              <div className="filter-item">
                <label htmlFor="rule-turnover-max">当日换手率上限</label>
                <div className="filter-range">
                  <span>&lt;</span>
                  <input
                    id="rule-turnover-max"
                    type="text"
                    inputMode="decimal"
                    aria-label="当日换手率上限"
                    value={ruleDraft.todayTurnoverMax}
                    onChange={(e) => updateRuleField("todayTurnoverMax", e.target.value)}
                    onBlur={() => commitRuleField("todayTurnoverMax")}
                  />
                  <span>%</span>
                </div>
              </div>
              <div className="filter-item">
                <label htmlFor="rule-avgpct-min">平均日涨幅下限</label>
                <div className="filter-range">
                  <span>&gt;</span>
                  <input
                    id="rule-avgpct-min"
                    type="text"
                    inputMode="decimal"
                    aria-label="平均日涨幅下限"
                    value={ruleDraft.avgPctMin}
                    onChange={(e) => updateRuleField("avgPctMin", e.target.value)}
                    onBlur={() => commitRuleField("avgPctMin")}
                  />
                  <span>%</span>
                </div>
              </div>
            </div>
          </section>
        </div>

        <footer className="modal-footer" style={{ justifyContent: "space-between" }}>
          <div>
            {activeCount > 0 ? (
              <button
                type="button"
                className="btn danger"
                style={{ fontSize: 12, padding: "6px 14px" }}
                onClick={resetMoreFilters}
              >
                重置高级筛选 ({activeCount})
              </button>
            ) : null}
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              className="btn primary"
              style={{ fontSize: 13, padding: "6px 20px" }}
              onClick={onClose}
            >
              {doneLabel}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
