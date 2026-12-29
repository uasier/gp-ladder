import { useEffect, useRef, useState } from "react"
import "./MoreFilters.css"
import { useDialogFocus } from "../hooks/useDialogFocus"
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
  onChange: (patch: Partial<FilterState>) => void
  onRuleChange: (patch: Partial<HighlightRule>) => void
}

function numInput(
  value: number | null,
  onValue: (v: number | null) => void,
  extra: { step?: string; min?: string; placeholder?: string; label?: string } = {},
) {
  return (
    <input
      type="number"
      step={extra.step ?? "0.1"}
      min={extra.min}
      placeholder={extra.placeholder}
      aria-label={extra.label}
      value={value ?? ""}
      onChange={(e) => onValue(toNullableNumber(e.target.value))}
    />
  )
}

export function MoreFilters({ open, onClose, filters, rule, onChange, onRuleChange }: Props) {
  const activeCount = countMoreFilters(filters)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const [ruleDraft, setRuleDraft] = useState({
    retailMax: String(rule.retailMax),
    todayTurnoverMax: String(rule.todayTurnoverMax),
    avgPctMin: String(rule.avgPctMin),
  })

  useDialogFocus(open, panelRef, closeBtnRef)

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

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      role="presentation"
    >
      <div
        ref={panelRef}
        className="modal more-filters-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="more-filters-title"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div className="modal-title-wrap">
            <h3 id="more-filters-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span>高级筛选</span>
              {activeCount > 0 ? (
                <span className="badge" style={{ fontSize: 11, padding: "1px 8px" }}>
                  {activeCount} 项已生效
                </span>
              ) : null}
            </h3>
          </div>
          <button ref={closeBtnRef} type="button" className="modal-close" onClick={onClose} aria-label="关闭高级筛选 (Esc)">
            ✕
          </button>
        </header>

        <div className="modal-body more-filters-body">
          <div className="more-filters-section-title">涨幅与股价</div>
          <section className="filters modal-filters-grid">
            <div className="filter-item">
              <label htmlFor="more-pct-range">平均涨幅</label>
              <select id="more-pct-range" aria-label="平均涨幅" value={filters.pctRange} onChange={(e) => onChange({ pctRange: e.target.value })}>
                <option value="all">全部平均涨幅</option>
                <option value="0-5">0% - 5%</option>
                <option value="5-10">5% - 10%</option>
                <option value="10-15">10% - 15%</option>
                <option value="15+">15%+</option>
              </select>
            </div>
            <div className="filter-item">
              <label>累计涨跌幅（%）</label>
              <div className="filter-range">
                {numInput(filters.pctTotalMin, (v) => onChange({ pctTotalMin: v }), { placeholder: "最小", label: "累计涨跌幅最小" })}
                <span>～</span>
                {numInput(filters.pctTotalMax, (v) => onChange({ pctTotalMax: v }), { placeholder: "最大", label: "累计涨跌幅最大" })}
              </div>
              {filters.pctTotalMin != null && filters.pctTotalMax != null && filters.pctTotalMin > filters.pctTotalMax ? (
                <small className="up" role="status">最小值不能大于最大值</small>
              ) : null}
            </div>
            <div className="filter-item">
              <label>今日涨跌幅（%）</label>
              <div className="filter-range">
                {numInput(filters.todayPctMin, (v) => onChange({ todayPctMin: v }), { placeholder: "最小", label: "今日涨跌幅最小" })}
                <span>～</span>
                {numInput(filters.todayPctMax, (v) => onChange({ todayPctMax: v }), { placeholder: "最大", label: "今日涨跌幅最大" })}
              </div>
              {filters.todayPctMin != null && filters.todayPctMax != null && filters.todayPctMin > filters.todayPctMax ? (
                <small className="up" role="status">最小值不能大于最大值</small>
              ) : null}
            </div>
            <div className="filter-item filter-item-wide">
              <label>连续每日涨幅（近 N 天每天均落在区间内）</label>
              <div className="daily-pct-modal-row">
                <div className="filter-range daily-pct-days-box">
                  <span>连续</span>
                  {numInput(
                    filters.dailyPctDays,
                    (v) =>
                      onChange({
                        dailyPctDays:
                          v == null ? null : Math.max(1, Math.min(DAILY_PCT_MAX_DAYS, Math.trunc(v))),
                      }),
                    { step: "1", min: "1", placeholder: "天数", label: "连续每日涨幅天数" },
                  )}
                  <span>天</span>
                </div>
                <div className="filter-range" style={{ flex: 1 }}>
                  {numInput(
                    filters.dailyPctMin,
                    (v) =>
                      onChange(
                        v == null
                          ? { dailyPctMin: null }
                          : { dailyPctDays: filters.dailyPctDays ?? 3, dailyPctMin: v },
                      ),
                    { placeholder: "每日最小%", label: "连续每日涨幅最小" },
                  )}
                  <span>～</span>
                  {numInput(
                    filters.dailyPctMax,
                    (v) =>
                      onChange(
                        v == null
                          ? { dailyPctMax: null }
                          : { dailyPctDays: filters.dailyPctDays ?? 3, dailyPctMax: v },
                      ),
                    { placeholder: "每日最大%", label: "连续每日涨幅最大" },
                  )}
                  <span>%</span>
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
              <small className="muted">含边界 · 最多近 {DAILY_PCT_MAX_DAYS} 个连续交易日 · 停牌缺日不计入连续</small>
              {filters.dailyPctMin != null && filters.dailyPctMax != null && filters.dailyPctMin > filters.dailyPctMax ? (
                <small className="up" role="status">每日最小涨幅不能大于最大涨幅</small>
              ) : null}
            </div>
            <div className="filter-item">
              <label>股价区间</label>
              <select aria-label="股价区间" value={filters.priceRange} onChange={(e) => onChange({ priceRange: e.target.value })}>
                <option value="all">全部股价</option>
                <option value="0-10">10 元以下</option>
                <option value="10-20">10 – 20 元</option>
                <option value="20-50">20 – 50 元</option>
                <option value="50-100">50 – 100 元</option>
                <option value="100+">100 元以上</option>
              </select>
            </div>
            <div className="filter-item">
              <label>自定义股价（元）</label>
              <div className="filter-range">
                {numInput(filters.priceMin, (v) => onChange({ priceMin: v }), { step: "0.01", min: "0", placeholder: "最低价", label: "自定义最低股价" })}
                <span>～</span>
                {numInput(filters.priceMax, (v) => onChange({ priceMax: v }), { step: "0.01", min: "0", placeholder: "最高价", label: "自定义最高股价" })}
              </div>
              {filters.priceMin != null && filters.priceMax != null && filters.priceMin > filters.priceMax ? (
                <small className="up" role="status">最低价不能高于最高价</small>
              ) : null}
            </div>
          </section>

          <div className="more-filters-section-title" style={{ marginTop: 20 }}>
            换手、量比与资金
          </div>
          <section className="filters modal-filters-grid">
            <div className="filter-item">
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
            <div className="filter-item">
              <label>量比区间（倍）</label>
              <div className="filter-range" role="group" aria-label="量比区间">
                {numInput(filters.volumeRatioMin, (v) => onChange({ volumeRatioMin: v }), {
                  step: "0.01", min: "0", placeholder: "最小量比", label: "最小量比",
                })}
                <span>～</span>
                {numInput(filters.volumeRatioMax, (v) => onChange({ volumeRatioMax: v }), {
                  step: "0.01", min: "0", placeholder: "最大量比", label: "最大量比",
                })}
              </div>
              <small className="muted">含边界 · 留空不限 · 筛选时排除缺失值</small>
              {filters.volumeRatioMin != null && filters.volumeRatioMax != null &&
                filters.volumeRatioMin > filters.volumeRatioMax ? (
                  <small className="up" role="status">最小量比不能大于最大量比</small>
                ) : null}
            </div>
            <div className="filter-item">
              <label>累计换手率（%）</label>
              <div className="filter-range">
                {numInput(filters.turnTotalMin, (v) => onChange({ turnTotalMin: v }), { placeholder: "最小", label: "累计换手率最小" })}
                <span>～</span>
                {numInput(filters.turnTotalMax, (v) => onChange({ turnTotalMax: v }), { placeholder: "最大", label: "累计换手率最大" })}
              </div>
              {filters.turnTotalMin != null && filters.turnTotalMax != null && filters.turnTotalMin > filters.turnTotalMax ? (
                <small className="up" role="status">最小值不能大于最大值</small>
              ) : null}
            </div>
            <div className="filter-item">
              <label>散户指数</label>
              <select aria-label="散户指数" value={filters.retailRange} onChange={(e) => onChange({ retailRange: e.target.value })}>
                <option value="all">全部散户指数</option>
                <option value="out">净流出（&lt; 0%）</option>
                <option value="-5-0">-5% ~ 0%</option>
                <option value="0-5">0% ~ 5%</option>
                <option value="5-10">5% ~ 10%</option>
                <option value="10+">10%+</option>
                <option value="in">净流入（&gt; 0%）</option>
              </select>
            </div>
            <div className="filter-item">
              <label>自定义散户指数（%）</label>
              <div className="filter-range">
                {numInput(filters.retailMin, (v) => onChange({ retailMin: v }), { placeholder: "最小", label: "自定义散户指数最小" })}
                <span>～</span>
                {numInput(filters.retailMax, (v) => onChange({ retailMax: v }), { placeholder: "最大", label: "自定义散户指数最大" })}
              </div>
              {filters.retailMin != null && filters.retailMax != null && filters.retailMin > filters.retailMax ? (
                <small className="up" role="status">最小值不能大于最大值</small>
              ) : null}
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
                onClick={() => onRuleChange(DEFAULT_HIGHLIGHT)}
                title="恢复为系统默认阈值"
              >
                恢复默认规则
              </button>
            </div>
            <div className="rule-inputs-row">
              <div className="filter-item">
                <label>散户指数上限</label>
                <div className="filter-range">
                  <span>&lt;</span>
                  <input
                    type="number"
                    step="0.1"
                    aria-label="散户指数上限"
                    value={ruleDraft.retailMax}
                    onChange={(e) => updateRuleField("retailMax", e.target.value)}
                    onBlur={() => commitRuleField("retailMax")}
                  />
                  <span>%</span>
                </div>
              </div>
              <div className="filter-item">
                <label>当日换手率上限</label>
                <div className="filter-range">
                  <span>&lt;</span>
                  <input
                    type="number"
                    step="0.1"
                    aria-label="当日换手率上限"
                    value={ruleDraft.todayTurnoverMax}
                    onChange={(e) => updateRuleField("todayTurnoverMax", e.target.value)}
                    onBlur={() => commitRuleField("todayTurnoverMax")}
                  />
                  <span>%</span>
                </div>
              </div>
              <div className="filter-item">
                <label>平均日涨幅下限</label>
                <div className="filter-range">
                  <span>&gt;</span>
                  <input
                    type="number"
                    step="0.1"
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
              完成
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
