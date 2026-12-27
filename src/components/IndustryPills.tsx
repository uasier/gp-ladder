import { memo, useEffect, useRef } from "react"

type Props = {
  items: { name: string; count: number }[]
  current: string
  onSelect: (name: string) => void
}

export const IndustryPills = memo(function IndustryPills({ items, current, onSelect }: Props) {
  const barRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = barRef.current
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
    <div className="industry-bar" ref={barRef}>
      <button
        type="button"
        className={`ind-chip ${current === "all" ? "on" : ""}`}
        aria-pressed={current === "all"}
        onClick={() => onSelect("all")}
      >
        全部行业
      </button>
      {items.map((item) => (
        <button
          key={item.name}
          type="button"
          className={`ind-chip ${current === item.name ? "on" : ""}`}
          aria-pressed={current === item.name}
          onClick={() => onSelect(item.name)}
        >
          {item.name} <span className="badge-count">{item.count}</span>
        </button>
      ))}
    </div>
  )
})
