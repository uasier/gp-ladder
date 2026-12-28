import { memo, useEffect, useState } from "react"
import { formatCountdown } from "../tradingClock"

type Props = {
  dueAt: number | null
  fallback: string
  prefix?: string
}

/** 独立 1Hz 倒计时叶子组件，避免每秒触发根组件 App 重渲染。 */
export const AutoRefreshText = memo(function AutoRefreshText({
  dueAt,
  fallback,
  prefix = "",
}: Props) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (dueAt == null) return
    setNow(Date.now())
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      setNow(Date.now())
    }, 1000)
    return () => window.clearInterval(id)
  }, [dueAt])

  if (dueAt == null) return <>{fallback}</>
  const remainSec = Math.max(0, Math.ceil((dueAt - now) / 1000))
  return <>{`${prefix}${formatCountdown(remainSec)}`}</>
})
