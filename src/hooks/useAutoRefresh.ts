import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  isAsharesTradingTime,
  loadAutoRefreshAnytime,
  loadAutoRefreshSec,
  saveAutoRefreshAnytime,
  saveAutoRefreshSec,
  type AutoRefreshInterval,
} from "../tradingClock"
import type { AppPage } from "../types"
import type { WatchEntry } from "../watchlist"

type Params = {
  page: AppPage
  historyDate: string | null
  pageRef: React.MutableRefObject<AppPage>
  historyDateRef: React.MutableRefObject<string | null>
  refreshingRef: React.MutableRefObject<boolean>
  quoteRefreshingRef: React.MutableRefObject<boolean>
  watchlistRef: React.MutableRefObject<WatchEntry[]>
  handleRefreshRef: React.MutableRefObject<() => Promise<void>>
  refreshWatchQuotes: (notify?: boolean, targetCodes?: string[]) => Promise<void>
}

export function useAutoRefresh({
  page,
  historyDate,
  pageRef,
  historyDateRef,
  refreshingRef,
  quoteRefreshingRef,
  watchlistRef,
  handleRefreshRef,
  refreshWatchQuotes,
}: Params) {
  const [autoRefreshSec, setAutoRefreshSec] = useState<AutoRefreshInterval>(() => loadAutoRefreshSec())
  const [autoRefreshAnytime, setAutoRefreshAnytime] = useState<boolean>(() => loadAutoRefreshAnytime())
  const [autoRefreshDueAt, setAutoRefreshDueAt] = useState<number | null>(null)
  const [tradingNow, setTradingNow] = useState<boolean>(() => isAsharesTradingTime())

  const autoRefreshAnytimeRef = useRef(autoRefreshAnytime)
  autoRefreshAnytimeRef.current = autoRefreshAnytime
  const autoRefreshDueAtRef = useRef<number | null>(null)

  useEffect(() => {
    if (autoRefreshSec === 0) {
      autoRefreshDueAtRef.current = null
      setAutoRefreshDueAt(null)
      return
    }
    const syncTrading = () => {
      const next = isAsharesTradingTime()
      setTradingNow((prev) => (prev === next ? prev : next))
      return next
    }
    syncTrading()
    const nextDue = Date.now() + autoRefreshSec * 1000
    autoRefreshDueAtRef.current = nextDue
    setAutoRefreshDueAt(nextDue)
    let wasBusy = false
    const timer = window.setInterval(() => {
      const isTrading = syncTrading()
      if (typeof document !== "undefined" && document.hidden) return
      if (pageRef.current !== "watch" && historyDateRef.current != null) return
      const busy = refreshingRef.current || quoteRefreshingRef.current
      if (busy) {
        wasBusy = true
        return
      }
      if (wasBusy) {
        // 长耗时刷新结束后按完整周期重新计时，避免因 due 过期而 1 秒后立刻连环二次刷新。
        wasBusy = false
        const renewed = Date.now() + autoRefreshSec * 1000
        autoRefreshDueAtRef.current = renewed
        setAutoRefreshDueAt(renewed)
        return
      }
      if (!autoRefreshAnytimeRef.current && !isTrading) return
      const due = autoRefreshDueAtRef.current
      if (due != null && Date.now() >= due) {
        const renewed = Date.now() + autoRefreshSec * 1000
        autoRefreshDueAtRef.current = renewed
        setAutoRefreshDueAt(renewed)
        if (pageRef.current === "watch" && watchlistRef.current.length === 0) return
        void handleRefreshRef.current()
        if (
          pageRef.current !== "watch" &&
          watchlistRef.current.some((item) => item.targetPrice != null || item.stopPrice != null)
        ) {
          void refreshWatchQuotes(false)
        }
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [
    autoRefreshSec,
    handleRefreshRef,
    historyDateRef,
    pageRef,
    quoteRefreshingRef,
    refreshWatchQuotes,
    refreshingRef,
    watchlistRef,
  ])

  const handleChangeAutoRefreshSec = useCallback((sec: AutoRefreshInterval) => {
    setAutoRefreshSec(sec)
    saveAutoRefreshSec(sec)
  }, [])

  const handleToggleAutoRefreshAnytime = useCallback(() => {
    setAutoRefreshAnytime((prev) => {
      const next = !prev
      saveAutoRefreshAnytime(next)
      return next
    })
  }, [])

  const autoRefreshState = useMemo(() => {
    if (autoRefreshSec === 0) {
      return { badge: null, dueAt: null, active: false, status: "已关闭" }
    }
    if (page !== "watch" && historyDate != null) {
      return { badge: "回溯暂停", dueAt: null, active: false, status: "历史回溯中已暂停" }
    }
    if (!autoRefreshAnytime && !tradingNow) {
      return { badge: "休市暂停", dueAt: null, active: false, status: "非交易时段暂停" }
    }
    return { badge: null, dueAt: autoRefreshDueAt, active: true, status: "自动刷新运行中" }
  }, [autoRefreshSec, autoRefreshAnytime, autoRefreshDueAt, historyDate, page, tradingNow])

  return {
    autoRefreshSec,
    autoRefreshAnytime,
    autoRefreshState,
    handleChangeAutoRefreshSec,
    handleToggleAutoRefreshAnytime,
  }
}
