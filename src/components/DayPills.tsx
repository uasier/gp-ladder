import { memo, useEffect, useRef } from "react"

type Props = {
  days: number[]
  counts: Record<number, number>
  total: number
  exactDay: number | null
  unit?: string
  allLabel?: string
  onSelect: (day: number | null) => void
}

export const DayPills = memo(function DayPills({
  days,
  counts,
  total,
  exactDay,
  unit = "天",
  allLabel = "全部阶梯",
  onSelect,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0 || e.deltaX !== 0) return
      const maxScroll = el.scrollWidth - el.clientWidth
      if (maxScroll <= 1) return
      const next = Math.max(0, Math.min(maxScroll, el.scrollLeft + e.deltaY))
      if (next !== el.scrollLeft) {
        e.preventDefault()
        el.scrollLeft = next
      }
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  return (
    <div className="days-track-container" role="navigation" aria-label="天梯阶梯层级切换">
      <div className="days" ref={trackRef}>
        <button
          type="button"
          className={`day-chip ${exactDay === null ? "on" : ""}`}
          aria-pressed={exactDay === null}
          onClick={() => onSelect(null)}
        >
          <span className="chip-text">{allLabel}</span>
          <span className="badge-count">{total}</span>
        </button>
        {days.map((day) => {
          const isTopTier = day >= 4
          return (
            <button
              key={day}
              type="button"
              className={`day-chip ${isTopTier ? "top-tier" : ""} ${exactDay === day ? "on" : ""}`}
              aria-pressed={exactDay === day}
              onClick={() => onSelect(day)}
              title={isTopTier ? `高度空间梯队 (${day}${unit})` : `${day}${unit}`}
            >
              {isTopTier ? <span className="tier-icon" aria-hidden="true">🔥</span> : null}
              <span className="chip-text">{day} {unit}</span>
              <span className="badge-count">{counts[day] || 0}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
})
