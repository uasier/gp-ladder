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
    const renewDue = () => {
      const next = Date.now() + autoRefreshSec * 1000
      autoRefreshDueAtRef.current = next
      setAutoRefreshDueAt(next)
    }
    const syncTrading = () => {
      const next = isAsharesTradingTime()
      setTradingNow((prev) => (prev === next ? prev : next))
      return next
    }
    syncTrading()
    renewDue()
    let wasPaused = false
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        if (refreshingRef.current || quoteRefreshingRef.current) {
          wasPaused = true
          return
        }
        // 切回前台时重计完整周期，避免切回瞬间突兀触发一次刷新
        renewDue()
      }
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility)
    }
    const timer = window.setInterval(() => {
      const isTrading = syncTrading()
      if (typeof document !== "undefined" && document.hidden) {
        wasPaused = true
        return
      }
      if (pageRef.current !== "watch" && historyDateRef.current != null) {
        wasPaused = true
        return
      }
      const busy = refreshingRef.current || quoteRefreshingRef.current
      if (busy) {
        wasPaused = true
        if (autoRefreshDueAtRef.current != null) {
          autoRefreshDueAtRef.current = null
          setAutoRefreshDueAt(null)
        }
        return
      }
      if (!autoRefreshAnytimeRef.current && !isTrading) {
        wasPaused = true
        return
      }
      if (wasPaused) {
        // 长耗时刷新、历史回溯或休市恢复后按完整周期重新计时，避免因 due 过期在 1 秒后立刻连环刷新。
        wasPaused = false
        renewDue()
        return
      }
      const due = autoRefreshDueAtRef.current
      if (due != null && Date.now() >= due) {
        renewDue()
        if (pageRef.current === "watch" && watchlistRef.current.length === 0) return
        void handleRefreshRef.current()
        if (pageRef.current !== "watch") {
          const alertedCodes = watchlistRef.current
            .filter((item) => item.targetPrice != null || item.stopPrice != null)
            .map((item) => item.code)
          if (alertedCodes.length > 0) {
            void refreshWatchQuotes(false, alertedCodes)
          }
        }
      }
    }, 1000)
    return () => {
      window.clearInterval(timer)
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility)
      }
    }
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
    const next = !autoRefreshAnytimeRef.current
    autoRefreshAnytimeRef.current = next
    setAutoRefreshAnytime(next)
    saveAutoRefreshAnytime(next)
    if (next && autoRefreshSec > 0 && !refreshingRef.current && !quoteRefreshingRef.current) {
      const renewed = Date.now() + autoRefreshSec * 1000
      autoRefreshDueAtRef.current = renewed
      setAutoRefreshDueAt(renewed)
    }
  }, [autoRefreshSec, quoteRefreshingRef, refreshingRef])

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
    if (autoRefreshDueAt == null) {
      return { badge: "同步中", dueAt: null, active: true, status: "等待本次刷新完成" }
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
