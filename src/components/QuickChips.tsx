import { memo } from "react"
import type { FilterState } from "../types"

type Props = {
  excludeSt: boolean
  onlyHighlight: boolean
  todayPctMin: number | null
  retailRange: string
  nearDayHigh: boolean
  priceRange: string
  onChange: (patch: Partial<FilterState>) => void
}

const PRICE_CHIPS = [
  { value: "0-10", label: "<10元" },
  { value: "10-20", label: "10–20元" },
  { value: "20-50", label: "20–50元" },
  { value: "50-100", label: "50–100元" },
  { value: "100+", label: ">100元" },
]

export const QuickChips = memo(function QuickChips({
  excludeSt,
  onlyHighlight,
  todayPctMin,
  retailRange,
  nearDayHigh,
  priceRange,
  onChange,
}: Props) {
  return (
    <div className="quick" role="region" aria-label="快捷精选过滤器">
      <div className="quick-label">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </svg>
        <span>快捷模式</span>
      </div>

      <div className="quick-chips-scroll">
        <button
          type="button"
          className={`chip ${excludeSt ? "on" : ""}`}
          aria-pressed={excludeSt}
          onClick={() => onChange({ excludeSt: !excludeSt })}
          title="过滤 ST 与 *ST 股票"
        >
          非 ST
        </button>
        <button
          type="button"
          className={`chip gold-chip ${onlyHighlight ? "on" : ""}`}
          aria-pressed={onlyHighlight}
          onClick={() => onChange({ onlyHighlight: !onlyHighlight })}
          title="仅显示触发精选规则的强势标的"
        >
          ⭐️ 仅精选
        </button>
        <button
          type="button"
          className={`chip up-chip ${todayPctMin === 0 ? "on" : ""}`}
          aria-pressed={todayPctMin === 0}
          onClick={() => onChange({ todayPctMin: todayPctMin === 0 ? null : 0 })}
          title="过滤今日涨跌幅不低于 0% 的标的"
        >
          📈 今日红盘
        </button>
        <button
          type="button"
          className={`chip ${retailRange === "out" ? "on" : ""}`}
          aria-pressed={retailRange === "out"}
          onClick={() => onChange({ retailRange: retailRange === "out" ? "all" : "out" })}
          title="散户指数负数：主力吸筹或散户离场"
        >
          🌊 散户净流出
        </button>
        <button
          type="button"
          className={`chip ${nearDayHigh ? "on" : ""}`}
          aria-pressed={nearDayHigh}
          title="现价与今日盘中最高价相差不超过 0.5%"
          onClick={() => onChange({ nearDayHigh: !nearDayHigh })}
        >
          ⚡️ 现价近最高
        </button>

        <span className="chip-divider" aria-hidden="true" />

        {PRICE_CHIPS.map((chip) => (
          <button
            key={chip.value}
            type="button"
            className={`chip price-chip ${priceRange === chip.value ? "on" : ""}`}
            aria-pressed={priceRange === chip.value}
            onClick={() =>
              onChange({
                priceRange: priceRange === chip.value ? "all" : chip.value,
                priceMin: null,
                priceMax: null,
              })
            }
          >
            {chip.label}
          </button>
        ))}
      </div>
    </div>
  )
})
