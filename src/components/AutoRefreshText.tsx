import { memo, useEffect, useRef, useState } from "react"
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
  const prevDueAtRef = useRef<number | null>(dueAt)

  useEffect(() => {
    prevDueAtRef.current = dueAt
    if (dueAt == null) return
    setNow(Date.now())
    const sync = () => {
      if (typeof document !== "undefined" && document.hidden) return
      setNow(Date.now())
    }
    const id = window.setInterval(sync, 1000)
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) setNow(Date.now())
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility)
    }
    return () => {
      window.clearInterval(id)
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility)
      }
    }
  }, [dueAt])

  if (dueAt == null) return <>{fallback}</>
  // 当 dueAt 刚从 null 变为新时间戳时，首帧直接使用当前时刻避免闪现过期拉长的倒计时
  const effectiveNow = prevDueAtRef.current !== dueAt ? Math.max(now, Date.now()) : now
  const remainSec = Math.max(0, Math.ceil((dueAt - effectiveNow) / 1000))
  return <>{`${prefix}${formatCountdown(remainSec)}`}</>
})
