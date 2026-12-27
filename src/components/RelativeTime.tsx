import { memo, useEffect, useState } from "react"
import { formatTimeAgo, parseTimestamp } from "../time"

type Listener = () => void
const listeners = new Set<Listener>()
let sharedTimer: number | null = null

function notifyAll() {
  if (typeof document !== "undefined" && document.hidden) return
  for (const fn of listeners) fn()
}

function subscribeTicker(listener: Listener): () => void {
  listeners.add(listener)
  if (listeners.size === 1 && typeof window !== "undefined") {
    sharedTimer = window.setInterval(notifyAll, 30_000)
    document.addEventListener("visibilitychange", notifyAll)
    window.addEventListener("focus", notifyAll)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== "undefined") {
      if (sharedTimer != null) {
        window.clearInterval(sharedTimer)
        sharedTimer = null
      }
      document.removeEventListener("visibilitychange", notifyAll)
      window.removeEventListener("focus", notifyAll)
    }
  }
}

export const RelativeTime = memo(function RelativeTime({ value }: { value: string | null }) {
  const timestamp = parseTimestamp(value)
  const [label, setLabel] = useState(() => formatTimeAgo(value, Date.now()))

  useEffect(() => {
    const sync = () => {
      const next = formatTimeAgo(value, Date.now())
      setLabel((prev) => (prev === next ? prev : next))
    }
    sync()
    if (timestamp === null) return
    return subscribeTicker(sync)
  }, [value, timestamp])

  return (
    <time
      dateTime={timestamp === null ? undefined : new Date(timestamp).toISOString()}
      title={value || undefined}
    >
      {label}
    </time>
  )
})
