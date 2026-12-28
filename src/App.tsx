import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import {
  analyzeStock,
  pickStocks,
  addWatchlist,
  batchAddWatchlist,
  batchGroupWatchlist,
  batchRemoveWatchlist,
  getHistoryDates,
  getHistorySnapshot,
  getWatchlist,
  refreshWatchlistQuotes,
  removeWatchlist,
  updateWatchlist,
  cancelRefresh,
  checkUpdate,
  exportSnapshot,
  getRefreshSnapshot,
  getSettings,
  getSnapshot,
  installUpdate,
  isDeepseekConfigured,
  isTauri,
  onRefreshEvent,
  openReleasePage,
  probeRuntime,
  saveSettings,
  startRefresh,
  writeAppLog,
} from "./api"
import {
  appendAnalyzeHistory,
  appendPickHistory,
  clearAnalyzeHistory,
  clearPickHistory,
  deleteAnalyzeHistory,
  deletePickHistory,
  latestAnalyzeByCode,
  loadAnalyzeHistory,
  loadPickHistory,
  type AiAnalyzeRecord,
  type AiPickRecord,
} from "./aiHistory"
import {
  applyPresetToFilters,
  buildPresetFromState,
  loadCustomPresets,
  saveCustomPresets,
  type FilterPreset,
} from "./filterPresets"
import {
  isAsharesTradingTime,
  loadAutoRefreshAnytime,
  loadAutoRefreshSec,
  saveAutoRefreshAnytime,
  saveAutoRefreshSec,
  type AutoRefreshInterval,
} from "./tradingClock"
import { FeatureErrorBoundary } from "./components/FeatureErrorBoundary"
import { Ladder } from "./components/Ladder"
import { LogPanel } from "./components/LogPanel"
import { RefreshBanner } from "./components/RefreshBanner"
import { Toolbar } from "./components/Toolbar"
import { UpdateBanner } from "./components/UpdateBanner"
import { WorkspaceSidebar } from "./components/WorkspaceSidebar"
import { useIsMobile } from "./hooks/useIsMobile"
import { isMobileApp } from "./platform"
import type { PromptEditorScene } from "./prompt"
import { applyDocumentSeo } from "./seo"
import {
  countMoreFilters,
  daysFromCounts,
  filterAndCountFacets,
  hasActiveFilters,
  normalizeStockCode,
  sortRows,
  topIndustriesFromCounts,
} from "./stock"
import type { ResolvedStockPickWatch } from "./stockPickWatch"
import { errorMessage, readStorage, writeStorage } from "./storage"
import {
  DEFAULT_FILTERS,
  DEFAULT_HIGHLIGHT,
  EMPTY_SNAPSHOT,
  ZT_FILTERS,
  type FilterState,
  type AnalyzeResult,
  type HighlightRule,
  type AppPage,
  type BoardKind,
  type SettingsView,
  type Snapshot,
  type SortKey,
  type StockRow,
  type StockPickRequest,
  type StockPickResult,
  type UpdateCheck,
  type ViewMode,
} from "./types"
import { countWatchAlerts, newestQuoteAt, watchEntryToRow } from "./watchRow"
import type { WatchDraft, WatchEntry, WatchInput, WatchQuote } from "./watchlist"

const AiHistoryModal = lazy(() =>
  import("./components/AiHistoryModal").then((m) => ({ default: m.AiHistoryModal })),
)
const AnalyzeFloat = lazy(() =>
  import("./components/AnalyzeFloat").then((m) => ({ default: m.AnalyzeFloat })),
)
const HistoryBar = lazy(() =>
  import("./components/HistoryBar").then((m) => ({ default: m.HistoryBar })),
)
const MoreFilters = lazy(() =>
  import("./components/MoreFilters").then((m) => ({ default: m.MoreFilters })),
)
const SectorHeatModal = lazy(() =>
  import("./components/SectorHeatModal").then((m) => ({ default: m.SectorHeatModal })),
)
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
)
const StockContextMenu = lazy(() =>
  import("./components/StockContextMenu").then((m) => ({ default: m.StockContextMenu })),
)
const StockDrawer = lazy(() =>
  import("./components/StockDrawer").then((m) => ({ default: m.StockDrawer })),
)
const StockPickModal = lazy(() =>
  import("./components/StockPickModal").then((m) => ({ default: m.StockPickModal })),
)
const WatchlistEditor = lazy(() =>
  import("./components/WatchlistEditor").then((m) => ({ default: m.WatchlistEditor })),
)
const WatchlistPage = lazy(() =>
  import("./components/WatchlistPage").then((m) => ({ default: m.WatchlistPage })),
)

type BannerState = {
  text: string
  tone: "busy" | "success" | "error" | null
  reason?: "missing-deepseek-key"
}

const THEME_KEY = "gp_theme_pref"
const SIDEBAR_KEY = "gp_sidebar_open"
const SKIP_VERSION_KEY = "gp_skip_version"
const UPDATE_CHECKED_KEY = "gp_update_checked_at"
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000
const WATCH_QUOTE_COOLDOWN_MS = 15_000
const WIDE_SPLIT_MIN_WIDTH = 1180

function preferredTheme(): "dark" | "light" {
  const saved = readStorage(THEME_KEY)
  if (saved === "light" || saved === "dark") return saved
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"
}

function safeLog(level: string, source: string, message: string): void {
  void writeAppLog(level, source, message).catch(() => undefined)
}

