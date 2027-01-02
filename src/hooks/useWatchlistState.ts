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
import { normalizeStockCode } from "../stock"
import type { ResolvedStockPickWatch } from "../stockPickWatch"
import { errorMessage } from "../storage"
import type { AppPage, BoardKind, StockRow } from "../types"
import {
  countWatchAlerts,
  detectNewWatchAlerts,
  formatAlertToastMessage,
  newestQuoteAt,
  watchEntryToRow,
} from "../watchRow"
import type { WatchDraft, WatchEntry, WatchInput, WatchQuote } from "../watchlist"

const WATCH_QUOTE_COOLDOWN_MS = 15_000
const WATCH_QUOTE_BATCH_MAX = 50

type Params = {
  page: AppPage
  pageRef: React.MutableRefObject<AppPage>
  boardRef: React.MutableRefObject<BoardKind>
  unmountedRef: React.MutableRefObject<boolean>
  showBanner: (
    text: string,
    tone: "busy" | "success" | "error",
    action?: { label: string; onClick: () => void },
  ) => void
  safeLog: (level: "info" | "warn" | "error", source: string, message: string) => void
  onCloseMenu: () => void
}

function entryToRestoreInput(entry: WatchEntry): WatchInput {
  const source =
    entry.source === "lxsz" || entry.source === "zt" || entry.source === "jjzt"
      ? entry.source
      : "manual"
  return {
    code: entry.code,
    name: entry.name,
    industry: entry.industry,
    addedDate: entry.addedDate,
    addedPrice: entry.addedPrice,
    reason: entry.reason,
    source,
    group: entry.group ?? "",
    targetPrice: entry.targetPrice ?? null,
    stopPrice: entry.stopPrice ?? null,
  }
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
  const watchSavingRef = useRef(false)
  const watchMutationEpochRef = useRef(0)
  const mutationChainRef = useRef<Promise<unknown>>(Promise.resolve())
  const pendingQuoteRefreshRef = useRef<{ all: boolean; codes: Set<string> } | null>(null)
  const lastWatchQuoteRefreshAtRef = useRef(0)
  const lastTargetedQuoteRefreshAtRef = useRef(0)
  const lastAlertAttemptRef = useRef<Map<string, number>>(new Map())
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

  const enqueueWatchMutation = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    watchMutationEpochRef.current += 1
    const run = mutationChainRef.current.then(task, task)
    mutationChainRef.current = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }, [])

  const loadWatchlist = useCallback(async () => {
    const startEpoch = watchMutationEpochRef.current
    try {
      const view = await getWatchlist()
      if (unmountedRef.current || watchMutationEpochRef.current !== startEpoch) return
      watchlistRef.current = view.items
      setWatchlist(view.items)
      setWatchError(null)
    } catch (error) {
      if (unmountedRef.current || watchMutationEpochRef.current !== startEpoch) return
      setWatchError(errorMessage(error, "自选池读取失败"))
    } finally {
      if (!unmountedRef.current) setWatchLoaded(true)
    }
  }, [unmountedRef])

  const refreshWatchQuotes = useCallback(
    async (notify = false, targetCodes?: string[]) => {
      const normalizedTargets =
        targetCodes && targetCodes.length > 0 ? Array.from(new Set(targetCodes)) : undefined
      if (quoteBusy.current) {
        const prev = pendingQuoteRefreshRef.current ?? { all: false, codes: new Set<string>() }
        if (!normalizedTargets) {
          prev.all = true
        } else {
          for (const code of normalizedTargets) prev.codes.add(code)
        }
        pendingQuoteRefreshRef.current = prev
        return
      }
      quoteBusy.current = true
      setQuoteRefreshing(true)
      setQuoteError(null)
      // 后端按代码列表查询单次上限 50 只；超过上限时自动回退全量刷新（后端支持最多 500 只）。
      const effectiveTargets =
        normalizedTargets && normalizedTargets.length <= WATCH_QUOTE_BATCH_MAX
          ? normalizedTargets
          : undefined
      const coveredAtStart = new Set(
        effectiveTargets ?? watchlistRef.current.map((item) => item.code),
      )
      let succeeded = false
      try {
        const rows = await refreshWatchlistQuotes(effectiveTargets)
        if (unmountedRef.current) return
        succeeded = true
        const now = Date.now()
        if (!effectiveTargets) {
          lastWatchQuoteRefreshAtRef.current = now
          lastTargetedQuoteRefreshAtRef.current = now
        } else {
          lastTargetedQuoteRefreshAtRef.current = now
        }
        const validCodes = new Set(watchlistRef.current.map((item) => item.code))
        setWatchQuotes((prev) => {
          const next: Record<string, WatchQuote> = {}
          for (const [code, existing] of Object.entries(prev)) {
            if (validCodes.has(code)) next[code] = existing
          }
          for (const row of rows) {
            if (validCodes.has(row.code)) next[row.code] = row
          }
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
          const pending = pendingQuoteRefreshRef.current
          if (pending) {
            pendingQuoteRefreshRef.current = null
            if (watchlistRef.current.length > 0) {
              if (pending.all) {
                void refreshWatchQuotes(false)
              } else if (pending.codes.size > 0) {
                const valid = new Set(watchlistRef.current.map((item) => item.code))
                const nextTargets = Array.from(pending.codes).filter(
                  (c) => valid.has(c) && !(succeeded && coveredAtStart.has(c)),
                )
                if (nextTargets.length > 0) {
                  void refreshWatchQuotes(false, nextTargets)
                }
              }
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
      const now = Date.now()
      const missingAlerted = watchlist
        .filter((item) => {
          if (item.targetPrice == null && item.stopPrice == null) return false
          if (watchQuotesRef.current[item.code]) return false
          const lastAttempt = lastAlertAttemptRef.current.get(item.code) ?? 0
          return now - lastAttempt >= WATCH_QUOTE_COOLDOWN_MS
        })
        .map((item) => item.code)
      if (missingAlerted.length > 0) {
        for (const code of missingAlerted) {
          lastAlertAttemptRef.current.set(code, now)
        }
        void refreshWatchQuotes(false, missingAlerted)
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
      void import("../watchlist")
        .then(({ draftFromStock, entryToDraft, isWatchCode }) => {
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
        .catch((err) => {
          if (!unmountedRef.current) showBanner(errorMessage(err, "加载自选模块失败"), "error")
        })
    },
    [boardRef, openWatchEditor, showBanner, unmountedRef],
  )

  const openWatchFromPick = useCallback(
    (resolved: ResolvedStockPickWatch) => {
      void import("../watchlist")
        .then(({ entryToDraft }) => {
          if (unmountedRef.current) return
          const existing = watchlistRef.current.find((row) => row.code === resolved.code)
          openWatchEditor(
            existing
              ? { mode: "edit", draft: entryToDraft(existing) }
              : { mode: "add", draft: resolved.draft },
          )
        })
        .catch((err) => {
          if (!unmountedRef.current) showBanner(errorMessage(err, "加载自选模块失败"), "error")
        })
    },
    [openWatchEditor, showBanner, unmountedRef],
  )

  const saveWatch = useCallback(
    async (draft: WatchDraft) => {
      if (watchSavingRef.current) return
      watchSavingRef.current = true
      setWatchSaving(true)
      setWatchEditorError(null)
      try {
        const { draftToInput, validateWatchDraft } = await import("../watchlist")
        if (unmountedRef.current) return
        const invalid = validateWatchDraft(draft)
        if (invalid) {
          setWatchEditorError(invalid)
          return
        }
        const input = draftToInput(draft)
        const mode = watchEditor?.mode ?? "add"
        const view = await enqueueWatchMutation(() =>
          mode === "edit" ? updateWatchlist(input) : addWatchlist(input),
        )
        if (unmountedRef.current) return
        watchlistRef.current = view.items
        setWatchlist(view.items)
        setWatchEditor(null)
        showBanner(mode === "edit" ? `已更新自选 ${input.name}` : `已加入自选 ${input.name}`, "success")
      } catch (error) {
        if (!unmountedRef.current) setWatchEditorError(errorMessage(error, "保存自选失败"))
      } finally {
        watchSavingRef.current = false
        if (!unmountedRef.current) setWatchSaving(false)
      }
    },
    [enqueueWatchMutation, showBanner, unmountedRef, watchEditor?.mode],
  )

  const removeWatch = useCallback(
    async (code: string) => {
      const normalized = normalizeStockCode(code) || code
      const removedEntry = watchlistRef.current.find((item) => item.code === normalized) ?? null
      const savedQuote = watchQuotesRef.current[normalized]
      try {
        const view = await enqueueWatchMutation(() => removeWatchlist(normalized))
        if (unmountedRef.current) return
        watchlistRef.current = view.items
        setWatchlist(view.items)
        setWatchQuotes((current) => {
          const next = { ...current }
          delete next[normalized]
          return next
        })
        setWatchSelectedCode((cur) => (cur === normalized ? null : cur))
        showBanner(
          removedEntry ? `已移出自选 ${removedEntry.name}` : "已移出自选",
          "success",
          removedEntry
            ? {
                label: "撤销",
                onClick: () => {
                  void enqueueWatchMutation(() => addWatchlist(entryToRestoreInput(removedEntry)))
                    .then((restored) => {
                      if (unmountedRef.current) return
                      watchlistRef.current = restored.items
                      prevWatchCountRef.current = restored.items.length
                      setWatchlist(restored.items)
                      if (savedQuote) {
                        setWatchQuotes((cur) => ({ ...cur, [normalized]: savedQuote }))
                      } else {
                        void refreshWatchQuotes(false, [normalized])
                      }
                      showBanner(`已恢复自选 ${removedEntry.name}`, "success")
                    })
                    .catch((err) => {
                      if (!unmountedRef.current) showBanner(errorMessage(err, "撤销恢复失败"), "error")
                    })
                },
              }
            : undefined,
        )
      } catch (error) {
        if (!unmountedRef.current) showBanner(errorMessage(error, "移出自选失败"), "error")
        throw error
      }
    },
    [enqueueWatchMutation, refreshWatchQuotes, showBanner, unmountedRef],
  )

  const handleBatchAddWatch = useCallback(
    async (items: WatchInput[], prefetchedQuotes?: WatchQuote[]) => {
      const res = await enqueueWatchMutation(() => batchAddWatchlist(items))
      if (!unmountedRef.current) {
        // 先同步 watchlistRef 与计数，避免 grew effect 重复拉取或快返回时 validCodes 丢弃新代码
        watchlistRef.current = res.view.items
        prevWatchCountRef.current = res.view.items.length
        setWatchlist(res.view.items)
        if (res.added > 0) {
          showBanner(`已批量导入 ${res.added} 只自选`, "success")
        }
        const valid = new Set(res.view.items.map((it) => it.code))
        const prefetchedSet = new Set<string>()
        if (prefetchedQuotes && prefetchedQuotes.length > 0) {
          const merged: Record<string, WatchQuote> = {}
          for (const q of prefetchedQuotes) {
            if (valid.has(q.code)) {
              merged[q.code] = q
              prefetchedSet.add(q.code)
            }
          }
          if (Object.keys(merged).length > 0) {
            setWatchQuotes((cur) => {
              const next = { ...cur, ...merged }
              watchQuotesRef.current = next
              return next
            })
          }
        }
        const missingCodes = items
          .map((item) => item.code)
          .filter((code) => valid.has(code) && !prefetchedSet.has(code))
        if (missingCodes.length > 0) void refreshWatchQuotes(false, missingCodes)
      }
      return res
    },
    [enqueueWatchMutation, refreshWatchQuotes, showBanner, unmountedRef],
  )

  const handleBatchRemoveWatch = useCallback(
    async (codes: string[]) => {
      const codeSet = new Set(codes)
      const removedEntries = watchlistRef.current.filter((item) => codeSet.has(item.code))
      const savedQuotes: Record<string, WatchQuote> = {}
      for (const entry of removedEntries) {
        const q = watchQuotesRef.current[entry.code]
        if (q) savedQuotes[entry.code] = q
      }
      try {
        const view = await enqueueWatchMutation(() => batchRemoveWatchlist(codes))
        if (unmountedRef.current) return
        watchlistRef.current = view.items
        setWatchlist(view.items)
        setWatchQuotes((current) => {
          const next = { ...current }
          for (const code of codeSet) delete next[code]
          return next
        })
        setWatchSelectedCode((cur) => (cur && codeSet.has(cur) ? null : cur))
        showBanner(
          `已批量移除 ${codes.length} 只自选`,
          "success",
          removedEntries.length > 0
            ? {
                label: "撤销",
                onClick: () => {
                  const inputs = removedEntries.map(entryToRestoreInput)
                  void enqueueWatchMutation(async () => {
                    let addedTotal = 0
                    let latestItems: WatchEntry[] | null = null
                    let failed = false
                    try {
                      for (let i = 0; i < inputs.length; i += WATCH_QUOTE_BATCH_MAX) {
                        const res = await batchAddWatchlist(inputs.slice(i, i + WATCH_QUOTE_BATCH_MAX))
                        addedTotal += res.added
                        latestItems = res.view.items
                      }
                    } catch (err) {
                      failed = true
                      if (!unmountedRef.current) {
                        const detail = errorMessage(err, "撤销恢复失败")
                        showBanner(
                          addedTotal > 0 ? `${detail}（已恢复 ${addedTotal} 只）` : detail,
                          "error",
                        )
                      }
                    } finally {
                      if (!unmountedRef.current && latestItems) {
                        watchlistRef.current = latestItems
                        prevWatchCountRef.current = latestItems.length
                        setWatchlist(latestItems)
                        const valid = new Set(latestItems.map((it) => it.code))
                        const restoredQuotes: Record<string, WatchQuote> = {}
                        for (const [qCode, q] of Object.entries(savedQuotes)) {
                          if (valid.has(qCode)) restoredQuotes[qCode] = q
                        }
                        if (Object.keys(restoredQuotes).length > 0) {
                          setWatchQuotes((cur) => ({ ...cur, ...restoredQuotes }))
                        }
                        const missingQuoteCodes = removedEntries
                          .filter((entry) => valid.has(entry.code) && !restoredQuotes[entry.code])
                          .map((entry) => entry.code)
                        if (missingQuoteCodes.length > 0) {
                          void refreshWatchQuotes(false, missingQuoteCodes)
                        }
                      }
                    }
                    if (!failed && !unmountedRef.current && latestItems) {
                      showBanner(`已恢复 ${addedTotal} 只自选`, "success")
                    }
                  })
                },
              }
            : undefined,
        )
      } catch (error) {
        if (!unmountedRef.current) showBanner(errorMessage(error, "批量移除失败"), "error")
        throw error
      }
    },
    [enqueueWatchMutation, refreshWatchQuotes, showBanner, unmountedRef],
  )

  const handleBatchGroupWatch = useCallback(
    async (codes: string[], group: string) => {
      try {
        const view = await enqueueWatchMutation(() => batchGroupWatchlist(codes, group))
        if (unmountedRef.current) return
        watchlistRef.current = view.items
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
    [enqueueWatchMutation, showBanner, unmountedRef],
  )

  const handleAddWatch = useCallback(() => {
    void import("../watchlist")
      .then(({ blankDraft }) => {
        if (!unmountedRef.current) openWatchEditor({ mode: "add", draft: blankDraft() })
      })
      .catch((err) => {
        if (!unmountedRef.current) showBanner(errorMessage(err, "加载自选模块失败"), "error")
      })
  }, [openWatchEditor, showBanner, unmountedRef])

  const handleEditWatch = useCallback(
    (entry: WatchEntry) => {
      void import("../watchlist")
        .then(({ entryToDraft }) => {
          if (!unmountedRef.current) openWatchEditor({ mode: "edit", draft: entryToDraft(entry) })
        })
        .catch((err) => {
          if (!unmountedRef.current) showBanner(errorMessage(err, "加载自选模块失败"), "error")
        })
    },
    [openWatchEditor, showBanner, unmountedRef],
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
      watchMutationEpochRef.current += 1
      watchlistRef.current = items
      prevWatchCountRef.current = items.length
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
