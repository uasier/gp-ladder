import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  addWatchlist,
  batchAddWatchlist,
  batchGroupWatchlist,
  batchRemoveWatchlist,
  getWatchlist,
  refreshWatchlistQuotes,
  removeWatchlist,
  updateWatchlist,
} from "../api"
import { detectNewWatchAlerts, formatAlertToastMessage } from "../backup"
import { normalizeStockCode } from "../stock"
import type { ResolvedStockPickWatch } from "../stockPickWatch"
import { errorMessage } from "../storage"
import type { AppPage, BoardKind, StockRow } from "../types"
import { countWatchAlerts, newestQuoteAt, watchEntryToRow } from "../watchRow"
import type { WatchDraft, WatchEntry, WatchInput, WatchQuote } from "../watchlist"

const WATCH_QUOTE_COOLDOWN_MS = 15_000

type Params = {
  page: AppPage
  pageRef: React.MutableRefObject<AppPage>
  boardRef: React.MutableRefObject<BoardKind>
  unmountedRef: React.MutableRefObject<boolean>
  showBanner: (text: string, tone: "busy" | "success" | "error") => void
  safeLog: (level: "info" | "warn" | "error", source: string, message: string) => void
  onCloseMenu: () => void
}

export function useWatchlistState({
  page,
  pageRef,
  boardRef,
  unmountedRef,
  showBanner,
  safeLog,
  onCloseMenu,
}: Params) {
  const [watchlist, setWatchlist] = useState<WatchEntry[]>([])
  const [watchLoaded, setWatchLoaded] = useState(false)
  const [watchError, setWatchError] = useState<string | null>(null)
  const [watchQuotes, setWatchQuotes] = useState<Record<string, WatchQuote>>({})
  const [quoteRefreshing, setQuoteRefreshing] = useState(false)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [watchEditor, setWatchEditor] = useState<{ mode: "add" | "edit"; draft: WatchDraft } | null>(null)
  const [watchEditorSession, setWatchEditorSession] = useState(0)
  const [watchSaving, setWatchSaving] = useState(false)
  const [watchEditorError, setWatchEditorError] = useState<string | null>(null)
  const [watchSelectedCode, setWatchSelectedCode] = useState<string | null>(null)
  const [watchAlertToast, setWatchAlertToast] = useState<string | null>(null)

  const quoteBusy = useRef(false)
  const pendingQuoteRefreshRef = useRef(false)
  const lastWatchQuoteRefreshAtRef = useRef(0)
  const prevWatchPageRef = useRef(false)
  const prevWatchCountRef = useRef(0)
  const notifiedAlertsRef = useRef<Set<string>>(new Set())

  const watchlistRef = useRef(watchlist)
  watchlistRef.current = watchlist
  const watchQuotesRef = useRef(watchQuotes)
  watchQuotesRef.current = watchQuotes
  const quoteRefreshingRef = useRef(quoteRefreshing)
  quoteRefreshingRef.current = quoteRefreshing

  const watchByCode = useMemo(() => {
    const map = new Map<string, WatchEntry>()
    for (let i = 0; i < watchlist.length; i += 1) {
      map.set(watchlist[i].code, watchlist[i])
    }
    return map
  }, [watchlist])

  const watchedCodes = useMemo(() => new Set(watchByCode.keys()), [watchByCode])
  const watchAlertCount = useMemo(
    () => countWatchAlerts(watchlist, watchQuotes).total,
    [watchlist, watchQuotes],
  )
  const watchSelectedEntry = useMemo(
    () => (watchSelectedCode ? watchByCode.get(watchSelectedCode) ?? null : null),
    [watchByCode, watchSelectedCode],
  )
  const watchSelected = useMemo(
    () => (watchSelectedEntry ? watchEntryToRow(watchSelectedEntry, watchQuotes[watchSelectedEntry.code]) : null),
    [watchSelectedEntry, watchQuotes],
  )
  const quoteUpdatedAt = useMemo(() => newestQuoteAt(Object.values(watchQuotes)), [watchQuotes])

  useEffect(() => {
    if (watchlist.length === 0) {
      notifiedAlertsRef.current.clear()
      setWatchAlertToast(null)
      return
    }
    const fresh = detectNewWatchAlerts(watchlist, watchQuotes, notifiedAlertsRef.current)
    if (fresh.length > 0) {
      const msg = formatAlertToastMessage(fresh)
      setWatchAlertToast(msg)
      safeLog("info", "alert", msg)
    }
  }, [watchlist, watchQuotes, safeLog])

  const loadWatchlist = useCallback(async () => {
    try {
      const view = await getWatchlist()
      setWatchlist(view.items)
      setWatchError(null)
    } catch (error) {
      setWatchError(errorMessage(error, "自选池读取失败"))
    } finally {
      setWatchLoaded(true)
    }
  }, [])

  const refreshWatchQuotes = useCallback(
    async (notify = false, targetCodes?: string[]) => {
      if (quoteBusy.current) {
        pendingQuoteRefreshRef.current = true
        return
      }
      quoteBusy.current = true
      setQuoteRefreshing(true)
      setQuoteError(null)
      try {
        const rows = await refreshWatchlistQuotes(targetCodes)
        if (unmountedRef.current) return
        if (!targetCodes || targetCodes.length === 0) {
          lastWatchQuoteRefreshAtRef.current = Date.now()
        }
        const validCodes = new Set(watchlistRef.current.map((item) => item.code))
        setWatchQuotes((prev) => {
          const next: Record<string, WatchQuote> = {}
          for (const [code, existing] of Object.entries(prev)) {
            if (validCodes.has(code)) next[code] = existing
          }
          for (const row of rows) next[row.code] = row
          return next
        })
      } catch (error) {
        if (unmountedRef.current) return
        const message = errorMessage(error, "刷新自选现价失败")
        setQuoteError(message)
        if (notify) showBanner(message, "error")
      } finally {
        quoteBusy.current = false
        if (!unmountedRef.current) {
          setQuoteRefreshing(false)
          if (pendingQuoteRefreshRef.current) {
            pendingQuoteRefreshRef.current = false
            if (watchlistRef.current.length > 0 && pageRef.current === "watch") {
              void refreshWatchQuotes(false)
            }
          }
        }
      }
    },
    [pageRef, showBanner, unmountedRef],
  )

  const lookupWatchQuote = useCallback(async (code: string) => {
    const rows = await refreshWatchlistQuotes([code])
    return rows.find((row) => row.code === code) ?? null
  }, [])

  useEffect(() => {
    const onWatch = page === "watch"
    const justEntered = onWatch && !prevWatchPageRef.current
    const grew = onWatch && watchlist.length > prevWatchCountRef.current
    prevWatchPageRef.current = onWatch
    prevWatchCountRef.current = watchlist.length
    if (!watchLoaded || watchlist.length === 0) return
    if (!onWatch) {
      const hasAnyAlert = watchlist.some((item) => item.targetPrice != null || item.stopPrice != null)
      const hasAnyQuote = Object.keys(watchQuotesRef.current).length > 0
      if (hasAnyAlert && !hasAnyQuote) {
        const elapsed = Date.now() - lastWatchQuoteRefreshAtRef.current
        if (elapsed >= WATCH_QUOTE_COOLDOWN_MS) {
          void refreshWatchQuotes(false)
        }
      }
      return
    }
    if (justEntered) {
      const elapsed = Date.now() - lastWatchQuoteRefreshAtRef.current
      if (elapsed >= WATCH_QUOTE_COOLDOWN_MS) {
        void refreshWatchQuotes(false)
        return
      }
      const missing = watchlist
        .filter((item) => !watchQuotesRef.current[item.code])
        .map((item) => item.code)
      if (missing.length > 0) {
        void refreshWatchQuotes(false, missing)
      }
      return
    }
    if (grew) {
      const missing = watchlist
        .filter((item) => !watchQuotesRef.current[item.code])
        .map((item) => item.code)
      if (missing.length > 0) {
        void refreshWatchQuotes(false, missing)
      } else {
        void refreshWatchQuotes(false)
      }
    }
  }, [page, watchLoaded, watchlist, refreshWatchQuotes])

  const openWatchEditor = useCallback(
    (next: { mode: "add" | "edit"; draft: WatchDraft }) => {
      setWatchEditorError(null)
      setWatchEditorSession((value) => value + 1)
      setWatchEditor(next)
      onCloseMenu()
    },
    [onCloseMenu],
  )

  const openWatchFromStock = useCallback(
    (item: StockRow) => {
      const code = normalizeStockCode(item["股票代码"])
      void import("../watchlist").then(({ draftFromStock, entryToDraft, isWatchCode }) => {
        if (unmountedRef.current) return
        if (!isWatchCode(code)) {
          showBanner("暂不支持该股票代码", "error")
          return
        }
        const existing = watchlistRef.current.find((row) => row.code === code)
        openWatchEditor(
          existing
            ? { mode: "edit", draft: entryToDraft(existing) }
            : { mode: "add", draft: draftFromStock(item, boardRef.current) },
        )
      })
    },
    [boardRef, openWatchEditor, showBanner, unmountedRef],
  )

  const openWatchFromPick = useCallback(
    (resolved: ResolvedStockPickWatch) => {
      void import("../watchlist").then(({ entryToDraft }) => {
        if (unmountedRef.current) return
        const existing = watchlistRef.current.find((row) => row.code === resolved.code)
        openWatchEditor(
          existing
            ? { mode: "edit", draft: entryToDraft(existing) }
            : { mode: "add", draft: resolved.draft },
        )
      })
    },
    [openWatchEditor, unmountedRef],
  )

  const saveWatch = useCallback(
    async (draft: WatchDraft) => {
      const { draftToInput, validateWatchDraft } = await import("../watchlist")
      const invalid = validateWatchDraft(draft)
      if (invalid) {
        setWatchEditorError(invalid)
        return
      }
      const input = draftToInput(draft)
      const mode = watchEditor?.mode ?? "add"
      setWatchSaving(true)
      setWatchEditorError(null)
      try {
        const view = mode === "edit" ? await updateWatchlist(input) : await addWatchlist(input)
        setWatchlist(view.items)
        setWatchEditor(null)
        showBanner(mode === "edit" ? `已更新自选 ${input.name}` : `已加入自选 ${input.name}`, "success")
      } catch (error) {
        setWatchEditorError(errorMessage(error, "保存自选失败"))
      } finally {
        setWatchSaving(false)
      }
    },
    [showBanner, watchEditor?.mode],
  )

  const removeWatch = useCallback(
    async (code: string) => {
      const normalized = normalizeStockCode(code) || code
      try {
        const view = await removeWatchlist(normalized)
        if (unmountedRef.current) return
        setWatchlist(view.items)
        setWatchQuotes((current) => {
          const next = { ...current }
          delete next[normalized]
          return next
        })
        setWatchSelectedCode((cur) => (cur === normalized ? null : cur))
        showBanner("已移出自选", "success")
      } catch (error) {
        if (!unmountedRef.current) showBanner(errorMessage(error, "移出自选失败"), "error")
        throw error
      }
    },
    [showBanner, unmountedRef],
  )

  const handleBatchAddWatch = useCallback(
    async (items: WatchInput[]) => {
      const res = await batchAddWatchlist(items)
      if (!unmountedRef.current) {
        setWatchlist(res.view.items)
        showBanner(`已批量导入 ${res.added} 只自选`, "success")
        const addedCodes = items.map((item) => item.code)
        if (addedCodes.length > 0) void refreshWatchQuotes(false, addedCodes)
      }
      return res
    },
    [refreshWatchQuotes, showBanner, unmountedRef],
  )

  const handleBatchRemoveWatch = useCallback(
    async (codes: string[]) => {
      try {
        const view = await batchRemoveWatchlist(codes)
        if (unmountedRef.current) return
        const removedSet = new Set(codes)
        setWatchlist(view.items)
        setWatchQuotes((current) => {
          const next = { ...current }
          for (const code of removedSet) delete next[code]
          return next
        })
        setWatchSelectedCode((cur) => (cur && removedSet.has(cur) ? null : cur))
        showBanner(`已批量移除 ${codes.length} 只自选`, "success")
      } catch (error) {
        if (!unmountedRef.current) showBanner(errorMessage(error, "批量移除失败"), "error")
        throw error
      }
    },
    [showBanner, unmountedRef],
  )

  const handleBatchGroupWatch = useCallback(
    async (codes: string[], group: string) => {
      try {
        const view = await batchGroupWatchlist(codes, group)
        if (unmountedRef.current) return
        setWatchlist(view.items)
        showBanner(
          group ? `已将 ${codes.length} 只自选移至分组「${group}」` : `已清除 ${codes.length} 只自选的分组`,
          "success",
        )
      } catch (error) {
        if (!unmountedRef.current) showBanner(errorMessage(error, "批量分组失败"), "error")
        throw error
      }
    },
    [showBanner, unmountedRef],
  )

  const handleAddWatch = useCallback(() => {
    void import("../watchlist").then(({ blankDraft }) => {
      if (!unmountedRef.current) openWatchEditor({ mode: "add", draft: blankDraft() })
    })
  }, [openWatchEditor, unmountedRef])

  const handleEditWatch = useCallback(
    (entry: WatchEntry) => {
      void import("../watchlist").then(({ entryToDraft }) => {
        if (!unmountedRef.current) openWatchEditor({ mode: "edit", draft: entryToDraft(entry) })
      })
    },
    [openWatchEditor, unmountedRef],
  )

  const handleOpenWatch = useCallback((entry: WatchEntry) => {
    setWatchSelectedCode(entry.code)
  }, [])

  const handleRefreshWatch = useCallback(() => {
    void refreshWatchQuotes(true)
  }, [refreshWatchQuotes])

  const handleRetryWatch = useCallback(() => {
    void loadWatchlist()
  }, [loadWatchlist])

  const replaceWatchlistFromBackup = useCallback(
    (items: WatchEntry[], hasAdditions: boolean) => {
      setWatchlist(items)
      setWatchLoaded(true)
      if (hasAdditions) void refreshWatchQuotes(false)
    },
    [refreshWatchQuotes],
  )

  return {
    watchlist,
    watchlistRef,
    watchLoaded,
    watchError,
    watchQuotes,
    quoteRefreshing,
    quoteRefreshingRef,
    quoteError,
    quoteUpdatedAt,
    watchByCode,
    watchedCodes,
    watchAlertCount,
    watchAlertToast,
    setWatchAlertToast,
    watchEditor,
    setWatchEditor,
    watchEditorSession,
    watchSaving,
    watchEditorError,
    watchSelectedCode,
    setWatchSelectedCode,
    watchSelected,
    loadWatchlist,
    refreshWatchQuotes,
    lookupWatchQuote,
    openWatchFromStock,
    openWatchFromPick,
    saveWatch,
    removeWatch,
    handleBatchAddWatch,
    handleBatchRemoveWatch,
    handleBatchGroupWatch,
    handleAddWatch,
    handleEditWatch,
    handleOpenWatch,
    handleRefreshWatch,
    handleRetryWatch,
    replaceWatchlistFromBackup,
  }
}