function isSameSnapshot(a: Snapshot | undefined, b: Snapshot): boolean {
  if (!a) return false
  if (a.updatedAt !== b.updatedAt || a.quoteAt !== b.quoteAt || a.count !== b.count) return false
  if (a.rows.length !== b.rows.length) return false
  if (a.rows.length === 0) return true
  const aFirst = a.rows[0]
  const bFirst = b.rows[0]
  const aLast = a.rows[a.rows.length - 1]
  const bLast = b.rows[b.rows.length - 1]
  return (
    aFirst["股票代码"] === bFirst["股票代码"] &&
    aFirst["现价"] === bFirst["现价"] &&
    aLast["股票代码"] === bLast["股票代码"] &&
    aLast["现价"] === bLast["现价"]
  )
}

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(preferredTheme)
  const [page, setPage] = useState<AppPage>("lxsz")
  const [board, setBoard] = useState<BoardKind>("lxsz")
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT)
  const [snapshotBoard, setSnapshotBoard] = useState<BoardKind>("lxsz")
  const [snapshotLoading, setSnapshotLoading] = useState<boolean>(true)
  const snapshotCacheRef = useRef<Partial<Record<BoardKind, Snapshot>>>({})
  const snapshotLoadId = useRef(0)
  const [lxszFilters, setLxszFilters] = useState<FilterState>(DEFAULT_FILTERS)
  const [ztFilters, setZtFilters] = useState<FilterState>(ZT_FILTERS)
  const [jjztFilters, setJjztFilters] = useState<FilterState>(ZT_FILTERS)
  const filters = board === "zt" ? ztFilters : board === "jjzt" ? jjztFilters : lxszFilters
  const defaultFiltersForBoard = board === "lxsz" ? DEFAULT_FILTERS : ZT_FILTERS
  const setFilters =
    board === "zt" ? setZtFilters : board === "jjzt" ? setJjztFilters : setLxszFilters
  const [rule, setRule] = useState<HighlightRule>(DEFAULT_HIGHLIGHT)
  const isMobile = useIsMobile()
  const [isWideSplit, setIsWideSplit] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= WIDE_SPLIT_MIN_WIDTH : true,
  )
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    if (typeof window !== "undefined" && window.innerWidth < 960) return false
    const saved = readStorage(SIDEBAR_KEY)
    if (saved !== null) return saved === "true"
    return true
  })
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false)
  const [sectorHeatOpen, setSectorHeatOpen] = useState(false)
  const [customPresets, setCustomPresets] = useState<FilterPreset[]>(() => loadCustomPresets())
  const [historyDates, setHistoryDates] = useState<string[]>([])
  const [historyDate, setHistoryDate] = useState<string | null>(null)
  const [historySnapshot, setHistorySnapshot] = useState<Snapshot | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const historyReqId = useRef(0)
  const historyDateRef = useRef<string | null>(null)
  historyDateRef.current = historyDate
  const [analyzeHistory, setAnalyzeHistory] = useState<AiAnalyzeRecord[]>(() => loadAnalyzeHistory())
  const [pickHistory, setPickHistory] = useState<AiPickRecord[]>(() => loadPickHistory())
  const [aiHistoryOpen, setAiHistoryOpen] = useState(false)
  const [aiHistoryKeyword, setAiHistoryKeyword] = useState("")
  const [autoRefreshSec, setAutoRefreshSec] = useState<AutoRefreshInterval>(() => loadAutoRefreshSec())
  const [autoRefreshAnytime, setAutoRefreshAnytime] = useState<boolean>(() => loadAutoRefreshAnytime())
  const [autoRefreshDueAt, setAutoRefreshDueAt] = useState<number | null>(() => {
    const sec = loadAutoRefreshSec()
    return sec > 0 ? Date.now() + sec * 1000 : null
  })
  const [tradingNow, setTradingNow] = useState<boolean>(() => isAsharesTradingTime())
  const autoRefreshDueAtRef = useRef<number | null>(autoRefreshDueAt)
  autoRefreshDueAtRef.current = autoRefreshDueAt
  const autoRefreshAnytimeRef = useRef(autoRefreshAnytime)
  autoRefreshAnytimeRef.current = autoRefreshAnytime

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia(`(min-width: ${WIDE_SPLIT_MIN_WIDTH}px)`)
    const sync = () => setIsWideSplit(mq.matches)
    sync()
    mq.addEventListener("change", sync)
    return () => mq.removeEventListener("change", sync)
  }, [])

  useEffect(() => {
    if (typeof window === "undefined" || window.innerWidth >= 960) {
      writeStorage(SIDEBAR_KEY, String(sidebarOpen))
    }
  }, [sidebarOpen])

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia("(max-width: 960px)")
    const onNarrow = () => {
      if (mq.matches) setSidebarOpen(false)
    }
    mq.addEventListener("change", onNarrow)
    return () => mq.removeEventListener("change", onNarrow)
  }, [])

  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev)
  }, [])

  const handleCloseSidebarMobile = useCallback(() => {
    setSidebarOpen(false)
  }, [])

  const activeMoreCount = useMemo(() => countMoreFilters(filters), [filters])
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const hasDeepseekKey = isDeepseekConfigured(settings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<"crawl" | "deepseek" | "about">("crawl")
  const [settingsPromptScene, setSettingsPromptScene] = useState<PromptEditorScene>("lxsz")
  const [settingsSaving, setSettingsSaving] = useState(false)
  const [update, setUpdate] = useState<UpdateCheck | null>(null)
  const [updateNotice, setUpdateNotice] = useState(false)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateInstalling, setUpdateInstalling] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [banner, setBanner] = useState<BannerState>({
    text: "",
    tone: null,
  })
  const [selectedCode, setSelectedCode] = useState<string | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; item: StockRow } | null>(null)
  const [analyzeOpen, setAnalyzeOpen] = useState(false)
  const [analyzeLoading, setAnalyzeLoading] = useState(false)
  const [analyzeError, setAnalyzeError] = useState<string | null>(null)
  const [analyzeResult, setAnalyzeResult] = useState<AnalyzeResult | null>(null)
  const [analyzeTitle, setAnalyzeTitle] = useState("")
  const [analyzeBoard, setAnalyzeBoard] = useState<BoardKind>("lxsz")
  const analyzeTarget = useRef<{ item: StockRow; scene: BoardKind } | null>(null)
  const analyzeReqId = useRef(0)
  const analyzeAbortRef = useRef<AbortController | null>(null)
  const [pickOpen, setPickOpen] = useState(false)
  const [pickLoading, setPickLoading] = useState(false)
  const [pickError, setPickError] = useState<string | null>(null)
  const [pickResult, setPickResult] = useState<StockPickResult | null>(null)
  const [pickSource, setPickSource] = useState<StockPickRequest | null>(null)
  const pickBusy = useRef(false)
  const pickReqId = useRef(0)
  const pickAbortRef = useRef<AbortController | null>(null)
  const keywordRef = useRef<HTMLInputElement>(null)
  const activeSession = useRef(0)
  const refreshingBoardRef = useRef<BoardKind>("lxsz")
  const unmountedRef = useRef(false)
  const bannerTimer = useRef<number | null>(null)
  const boardRef = useRef(board)
  boardRef.current = board
  const pageRef = useRef(page)
  pageRef.current = page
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
  const quoteBusy = useRef(false)
  const pendingQuoteRefreshRef = useRef(false)
  const lastWatchQuoteRefreshAtRef = useRef(0)
  const prevWatchPageRef = useRef(false)
  const prevWatchCountRef = useRef(0)
  const watchlistRef = useRef(watchlist)
  watchlistRef.current = watchlist
  const watchQuotesRef = useRef(watchQuotes)
  watchQuotesRef.current = watchQuotes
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
  const latestAiByCode = useMemo(() => latestAnalyzeByCode(analyzeHistory), [analyzeHistory])
  const refreshingRef = useRef(refreshing)
  refreshingRef.current = refreshing
  const quoteRefreshingRef = useRef(quoteRefreshing)
  quoteRefreshingRef.current = quoteRefreshing
  const activeSnapshot =
    board !== "jjzt" && historyDate && historySnapshot ? historySnapshot : snapshot

  const deferredKeyword = useDeferredValue(filters.keyword)

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      if (bannerTimer.current != null) window.clearTimeout(bannerTimer.current)
    }
  }, [])

  // 拆分过滤与排序：viewMode / sort 变更不再重跑整表过滤与分面统计；搜索输入走 useDeferredValue 保持流畅
  const filterCriteriaKey = useMemo(
    () => ({
      keyword: deferredKeyword,
      industry: filters.industry,
      pctRange: filters.pctRange,
      turnoverRange: filters.turnoverRange,
      volumeRatioMin: filters.volumeRatioMin,
      volumeRatioMax: filters.volumeRatioMax,
      pctTotalMin: filters.pctTotalMin,
      pctTotalMax: filters.pctTotalMax,
      todayPctMin: filters.todayPctMin,
      todayPctMax: filters.todayPctMax,
      priceRange: filters.priceRange,
      priceMin: filters.priceMin,
      priceMax: filters.priceMax,
      turnTotalMin: filters.turnTotalMin,
      turnTotalMax: filters.turnTotalMax,
      retailRange: filters.retailRange,
      retailMin: filters.retailMin,
      retailMax: filters.retailMax,
      minDays: filters.minDays,
      exactDay: filters.exactDay,
      excludeSt: filters.excludeSt,
      onlyHighlight: filters.onlyHighlight,
      nearDayHigh: filters.nearDayHigh,
    }),
    [
      deferredKeyword,
      filters.industry,
      filters.pctRange,
      filters.turnoverRange,
      filters.volumeRatioMin,
      filters.volumeRatioMax,
      filters.pctTotalMin,
      filters.pctTotalMax,
      filters.todayPctMin,
      filters.todayPctMax,
      filters.priceRange,
      filters.priceMin,
      filters.priceMax,
      filters.turnTotalMin,
      filters.turnTotalMax,
      filters.retailRange,
      filters.retailMin,
      filters.retailMax,
      filters.minDays,
      filters.exactDay,
      filters.excludeSt,
      filters.onlyHighlight,
      filters.nearDayHigh,
    ],
  )

  const faceted = useMemo(
    () => filterAndCountFacets(activeSnapshot.rows, filterCriteriaKey, rule, sidebarOpen),
    [activeSnapshot.rows, filterCriteriaKey, rule, sidebarOpen],
  )
  const filtered = useMemo(
    () => sortRows(faceted.filtered, filters.sort),
    [faceted.filtered, filters.sort],
  )
  const days = useMemo(
    () => (sidebarOpen ? daysFromCounts(faceted.dayCounts, filters.exactDay) : []),
    [sidebarOpen, faceted.dayCounts, filters.exactDay],
  )
  const industries = useMemo(
    () => (sidebarOpen ? topIndustriesFromCounts(faceted.industryCounts, 12, filters.industry) : []),
    [sidebarOpen, faceted.industryCounts, filters.industry],
  )
  const rowByCode = useMemo(() => {
    const map = new Map<string, StockRow>()
    for (let i = 0; i < activeSnapshot.rows.length; i += 1) {
      map.set(activeSnapshot.rows[i]["股票代码"], activeSnapshot.rows[i])
    }
    return map
  }, [activeSnapshot.rows])
  const selected = useMemo(
    () => (selectedCode ? rowByCode.get(selectedCode) ?? null : null),
    [rowByCode, selectedCode],
  )
  const watchSelectedEntry = useMemo(
    () => (watchSelectedCode ? watchByCode.get(watchSelectedCode) ?? null : null),
    [watchByCode, watchSelectedCode],
  )
  const watchSelected = useMemo(
    () => (watchSelectedEntry ? watchEntryToRow(watchSelectedEntry, watchQuotes[watchSelectedEntry.code]) : null),
    [watchSelectedEntry, watchQuotes],
  )
  const drawerItem = page === "watch" ? watchSelected : selected
  const drawerCode = normalizeStockCode(drawerItem?.["股票代码"])
  const drawerWatch = useMemo(
    () => (drawerCode ? watchByCode.get(drawerCode) ?? null : null),
    [watchByCode, drawerCode],
  )
  const quoteUpdatedAt = useMemo(() => newestQuoteAt(Object.values(watchQuotes)), [watchQuotes])
  const filtersActive = useMemo(
    () => hasActiveFilters(filters, defaultFiltersForBoard),
    [filters, defaultFiltersForBoard],
  )

  const showBanner = useCallback((text: string, tone: BannerState["tone"], reason?: BannerState["reason"]) => {
    if (bannerTimer.current != null) window.clearTimeout(bannerTimer.current)
    setBanner((prev) =>
      prev.text === text && prev.tone === tone && prev.reason === reason
        ? prev
        : { text, tone, reason },
    )
    if (tone === "success") {
      bannerTimer.current = window.setTimeout(() => setBanner({ text: "", tone: null }), 1800)
    }
  }, [])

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

  const refreshWatchQuotes = useCallback(async (notify = false, targetCodes?: string[]) => {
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
  }, [showBanner])

  const lookupWatchQuote = useCallback(async (code: string) => {
    const rows = await refreshWatchlistQuotes([code])
    return rows.find((row) => row.code === code) ?? null
  }, [])

  useEffect(() => {
    if (!hasDeepseekKey) return
    setBanner((current) =>
      current.reason === "missing-deepseek-key" ? { text: "", tone: null } : current,
    )
  }, [hasDeepseekKey])

  const loadSnapshot = useCallback(async (kind: BoardKind) => {
    const requestId = ++snapshotLoadId.current
    try {
      const data = await getSnapshot(kind)
      const normalized: Snapshot = {
        rows: data.rows ?? [],
        updatedAt: data.updatedAt ?? null,
        count: data.count ?? data.rows?.length ?? 0,
        maxDays: data.maxDays ?? 0,
        quoteAt: data.quoteAt ?? null,
        industries: data.industries ?? [],
      }
      const prev = snapshotCacheRef.current[kind]
      const effective = isSameSnapshot(prev, normalized) ? prev! : normalized
      snapshotCacheRef.current[kind] = effective
      if (unmountedRef.current || requestId !== snapshotLoadId.current || boardRef.current !== kind) {
        return effective
      }
      setSnapshotBoard(kind)
      setSnapshot((cur) => (cur === effective ? cur : effective))
      setSnapshotLoading(false)
      return effective
    } catch (err) {
      if (!unmountedRef.current && requestId === snapshotLoadId.current && boardRef.current === kind) {
        setSnapshotLoading(false)
      }
      throw err
    }
  }, [])

  const loadSettings = useCallback(async () => {
    const view = await getSettings().catch(() => probeRuntime())
    setSettings(view)
    safeLog("info", "ui", `内置抓取引擎已就绪  v${view.version}  cache=${view.cachePath}`)
    return view
  }, [])

  const runUpdateCheck = useCallback(async (force: boolean, quiet: boolean) => {
    setUpdateChecking(true)
    if (!quiet) setUpdateError(null)
    try {
      const info = await checkUpdate(force)
      setUpdate(info)
      writeStorage(UPDATE_CHECKED_KEY, String(Date.now()))
      const skipped = readStorage(SKIP_VERSION_KEY)
      if (info.available && info.latestVersion !== skipped) {
        setUpdateNotice(true)
      } else if (!info.available) {
        setUpdateNotice(false)
      }
      if (!quiet) {
        safeLog(
          "info",
          "ui",
          info.available
            ? `发现新版本 ${info.latestVersion}（当前 ${info.currentVersion}）`
            : `已是最新版本 ${info.currentVersion}`,
        )
      }
      return info
    } catch (e) {
      const message = errorMessage(e, "检查更新失败")
      if (!quiet) setUpdateError(message)
      safeLog("warn", "ui", `检查更新失败: ${message}`)
      return null
    } finally {
      setUpdateChecking(false)
    }
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "light" ? "#f7f6f2" : "#0b0f17")
    writeStorage(THEME_KEY, theme)
  }, [theme])

  useEffect(() => {
    applyDocumentSeo(page)
  }, [page])

  useEffect(() => {
    const onWatch = page === "watch"
    const justEntered = onWatch && !prevWatchPageRef.current
    const grew = onWatch && watchlist.length > prevWatchCountRef.current
    prevWatchPageRef.current = onWatch
    prevWatchCountRef.current = watchlist.length
    if (!watchLoaded || watchlist.length === 0) return
    // 跨页盯盘：首次加载完自选池后静默拉一次现价，确保非自选页也能及时亮起价格提醒角标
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

  useEffect(() => {
    let cancelled = false
    let updateTimer: number | null = null
    // 首屏三路并发拉取：榜单快照不等设置就绪即渲染，更新检查延后 1.5s 让出主线程
    const settingsTask = loadSettings()
    const snapshotTask = loadSnapshot("lxsz")
    void loadWatchlist()
    Promise.all([settingsTask, snapshotTask])
      .then(() => {
        if (cancelled) return
        const last = Number(readStorage(UPDATE_CHECKED_KEY) || 0)
        const stale = !last || Date.now() - last > UPDATE_CHECK_EVERY_MS
        if (!stale) return
        updateTimer = window.setTimeout(() => {
          updateTimer = null
          if (!cancelled) void runUpdateCheck(false, true)
        }, 1500)
      })
      .catch((e) => {
        if (!cancelled) setBootError(errorMessage(e, "应用初始化失败"))
      })
    return () => {
      cancelled = true
      if (updateTimer != null) window.clearTimeout(updateTimer)
    }
  }, [loadSettings, loadSnapshot, loadWatchlist, runUpdateCheck])

  useEffect(() => {
    let disposed = false
    const unlisten = onRefreshEvent(async (event) => {
      if (disposed || unmountedRef.current) return
      if (event.sessionId) {
        if (event.sessionId < activeSession.current) return
        activeSession.current = event.sessionId
      }
      const targetBoard = event.board ?? refreshingBoardRef.current
      if (event.phase === "running") {
        setRefreshing(true)
        showBanner(event.progress || "正在刷新…", "busy")
      } else if (event.phase === "done") {
        try {
          if (boardRef.current === targetBoard) {
            const data = await loadSnapshot(targetBoard)
            if (disposed || unmountedRef.current) return
            showBanner(event.progress || `已更新 ${data.count} 只`, "success")
          } else {
            delete snapshotCacheRef.current[targetBoard]
            showBanner(event.progress || "后台刷新已完成", "success")
          }
        } catch (err) {
          if (!disposed && !unmountedRef.current) {
            showBanner(errorMessage(err, "读取最新快照失败"), "error")
          }
        } finally {
          if (!disposed && !unmountedRef.current) setRefreshing(false)
        }
      } else if (event.phase === "error") {
        setRefreshing(false)
        showBanner(event.error || "刷新失败", "error")
      } else if (event.phase === "cancelled") {
        setRefreshing(false)
        showBanner("已取消", "error")
      }
    })
    return () => {
      disposed = true
      unlisten.then((fn) => fn()).catch(() => undefined)
    }
  }, [loadSnapshot, showBanner])

  const pollUntilSettled = useCallback(async (targetBoard: BoardKind) => {
    try {
      const started = await getRefreshSnapshot()
      let trackedSession = started.sessionId
      activeSession.current = trackedSession
      const deadline = Date.now() + 180000
      let transientErrors = 0
      while (Date.now() < deadline && !unmountedRef.current) {
        let status
        try {
          status = await getRefreshSnapshot()
          transientErrors = 0
        } catch (err) {
          transientErrors += 1
          if (transientErrors >= 4) throw err
          await new Promise((r) => setTimeout(r, 800))
          continue
        }
        if (unmountedRef.current) return
        if (status.sessionId > trackedSession) {
          trackedSession = status.sessionId
          activeSession.current = trackedSession
        } else if (status.sessionId < trackedSession) {
          return
        }
        const resolvedBoard = status.board ?? targetBoard
        if (status.progress) showBanner(status.progress, "busy")
        if (status.phase === "done") {
          if (boardRef.current === resolvedBoard) {
            const data = await loadSnapshot(resolvedBoard)
            if (!unmountedRef.current) {
              showBanner(status.progress || `已更新 ${data.count} 只`, "success")
            }
          } else {
            delete snapshotCacheRef.current[resolvedBoard]
            showBanner(status.progress || "后台刷新已完成", "success")
          }
          return
        }
        if (status.phase === "error") {
          showBanner(status.error || "刷新失败", "error")
          return
        }
        if (status.phase === "cancelled") {
          showBanner("已取消", "error")
          return
        }
        await new Promise((r) => setTimeout(r, 500))
      }
      if (!unmountedRef.current) {
        showBanner("刷新超时，请稍后重试", "error")
      }
    } finally {
      if (!unmountedRef.current) setRefreshing(false)
    }
  }, [loadSnapshot, showBanner])

  const handleRefresh = useCallback(async () => {
    if (pageRef.current === "watch") {
      await refreshWatchQuotes(true)
      return
    }
    if (refreshing) return
    if (historyDateRef.current) {
      setHistoryDate(null)
      setHistorySnapshot(null)
    }
    const currentBoard = boardRef.current
    refreshingBoardRef.current = currentBoard
    setRefreshing(true)
    showBanner(
      currentBoard === "jjzt"
        ? "正在抓取昨日涨停今红…"
        : currentBoard === "zt"
          ? "正在计算涨停天梯…"
          : "正在计算连涨天梯…",
      "busy",
    )
    try {
      await startRefresh(currentBoard)
      if (!isTauri()) await pollUntilSettled(currentBoard)
    } catch (e) {
      const message = errorMessage(e, "刷新失败")
      setRefreshing(false)
      showBanner(message, "error")
      safeLog("error", "ui", `刷新失败: ${message}`)
    }
  }, [refreshing, refreshWatchQuotes, showBanner, pollUntilSettled])

  const handleRefreshRef = useRef(handleRefresh)
  handleRefreshRef.current = handleRefresh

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
    const timer = window.setInterval(() => {
      const isTrading = syncTrading()
      if (typeof document !== "undefined" && document.hidden) return
      if (pageRef.current !== "watch" && historyDateRef.current != null) return
      if (refreshingRef.current || quoteRefreshingRef.current) return
      if (!autoRefreshAnytimeRef.current && !isTrading) return
      const due = autoRefreshDueAtRef.current
      if (due != null && Date.now() >= due) {
        const renewed = Date.now() + autoRefreshSec * 1000
        autoRefreshDueAtRef.current = renewed
        setAutoRefreshDueAt(renewed)
        void handleRefreshRef.current()
        // 自动刷新同步检查带提醒的自选标的现价
        if (
          pageRef.current !== "watch" &&
          watchlistRef.current.some((item) => item.targetPrice != null || item.stopPrice != null)
        ) {
          void refreshWatchQuotes(false)
        }
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [autoRefreshSec, refreshWatchQuotes])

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

  const keyStateRef = useRef({
    page,
    menu,
    watchEditor,
    watchSaving,
    moreFiltersOpen,
    sectorHeatOpen,
    aiHistoryOpen,
    settingsOpen,
    settingsSaving,
    pickOpen,
    analyzeOpen,
    sidebarOpen,
    selectedCode,
    watchSelectedCode,
    filtered,
    setFilters,
    handleRefresh,
  })
  keyStateRef.current = {
    page,
    menu,
    watchEditor,
    watchSaving,
    moreFiltersOpen,
    sectorHeatOpen,
    aiHistoryOpen,
    settingsOpen,
    settingsSaving,
    pickOpen,
    analyzeOpen,
    sidebarOpen,
    selectedCode,
    watchSelectedCode,
    filtered,
    setFilters,
    handleRefresh,
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = keyStateRef.current
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const typing =
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        Boolean(target?.isContentEditable)
      if (e.key === "Escape") {
        // 按栈顶优先级逐层关闭，避免误关底层抽屉/浮窗
        if (s.menu) {
          setMenu(null)
        } else if (s.watchEditor) {
          if (!s.watchSaving) setWatchEditor(null)
        } else if (s.sectorHeatOpen) {
          setSectorHeatOpen(false)
        } else if (s.aiHistoryOpen) {
          setAiHistoryOpen(false)
        } else if (s.moreFiltersOpen) {
          setMoreFiltersOpen(false)
        } else if (s.settingsOpen) {
          if (!s.settingsSaving) setSettingsOpen(false)
        } else if (s.pickOpen) {
          setPickOpen(false)
        } else if (s.analyzeOpen) {
          analyzeReqId.current += 1
          analyzeAbortRef.current?.abort()
          analyzeAbortRef.current = null
          setAnalyzeLoading(false)
          setAnalyzeOpen(false)
        } else if (s.selectedCode || s.watchSelectedCode) {
          setSelectedCode(null)
          setWatchSelectedCode(null)
        } else if (s.sidebarOpen && typeof window !== "undefined" && window.innerWidth <= 960) {
          setSidebarOpen(false)
        }
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return
      const hasModal =
        s.settingsOpen ||
        s.moreFiltersOpen ||
        s.sectorHeatOpen ||
        s.aiHistoryOpen ||
        s.pickOpen ||
        s.watchEditor != null
      if (hasModal) return
      if (e.key === "/") {
        e.preventDefault()
        keywordRef.current?.focus()
        keywordRef.current?.select()
      } else if (s.page !== "watch" && e.key === "[") {
        e.preventDefault()
        setSidebarOpen((cur) => !cur)
      } else if (
        s.page !== "watch" &&
        (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k") &&
        s.filtered.length > 0
      ) {
        e.preventDefault()
        const step = e.key === "ArrowDown" || e.key === "j" ? 1 : -1
        const idx = s.selectedCode
          ? s.filtered.findIndex((row) => row["股票代码"] === s.selectedCode)
          : -1
        const nextIdx =
          idx < 0
            ? step > 0
              ? 0
              : s.filtered.length - 1
            : Math.max(0, Math.min(s.filtered.length - 1, idx + step))
        const nextCode = s.filtered[nextIdx]?.["股票代码"]
        if (nextCode) {
          setSelectedCode(nextCode)
          window.requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>(`[data-stock-code="${nextCode}"]`)
              ?.scrollIntoView({ block: "nearest" })
          })
        }
      } else if (s.page !== "watch" && e.key === "1") {
        s.setFilters((cur) => ({ ...cur, viewMode: "cards" }))
      } else if (s.page !== "watch" && e.key === "2") {
        s.setFilters((cur) => ({ ...cur, viewMode: "list" }))
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault()
        void s.handleRefresh()
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault()
        setTheme((cur) => (cur === "dark" ? "light" : "dark"))
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault()
        setSettingsTab("crawl")
        setSettingsOpen(true)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const loadHistoryDate = useCallback(
    async (targetBoard: BoardKind, date: string) => {
      if (targetBoard === "jjzt") return
      const reqId = ++historyReqId.current
      setHistoryLoading(true)
      try {
        const snap = await getHistorySnapshot(targetBoard, date)
        if (unmountedRef.current || reqId !== historyReqId.current) return
        setHistoryDate(date)
        setHistorySnapshot({
          rows: snap.rows ?? [],
          updatedAt: snap.updatedAt ?? date,
          count: snap.count ?? snap.rows?.length ?? 0,
          maxDays: snap.maxDays ?? 0,
          quoteAt: snap.quoteAt ?? date,
          industries: snap.industries ?? [],
        })
        setSelectedCode(null)
      } catch (err) {
        if (!unmountedRef.current) {
          showBanner(errorMessage(err, "加载历史交易日快照失败"), "error")
        }
      } finally {
        if (!unmountedRef.current && reqId === historyReqId.current) {
          setHistoryLoading(false)
        }
      }
    },
    [showBanner],
  )

  const handleToggleHistory = useCallback(() => {
    if (boardRef.current === "jjzt") return
    if (historyDateRef.current) {
      setHistoryDate(null)
      setHistorySnapshot(null)
      return
    }
    setHistoryLoading(true)
    void getHistoryDates()
      .then((dates) => {
        if (unmountedRef.current) return
        setHistoryDates(dates)
        if (dates.length === 0) {
          setHistoryLoading(false)
          showBanner("本机尚未累积历史交易日数据，先刷新一次行情后即可回溯", "error")
          return
        }
        const initialDate = dates.length >= 2 ? dates[1] : dates[0]
        void loadHistoryDate(boardRef.current, initialDate)
      })
      .catch((err) => {
        if (!unmountedRef.current) {
          setHistoryLoading(false)
          showBanner(errorMessage(err, "获取历史交易日列表失败"), "error")
        }
      })
  }, [loadHistoryDate, showBanner])

  const handleExitHistory = useCallback(() => {
    historyReqId.current += 1
    setHistoryDate(null)
    setHistorySnapshot(null)
    setHistoryLoading(false)
  }, [])

  const handleChangeHistoryDate = useCallback(
    (date: string) => {
      void loadHistoryDate(boardRef.current, date)
    },
    [loadHistoryDate],
  )

  const openPage = useCallback((next: AppPage) => {
    if (next === pageRef.current) return
    setPage(next)
    setSelectedCode(null)
    setWatchSelectedCode(null)
    setMenu(null)
    setMoreFiltersOpen(false)
    if (next === "watch") {
      return
    }
    if (next === boardRef.current) return
    boardRef.current = next
    setBoard(next)
    if (next === "jjzt") {
      setHistoryDate(null)
      setHistorySnapshot(null)
    } else if (historyDateRef.current) {
      void loadHistoryDate(next, historyDateRef.current)
    }
    const cached = snapshotCacheRef.current[next]
    if (cached) {
      setSnapshotBoard(next)
      setSnapshot(cached)
      setSnapshotLoading(false)
    } else {
      setSnapshot(EMPTY_SNAPSHOT)
      setSnapshotLoading(true)
    }
    void loadSnapshot(next).catch((error) => showBanner(errorMessage(error, "加载快照失败"), "error"))
  }, [loadHistoryDate, loadSnapshot, showBanner])

  const openWatchEditor = useCallback((next: { mode: "add" | "edit"; draft: WatchDraft }) => {
    setWatchEditorError(null)
    setWatchEditorSession((value) => value + 1)
    setWatchEditor(next)
    setMenu(null)
  }, [])

  const openWatchFromStock = useCallback((item: StockRow) => {
    const code = normalizeStockCode(item["股票代码"])
    void import("./watchlist").then(({ draftFromStock, entryToDraft, isWatchCode }) => {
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
  }, [openWatchEditor, showBanner])

  const openWatchFromPick = useCallback(
    (resolved: ResolvedStockPickWatch) => {
      void import("./watchlist").then(({ entryToDraft }) => {
        if (unmountedRef.current) return
        const existing = watchlistRef.current.find((row) => row.code === resolved.code)
        openWatchEditor(
          existing
            ? { mode: "edit", draft: entryToDraft(existing) }
            : { mode: "add", draft: resolved.draft },
        )
      })
    },
    [openWatchEditor],
  )

  async function saveWatch(draft: WatchDraft) {
    const { draftToInput, validateWatchDraft } = await import("./watchlist")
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
  }

  const removeWatch = useCallback(async (code: string) => {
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
  }, [showBanner])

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
    [refreshWatchQuotes, showBanner],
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
    [showBanner],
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
    [showBanner],
  )

  const handleApplyPreset = useCallback(
    (preset: FilterPreset) => {
      const base = boardRef.current === "lxsz" ? DEFAULT_FILTERS : ZT_FILTERS
      setFilters((cur) => applyPresetToFilters(preset, cur, base))
      if (preset.rule) {
        setRule({ ...DEFAULT_HIGHLIGHT, ...preset.rule })
      }
      showBanner(`已应用策略「${preset.name}」`, "success")
    },
    [setFilters, showBanner],
  )

  const handleSavePreset = useCallback(
    (name: string) => {
      const preset = buildPresetFromState(name, filters, rule)
      setCustomPresets((prev) => {
        const next = [preset, ...prev.filter((item) => item.name !== preset.name)]
        saveCustomPresets(next)
        return next
      })
      showBanner(`已保存策略「${preset.name}」`, "success")
    },
    [filters, rule, showBanner],
  )

  const handleDeletePreset = useCallback(
    (id: string) => {
      setCustomPresets((prev) => {
        const next = prev.filter((item) => item.id !== id)
        saveCustomPresets(next)
        return next
      })
    },
    [],
  )

  const handleOpenSectorHeat = useCallback(() => {
    setSectorHeatOpen(true)
  }, [])

  const handleOpenAiHistory = useCallback((initialCode = "") => {
    setAiHistoryKeyword(initialCode)
    setAiHistoryOpen(true)
  }, [])

  const handleOpenAiHistoryBlank = useCallback(() => {
    handleOpenAiHistory("")
  }, [handleOpenAiHistory])

  const handleReopenAnalyzeRecord = useCallback((rec: AiAnalyzeRecord) => {
    analyzeTarget.current = null
    setAnalyzeBoard(rec.scene)
    setAnalyzeTitle(`${rec.name} ${rec.code}`.trim())
    setAnalyzeError(null)
    setAnalyzeLoading(false)
    setAnalyzeResult({
      code: rec.code,
      name: rec.name,
      analysis: rec.analysis,
      model: rec.model,
      score: rec.score,
      scoreLabel: rec.scoreLabel || null,
      scoreReason: rec.scoreReason || null,
    })
    setAnalyzeOpen(true)
  }, [])

  const handleReopenPickRecord = useCallback((rec: AiPickRecord) => {
    setPickError(null)
    setPickLoading(false)
    setPickSource({
      rows: rec.result.picks.map((pick) => ({
        股票代码: pick.code,
        股票简称: pick.name,
      })),
      scene: rec.result.scene,
      quoteAt: null,
      updatedAt: rec.createdAt,
    })
    setPickResult(rec.result)
    setPickOpen(true)
  }, [])

  const handleCancel = useCallback(() => {
    void cancelRefresh().catch((e) => {
      safeLog("error", "ui", `取消失败: ${errorMessage(e, "取消失败")}`)
    })
  }, [])

  async function handleExport(format: "html" | "csv" | "json") {
    if (pageRef.current === "watch") {
      showBanner("请先回到榜单再导出", "error")
      return
    }
    try {
      const { downloadText, rowsToCsv, rowsToJson, timestampName } = await import("./files")
      const currentBoard = boardRef.current
      const mobile = isMobileApp(isTauri())
      if (!mobile && format === "csv") {
        downloadText(timestampName("csv", currentBoard), rowsToCsv(activeSnapshot.rows), "text/csv;charset=utf-8")
        safeLog("info", "ui", `已导出 CSV ${activeSnapshot.count} 只`)
        showBanner(`已导出 ${activeSnapshot.count} 只`, "success")
        return
      }
      if (!mobile && format === "json") {
        downloadText(timestampName("json", currentBoard), rowsToJson(activeSnapshot.rows), "application/json;charset=utf-8")
        safeLog("info", "ui", `已导出 JSON ${activeSnapshot.count} 只`)
        showBanner(`已导出 ${activeSnapshot.count} 只`, "success")
        return
      }
      let path: string | null = timestampName(format, currentBoard)
      if (isTauri() && !mobile && format === "html") {
        const { save } = await import("@tauri-apps/plugin-dialog")
        const selectedPath = await save({
          defaultPath: timestampName("html", currentBoard),
          filters: [{ name: "HTML", extensions: ["html"] }],
        })
        path = typeof selectedPath === "string" ? selectedPath : null
      } else if (!isTauri() && format === "html") {
        path = window.prompt("HTML 导出文件名", path)
      }
      if (!path) return
      const result = await exportSnapshot(format, path, currentBoard, historyDateRef.current)
      if (mobile && isTauri()) {
        try {
          const { openPath } = await import("@tauri-apps/plugin-opener")
          await openPath(result.path)
        } catch {
          // 无系统文件应用时只提示路径
        }
      }
      safeLog("info", "ui", `已导出 ${format.toUpperCase()} ${result.count} 只 → ${result.path}`)
      showBanner(`已导出 ${result.count} 只`, "success")
    } catch (e) {
      const message = errorMessage(e, "导出失败")
      showBanner(message, "error")
      safeLog("error", "ui", `导出失败: ${message}`)
    }
  }

  const openAbout = useCallback(() => {
    setSettingsTab("about")
    setSettingsOpen(true)
  }, [])

  const openCrawlSettings = useCallback(() => {
    setSettingsTab("crawl")
    setSettingsOpen(true)
  }, [])

  const openDeepseekSettings = useCallback(() => {
    setSettingsTab("deepseek")
    setSettingsPromptScene(pageRef.current === "watch" ? "lxsz" : boardRef.current)
    setSettingsOpen(true)
  }, [])

  const openMoreFilters = useCallback(() => {
    setMoreFiltersOpen(true)
  }, [])

  const handleToggleLogBar = useCallback(() => {
    setLogOpen((v) => !v)
  }, [])

  const handleAddWatch = useCallback(() => {
    void import("./watchlist").then(({ blankDraft }) => {
      if (!unmountedRef.current) openWatchEditor({ mode: "add", draft: blankDraft() })
    })
  }, [openWatchEditor])

  const handleEditWatch = useCallback(
    (entry: WatchEntry) => {
      void import("./watchlist").then(({ entryToDraft }) => {
        if (!unmountedRef.current) openWatchEditor({ mode: "edit", draft: entryToDraft(entry) })
      })
    },
    [openWatchEditor],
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

  const handleCloseDrawer = useCallback(() => {
    setSelectedCode(null)
    setWatchSelectedCode(null)
  }, [])

  function dismissUpdate() {
    if (update?.latestVersion) {
      writeStorage(SKIP_VERSION_KEY, update.latestVersion)
    }
    setUpdateNotice(false)
  }

  async function handleOpenRelease(url?: string) {
    try {
      await openReleasePage(url || update?.htmlUrl)
    } catch (e) {
      setUpdateError(errorMessage(e, "打开链接失败"))
    }
  }

  async function handleInstallUpdate() {
    setUpdateInstalling(true)
    setUpdateError(null)
    try {
      const path = await installUpdate()
      setUpdateNotice(false)
      safeLog("info", "ui", `已打开安装包 ${path}`)
      showBanner("已打开新版本安装包", "success")
    } catch (e) {
      const message = errorMessage(e, "更新失败")
      setUpdateError(message)
      showBanner(message, "error")
      safeLog("error", "ui", `更新失败: ${message}`)
    } finally {
      setUpdateInstalling(false)
    }
  }

  function openPickSettings() {
    setPickOpen(false)
    setSettingsTab("deepseek")
    setSettingsPromptScene("pick")
    setSettingsOpen(true)
  }

  async function handleStockPick(retrySource?: StockPickRequest) {
    if (pickBusy.current) {
      setPickOpen(true)
      return
    }
    if (!retrySource && pageRef.current === "watch") {
      showBanner("请先回到榜单，再使用 AI 快速选股", "error")
      return
    }
    if (!retrySource && snapshotBoard !== board) {
      showBanner("请等待当前榜单加载完成", "error")
      return
    }
    const source = retrySource ?? {
      rows: filtered.map((row) => ({ ...row })),
      scene: board,
      quoteAt: activeSnapshot.quoteAt,
      updatedAt: activeSnapshot.updatedAt,
    }
    if (!source.rows.length) {
      showBanner("当前筛选结果为空，请先调整筛选条件", "error")
      return
    }
    if (!hasDeepseekKey) {
      openPickSettings()
      showBanner("请先在设置中填写 DeepSeek API Key", "error", "missing-deepseek-key")
      return
    }
    pickBusy.current = true
    const reqId = ++pickReqId.current
    pickAbortRef.current?.abort()
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null
    pickAbortRef.current = controller
    setMenu(null)
    setPickSource(source)
    setPickOpen(true)
    setPickLoading(true)
    setPickError(null)
    setPickResult(null)
    try {
      const result = await pickStocks(source, { signal: controller?.signal })
      if (unmountedRef.current || reqId !== pickReqId.current) return
      setPickResult(result)
      setPickHistory(appendPickHistory(result))
      safeLog("info", "ui", `AI 选股完成 ${result.candidateCount} 只候选 → ${result.picks.length} 只`)
    } catch (error) {
      if (unmountedRef.current || reqId !== pickReqId.current) return
      const message = errorMessage(error, "AI 选股失败")
      setPickError(message)
      safeLog("error", "ui", `AI 选股失败: ${message}`)
    } finally {
      if (reqId === pickReqId.current) {
        pickBusy.current = false
        pickAbortRef.current = null
        if (!unmountedRef.current) setPickLoading(false)
      }
    }
  }

  function handleCancelPick() {
    pickReqId.current += 1
    pickAbortRef.current?.abort()
    pickAbortRef.current = null
    pickBusy.current = false
    setPickLoading(false)
    setPickError("已取消本次 AI 选股")
  }

  function handleCancelAnalyze() {
    analyzeReqId.current += 1
    analyzeAbortRef.current?.abort()
    analyzeAbortRef.current = null
    setAnalyzeLoading(false)
    setAnalyzeError("已取消本次分析")
  }

  function handleCloseAnalyze() {
    analyzeReqId.current += 1
    analyzeAbortRef.current?.abort()
    analyzeAbortRef.current = null
    setAnalyzeLoading(false)
    setAnalyzeOpen(false)
  }

  function resolveAnalyzeScene(explicitScene?: BoardKind): BoardKind {
    if (explicitScene) return explicitScene
    if (pageRef.current !== "watch") return boardRef.current
    const src = drawerWatch?.source
    if (src === "zt" || src === "jjzt" || src === "lxsz") return src
    return "lxsz"
  }

  async function handleAnalyze(item: StockRow, explicitScene?: BoardKind) {
    const code = (item["股票代码"] || "").trim()
    const name = (item["股票简称"] || "").trim()
    const scene = resolveAnalyzeScene(explicitScene)
    analyzeTarget.current = { item, scene }
    setMenu(null)
    if (!hasDeepseekKey) {
      setSettingsTab("deepseek")
      setSettingsPromptScene(scene)
      setSettingsOpen(true)
      showBanner("请先在设置中填写 DeepSeek API Key", "error", "missing-deepseek-key")
      return
    }
    const reqId = ++analyzeReqId.current
    analyzeAbortRef.current?.abort()
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null
    analyzeAbortRef.current = controller
    setAnalyzeBoard(scene)
    setAnalyzeTitle(`${name || "未命名"} ${code}`.trim())
    setAnalyzeOpen(true)
    setAnalyzeLoading(true)
    setAnalyzeError(null)
    setAnalyzeResult(null)
    try {
      const result = await analyzeStock(
        { code, name, facts: item, scene },
        { signal: controller?.signal },
      )
      if (reqId !== analyzeReqId.current) return
      setAnalyzeResult(result)
      setAnalyzeHistory(appendAnalyzeHistory({ code, name, scene, result }))
      safeLog("info", "ui", `DeepSeek 分析完成 ${code}  score=${result.score ?? "-"}`)
    } catch (e) {
      if (reqId !== analyzeReqId.current) return
      const message = errorMessage(e, "DeepSeek 分析失败")
      setAnalyzeError(message)
      safeLog("error", "ui", `DeepSeek 分析失败: ${message}`)
    } finally {
      if (reqId === analyzeReqId.current) {
        analyzeAbortRef.current = null
        setAnalyzeLoading(false)
      }
    }
  }

  const handleResetFilters = useCallback(() => {
    setFilters(boardRef.current === "lxsz" ? DEFAULT_FILTERS : ZT_FILTERS)
  }, [setFilters])

  const handleContextStock = useCallback((item: StockRow, x: number, y: number) => {
    setMenu({ x, y, item })
  }, [])

  const handleLadderRefresh = useCallback(() => {
    void handleRefresh()
  }, [handleRefresh])

  const handleChangeFilters = useCallback(
    (patch: Partial<FilterState>) => setFilters((cur) => ({ ...cur, ...patch })),
    [setFilters],
  )

  const handleKeywordChange = useCallback(
    (value: string) => setFilters((cur) => ({ ...cur, keyword: value })),
    [setFilters],
  )

  const handleSelectIndustry = useCallback(
    (name: string) => setFilters((cur) => ({ ...cur, industry: name })),
    [setFilters],
  )

  const handleToggleTheme = useCallback(
    () => setTheme((cur) => (cur === "dark" ? "light" : "dark")),
    [],
  )

  const latestHandlersRef = useRef({
    handleExport,
    handleStockPick,
    handleInstallUpdate,
    dismissUpdate,
  })
  latestHandlersRef.current = {
    handleExport,
    handleStockPick,
    handleInstallUpdate,
    dismissUpdate,
  }

  const handleExportStable = useCallback((fmt: "html" | "csv" | "json") => {
    void latestHandlersRef.current.handleExport(fmt)
  }, [])

  const handlePickStable = useCallback(() => {
    void latestHandlersRef.current.handleStockPick()
  }, [])

  const handleInstallUpdateStable = useCallback(() => {
    void latestHandlersRef.current.handleInstallUpdate()
  }, [])

  const dismissUpdateStable = useCallback(() => {
    latestHandlersRef.current.dismissUpdate()
  }, [])

  const useInlineInspector = isWideSplit && !isMobile
  const aiHistoryTotal = analyzeHistory.length + pickHistory.length

  const inspectorNode = drawerItem ? (
    <FeatureErrorBoundary label="标的详情" onReset={handleCloseDrawer}>
      <Suspense fallback={null}>
        <StockDrawer
          item={drawerItem}
          rule={rule}
          inline={useInlineInspector}
          onClose={handleCloseDrawer}
          onAnalyze={(stock) => void handleAnalyze(stock)}
          analyzeLabel={page !== "watch" && board === "jjzt" ? "昨涨今红分析" : "AI 短线复盘"}
          watchEntry={drawerWatch}
          lastAiRecord={drawerCode ? latestAiByCode.get(drawerCode) ?? null : null}
          onOpenAiHistory={(code) => handleOpenAiHistory(code)}
          onWatch={() => {
            if (drawerItem) openWatchFromStock(drawerItem)
            else if (drawerWatch) handleEditWatch(drawerWatch)
          }}
          onRemoveWatch={
            drawerWatch
              ? () => {
                  void removeWatch(drawerWatch.code).catch(() => undefined)
                }
              : undefined
          }
        />
      </Suspense>
    </FeatureErrorBoundary>
  ) : null

  return (
    <div className="shell">
      <Toolbar
        settings={settings}
        page={page}
        watchCount={watchlist.length}
        watchAlertCount={watchAlertCount}
        keyword={filters.keyword}
        onKeywordChange={handleKeywordChange}
        keywordRef={keywordRef}
        pickCandidateCount={snapshotBoard === board ? filtered.length : 0}
        pickLoading={pickLoading}
        onPickStocks={handlePickStable}
        onOpenSectorHeat={handleOpenSectorHeat}
        canHistory={board !== "jjzt"}
        historyDate={historyDate}
        onToggleHistory={handleToggleHistory}
        aiHistoryCount={aiHistoryTotal}
        onOpenAiHistory={handleOpenAiHistoryBlank}
        autoRefreshBadge={autoRefreshState.badge}
        autoRefreshDueAt={autoRefreshState.dueAt}
        autoRefreshActive={autoRefreshState.active}
        onPageChange={openPage}
        updatedAt={page === "watch" ? quoteUpdatedAt : activeSnapshot.updatedAt}
        refreshing={page === "watch" ? quoteRefreshing : refreshing}
        refreshLabel="刷新"
        cancelable={page !== "watch"}
        onRefresh={handleLadderRefresh}
        onCancel={handleCancel}
        onOpenSettings={openCrawlSettings}
        onOpenDeepseekSettings={openDeepseekSettings}
        onOpenAbout={openAbout}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        update={updateNotice ? update : null}
      />

      {bootError ? <div className="refresh-banner is-visible is-error">{bootError}</div> : null}
      {updateNotice ? (
        <UpdateBanner
          info={update}
          installing={updateInstalling}
          onView={openAbout}
          onInstall={handleInstallUpdateStable}
          onLater={dismissUpdateStable}
        />
      ) : null}
      <RefreshBanner text={banner.text} tone={banner.tone} />

      <div className="workspace-body">
        {page === "watch" ? (
          <main className="workspace-watch-scroll">
            <FeatureErrorBoundary label="自选池" onReset={() => openPage("lxsz")}>
              <Suspense fallback={<div className="empty-state-modern"><h3>正在加载自选池…</h3></div>}>
                <WatchlistPage
                  items={watchlist}
                  quotes={watchQuotes}
                  loaded={watchLoaded}
                  error={watchError}
                  refreshing={quoteRefreshing}
                  quoteError={quoteError}
                  searchRef={keywordRef}
                  onAdd={handleAddWatch}
                  onEdit={handleEditWatch}
                  onRemove={removeWatch}
                  onBatchAdd={handleBatchAddWatch}
                  onBatchRemove={handleBatchRemoveWatch}
                  onBatchGroup={handleBatchGroupWatch}
                  onOpen={handleOpenWatch}
                  onRefresh={handleRefreshWatch}
                  onRetry={handleRetryWatch}
                  onOpenPage={openPage}
                />
              </Suspense>
            </FeatureErrorBoundary>
          </main>
        ) : (
          <>
            <WorkspaceSidebar
              open={sidebarOpen}
              board={board}
              snapshot={activeSnapshot}
              filters={filters}
              rule={rule}
              customPresets={customPresets}
              days={days}
              dayCounts={faceted.dayCounts}
              dayTotal={faceted.dayTotal}
              industries={industries}
              activeMoreCount={activeMoreCount}
              hasActiveFilters={filtersActive}
              autoRefreshSec={autoRefreshSec}
              autoRefreshAnytime={autoRefreshAnytime}
              autoRefreshStatus={autoRefreshState.status}
              autoRefreshDueAt={autoRefreshState.dueAt}
              showLogBar={logOpen}
              onChangeFilters={handleChangeFilters}
              onResetFilters={handleResetFilters}
              onApplyPreset={handleApplyPreset}
              onSavePreset={handleSavePreset}
              onDeletePreset={handleDeletePreset}
              onOpenMoreFilters={openMoreFilters}
              onOpenSectorHeat={handleOpenSectorHeat}
              onChangeAutoRefreshSec={handleChangeAutoRefreshSec}
              onToggleAutoRefreshAnytime={handleToggleAutoRefreshAnytime}
              onExport={handleExportStable}
              onToggleLogBar={handleToggleLogBar}
              onCloseMobile={handleCloseSidebarMobile}
            />

            <div className="workspace-main">
              <div className="stage-subbar">
                <div className="stage-subbar-left">
                  <button
                    type="button"
                    className={`sidebar-toggle-btn${sidebarOpen ? " on" : ""}`}
                    onClick={handleToggleSidebar}
                    aria-expanded={sidebarOpen}
                    title="显示/隐藏左侧筛选栏 ([)"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <line x1="9" y1="3" x2="9" y2="21" />
                    </svg>
                    <span>筛选</span>
                  </button>

                  <span className="result-counter">
                    <b>{filtered.length}</b> / {activeSnapshot.count} 只
                  </span>

                  <div className="active-filter-pills">
                    {filters.onlyHighlight ? (
                      <button
                        type="button"
                        className="active-pill is-gold"
                        onClick={() => handleChangeFilters({ onlyHighlight: false })}
                      >
                        仅精选 ✕
                      </button>
                    ) : null}
                    {filters.industry !== "all" ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ industry: "all" })}
                      >
                        {filters.industry} ✕
                      </button>
                    ) : null}
                    {filters.exactDay !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ exactDay: null })}
                      >
                        {filters.exactDay}{board === "lxsz" ? "天" : "板"} ✕
                      </button>
                    ) : null}
                    {filters.minDays > 0 ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ minDays: 0 })}
                      >
                        ≥ {filters.minDays}{board === "lxsz" ? "天" : "板"} ✕
                      </button>
                    ) : null}
                    {filters.todayPctMin === 0 ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ todayPctMin: null })}
                      >
                        今日红盘 ✕
                      </button>
                    ) : null}
                    {filters.retailRange === "out" ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ retailRange: "all" })}
                      >
                        散户净流出 ✕
                      </button>
                    ) : null}
                    {filters.nearDayHigh ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ nearDayHigh: false })}
                      >
                        现价近最高 ✕
                      </button>
                    ) : null}
                    {filters.priceRange !== "all" ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ priceRange: "all" })}
                      >
                        {filters.priceRange}元 ✕
                      </button>
                    ) : null}
                    {(() => {
                      const shownQuickMore =
                        (filters.todayPctMin === 0 ? 1 : 0) +
                        (filters.retailRange === "out" ? 1 : 0) +
                        (filters.priceRange !== "all" ? 1 : 0)
                      const extraMoreCount = Math.max(0, activeMoreCount - shownQuickMore)
                      return extraMoreCount > 0 ? (
                        <button
                          type="button"
                          className="active-pill"
                          onClick={openMoreFilters}
                        >
                          高级量化 ({extraMoreCount})
                        </button>
                      ) : null
                    })()}
                    {filtersActive ? (
                      <button type="button" className="reset-link-btn" onClick={handleResetFilters}>
                        重置
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="stage-subbar-right">
                  <span className="kbd-nav-hint" title="使用方向键上下快速切换标的详情">
                    ↑↓ 切股
                  </span>

                  <select
                    className="terminal-select"
                    aria-label="选择排序方式"
                    value={filters.sort}
                    onChange={(e) => handleChangeFilters({ sort: e.target.value as SortKey })}
                  >
                    <option value="days">按梯队天数</option>
                    <option value="pct">按累计涨幅</option>
                    <option value="todayPct">按今日涨幅</option>
                    <option value="avgPct">按日均涨幅</option>
                    <option value="avgTurnover">按日均换手</option>
                    <option value="retail">按散户指数</option>
                    <option value="price">按现价</option>
                    <option value="close">按收盘价</option>
                  </select>

                  <div className="view-mode-toggle" role="group" aria-label="视图模式">
                    <button
                      type="button"
                      className={filters.viewMode === "cards" ? "on" : ""}
                      onClick={() => handleChangeFilters({ viewMode: "cards" as ViewMode })}
                      title="阶梯卡片视图 (1)"
                    >
                      卡片
                    </button>
                    <button
                      type="button"
                      className={filters.viewMode === "list" ? "on" : ""}
                      onClick={() => handleChangeFilters({ viewMode: "list" as ViewMode })}
                      title="高密度表格视图 (2)"
                    >
                      表格
                    </button>
                  </div>
                </div>
              </div>

              {board !== "jjzt" && historyDate ? (
                <Suspense fallback={null}>
                  <HistoryBar
                    dates={historyDates}
                    selectedDate={historyDate}
                    loading={historyLoading}
                    onChangeDate={handleChangeHistoryDate}
                    onExit={handleExitHistory}
                  />
                </Suspense>
              ) : null}

              <main className="stage-scroll">
                <Ladder
                  rows={activeSnapshot.rows}
                  filtered={filtered}
                  viewMode={filters.viewMode}
                  rule={rule}
                  selectedCode={selectedCode}
                  refreshing={refreshing || historyLoading || snapshotLoading}
                  onRefresh={handleLadderRefresh}
                  onReset={handleResetFilters}
                  onSelect={setSelectedCode}
                  onContextStock={handleContextStock}
                  board={board}
                  watchedCodes={watchedCodes}
                  onWatch={openWatchFromStock}
                />
              </main>
            </div>
          </>
        )}

        {useInlineInspector ? inspectorNode : null}
      </div>

      {!useInlineInspector ? inspectorNode : null}

      {moreFiltersOpen ? (
        <FeatureErrorBoundary label="高级筛选" onReset={() => setMoreFiltersOpen(false)}>
          <Suspense fallback={null}>
            <MoreFilters
              open={moreFiltersOpen}
              onClose={() => setMoreFiltersOpen(false)}
              filters={filters}
              rule={rule}
              onChange={handleChangeFilters}
              onRuleChange={(patch) => setRule((cur) => ({ ...cur, ...patch }))}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}

      {sectorHeatOpen && page !== "watch" ? (
        <FeatureErrorBoundary label="板块热度透视" onReset={() => setSectorHeatOpen(false)}>
          <Suspense fallback={null}>
            <SectorHeatModal
              open={sectorHeatOpen}
              rows={activeSnapshot.rows}
              rule={rule}
              board={board}
              activeIndustry={filters.industry}
              onSelectIndustry={handleSelectIndustry}
              onSelectStock={setSelectedCode}
              onClose={() => setSectorHeatOpen(false)}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      {aiHistoryOpen ? (
        <FeatureErrorBoundary label="AI 复盘档案" onReset={() => setAiHistoryOpen(false)}>
          <Suspense fallback={null}>
            <AiHistoryModal
              open={aiHistoryOpen}
              initialKeyword={aiHistoryKeyword}
              analyzeRecords={analyzeHistory}
              pickRecords={pickHistory}
              onReopenAnalyze={handleReopenAnalyzeRecord}
              onDeleteAnalyze={(id) => setAnalyzeHistory(deleteAnalyzeHistory(id))}
              onClearAnalyze={() => setAnalyzeHistory(clearAnalyzeHistory())}
              onReopenPick={handleReopenPickRecord}
              onDeletePick={(id) => setPickHistory(deletePickHistory(id))}
              onClearPick={() => setPickHistory(clearPickHistory())}
              onClose={() => setAiHistoryOpen(false)}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      {menu ? (
        <Suspense fallback={null}>
          <StockContextMenu
            x={menu.x}
            y={menu.y}
            name={menu.item["股票简称"] || ""}
            code={menu.item["股票代码"] || ""}
            watched={watchedCodes.has(normalizeStockCode(menu.item["股票代码"]))}
            onWatch={() => openWatchFromStock(menu.item)}
            onClose={() => setMenu(null)}
            onDetail={() => {
              setSelectedCode(menu.item["股票代码"])
              setMenu(null)
            }}
            onAnalyze={() => void handleAnalyze(menu.item)}
            analyzeLabel={board === "jjzt" ? "昨涨今红分析" : "短线分析"}
          />
        </Suspense>
      ) : null}
      {analyzeOpen ? (
        <FeatureErrorBoundary label="AI 短线分析" onReset={() => setAnalyzeOpen(false)}>
          <Suspense fallback={null}>
            <AnalyzeFloat
              open={analyzeOpen}
              loading={analyzeLoading}
              error={analyzeError}
              result={analyzeResult}
              title={analyzeTitle}
              board={analyzeBoard}
              onClose={handleCloseAnalyze}
              onCancel={handleCancelAnalyze}
              onRetry={() => {
                const target = analyzeTarget.current
                if (target) void handleAnalyze(target.item, target.scene)
              }}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      {pickOpen ? (
        <FeatureErrorBoundary label="AI 快速选股" onReset={() => setPickOpen(false)}>
          <Suspense fallback={null}>
            <StockPickModal
              open={pickOpen}
              loading={pickLoading}
              error={pickError}
              source={pickSource}
              result={pickResult}
              onClose={() => setPickOpen(false)}
              onCancel={handleCancelPick}
              onRetry={() => { if (pickSource) void handleStockPick(pickSource) }}
              onSettings={openPickSettings}
              isWatched={(code) => watchedCodes.has(code)}
              onAddWatch={openWatchFromPick}
              onInspectStock={(code, item, scene) => {
                setPickOpen(false)
                if (pageRef.current !== scene) openPage(scene)
                setSelectedCode(code)
                if (!rowByCode.has(code) && item) {
                  void handleAnalyze(item, scene)
                }
              }}
              onAnalyzeStock={(item, scene) => {
                setPickOpen(false)
                void handleAnalyze(item, scene)
              }}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      {watchEditor != null ? (
        <FeatureErrorBoundary label="自选编辑" onReset={() => setWatchEditor(null)}>
          <Suspense fallback={null}>
            <WatchlistEditor
              open={watchEditor != null}
              mode={watchEditor.mode}
              session={watchEditorSession}
              initial={watchEditor.draft}
              saving={watchSaving}
              error={watchEditorError}
              onClose={() => {
                if (!watchSaving) setWatchEditor(null)
              }}
              onSubmit={(draft) => void saveWatch(draft)}
              onLookup={lookupWatchQuote}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      <LogPanel open={logOpen} onToggle={handleToggleLogBar} />
      {settingsOpen ? (
        <FeatureErrorBoundary label="系统设置" onReset={() => setSettingsOpen(false)}>
          <Suspense fallback={null}>
            <SettingsModal
              open={settingsOpen}
              settings={settings}
              saving={settingsSaving}
              initialTab={settingsTab}
              initialPromptScene={settingsPromptScene}
              update={update}
              updateChecking={updateChecking}
              updateInstalling={updateInstalling}
              updateError={updateError}
              onClose={() => {
                if (!settingsSaving) setSettingsOpen(false)
              }}
              onCheckUpdate={() => void runUpdateCheck(true, false)}
              onOpenRelease={(url) => void handleOpenRelease(url)}
              onInstallUpdate={handleInstallUpdateStable}
              onSave={async (patch) => {
                setSettingsSaving(true)
                try {
                  const view = await saveSettings(patch)
                  setSettings(view)
                  setSettingsOpen(false)
                  safeLog("info", "ui", "设置已保存")
                  showBanner("设置已保存", "success")
                } catch (e) {
                  const message = errorMessage(e, "保存设置失败")
                  safeLog("error", "ui", `保存设置失败: ${message}`)
                  showBanner(`保存设置失败：${message}`, "error")
                  throw e
                } finally {
                  setSettingsSaving(false)
                }
              }}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
    </div>
  )
}
