import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import {
  batchAddWatchlist,
  cancelRefresh,
  checkUpdate,
  downloadExportedFile,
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
  saveTextExport,
  startRefresh,
  writeAppLog,
} from "./api"
import {
  applyPresetToFilters,
  buildPresetFromState,
  loadCustomPresets,
  saveCustomPresets,
  type FilterPreset,
} from "./filterPresets"
import { FeatureErrorBoundary } from "./components/FeatureErrorBoundary"
import { Ladder } from "./components/Ladder"
import { LogPanel } from "./components/LogPanel"
import { RefreshBanner } from "./components/RefreshBanner"
import { StrategyBar } from "./components/StrategyBar"
import { Toolbar } from "./components/Toolbar"
import { UpdateBanner } from "./components/UpdateBanner"
import { WorkspaceSidebar } from "./components/WorkspaceSidebar"
import { useAiWorkbench } from "./hooks/useAiWorkbench"
import { useAppShortcuts } from "./hooks/useAppShortcuts"
import { useAutoRefresh } from "./hooks/useAutoRefresh"
import { useHistoryReplay } from "./hooks/useHistoryReplay"
import { useIsMobile } from "./hooks/useIsMobile"
import { usePullToRefresh, useWorkspaceSwipe } from "./hooks/useMobileGestures"
import { useWatchlistState } from "./hooks/useWatchlistState"
import { isMobileApp } from "./platform"
import { loadStockKline, peekStockKline } from "./kline"
import type { PromptEditorScene } from "./prompt"
import { applyDocumentSeo } from "./seo"
import {
  countMoreFilters,
  daysFromCounts,
  filterAndCountFacets,
  formatDailyPctFilterLabel,
  groupByDays,
  groupByUptrendDays,
  hasActiveFilters,
  isDailyPctFilterActive,
  isStStock,
  normalizeStockCode,
  sortRows,
  topIndustriesFromCounts,
} from "./stock"
import { errorMessage, readStorage, writeStorage } from "./storage"
import {
  DEFAULT_STRATEGY_ID,
  STRATEGIES,
  countStrategiesMatchesByBoard,
  detectChipDataCoverage,
  evaluateStrategyRow,
  getStrategy,
  groupByStrategyTier,
  sortByStrategyScore,
  type StrategyId,
} from "./strategies"
import {
  CLEAR_FILTERS,
  DEFAULT_FILTERS,
  DEFAULT_HIGHLIGHT,
  EMPTY_SNAPSHOT,
  STRATEGY_FILTERS,
  ZT_FILTERS,
  type FilterState,
  type HighlightRule,
  type AppPage,
  type BoardKind,
  type SettingsView,
  type Snapshot,
  type SortDir,
  type SortKey,
  type StockRow,
  type UpdateCheck,
  type ViewMode,
} from "./types"
import { watchEntryToRow } from "./watchRow"
import type { WatchAlertFilter } from "./watchView"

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

type BannerAction = {
  label: string
  onClick: () => void
}

type BannerState = {
  text: string
  tone: "busy" | "success" | "error" | null
  reason?: "missing-deepseek-key"
  action?: BannerAction
}

const THEME_KEY = "gp_theme_pref"
const SIDEBAR_KEY = "gp_sidebar_open"
const SKIP_VERSION_KEY = "gp_skip_version"
const UPDATE_CHECKED_KEY = "gp_update_checked_at"
const STRATEGY_ID_KEY = "gp_strategy_id"
const STRATEGY_PULLBACK_KEY = "gp_strategy_pullback"
const STRATEGY_ACCEL_KEY = "gp_strategy_accel"
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000
const WIDE_SPLIT_MIN_WIDTH = 1180

function readInitialStrategyId(): StrategyId {
  const saved = readStorage(STRATEGY_ID_KEY)
  if (saved && STRATEGIES.some((s) => s.id === saved)) {
    return saved as StrategyId
  }
  return DEFAULT_STRATEGY_ID
}

function formatRangeChip(label: string, min: number | null, max: number | null, unit = ""): string {
  if (min != null && max != null) return `${label} ${min}~${max}${unit}`
  if (min != null) return `${label} ≥${min}${unit}`
  return `${label} ≤${max}${unit}`
}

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
  if (a === b) return true
  if (a.updatedAt !== b.updatedAt || a.quoteAt !== b.quoteAt || a.count !== b.count || a.maxDays !== b.maxDays) {
    return false
  }
  if (a.rows.length !== b.rows.length) return false
  if (a.rows.length === 0) return true
  const mid = a.rows.length >> 1
  for (const idx of [0, mid, a.rows.length - 1]) {
    const ar = a.rows[idx]
    const br = b.rows[idx]
    if (
      ar["股票代码"] !== br["股票代码"] ||
      ar["现价"] !== br["现价"] ||
      ar["今日涨跌幅"] !== br["今日涨跌幅"] ||
      ar["筹码获利盘"] !== br["筹码获利盘"] ||
      ar["筹码算法版本"] !== br["筹码算法版本"] ||
      ar["散户指数"] !== br["散户指数"]
    ) {
      return false
    }
  }
  return true
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "AbortError"
    : err instanceof Error && err.name === "AbortError"
}

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(preferredTheme)
  const [page, setPage] = useState<AppPage>("lxsz")
  const [board, setBoard] = useState<BoardKind>("lxsz")
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT)
  const [snapshotBoard, setSnapshotBoard] = useState<BoardKind>("lxsz")
  const [snapshotLoading, setSnapshotLoading] = useState<boolean>(true)
  const snapshotCacheRef = useRef<Partial<Record<BoardKind, Snapshot>>>({})
  const snapshotInflightBoardsRef = useRef<Set<BoardKind>>(new Set())
  const snapshotAbortRef = useRef<AbortController | null>(null)
  const [cacheVersion, setCacheVersion] = useState(0)
  const snapshotLoadId = useRef(0)
  const [lxszFilters, setLxszFilters] = useState<FilterState>(DEFAULT_FILTERS)
  const [ztFilters, setZtFilters] = useState<FilterState>(ZT_FILTERS)
  const [jjztFilters, setJjztFilters] = useState<FilterState>(ZT_FILTERS)
  const [strategyFilters, setStrategyFilters] = useState<FilterState>(STRATEGY_FILTERS)
  const [strategyId, setStrategyId] = useState<StrategyId>(readInitialStrategyId)
  const [strategyPullbackOnly, setStrategyPullbackOnly] = useState<boolean>(
    () => readStorage(STRATEGY_PULLBACK_KEY) === "1",
  )
  const [strategyIncludeAccel, setStrategyIncludeAccel] = useState<boolean>(
    () => readStorage(STRATEGY_ACCEL_KEY) === "1",
  )
  const [sortDir, setSortDir] = useState<SortDir>("desc")
  const [showAllIndustries, setShowAllIndustries] = useState(false)
  const [showBackToTop, setShowBackToTop] = useState(false)
  const [watchVisibleCodes, setWatchVisibleCodes] = useState<string[]>([])
  const [watchAlertFilterReq, setWatchAlertFilterReq] = useState<{
    filter: WatchAlertFilter
    nonce: number
  } | null>(null)
  const stageScrollRef = useRef<HTMLElement>(null)
  const workspaceBodyRef = useRef<HTMLDivElement>(null)
  const workspaceMainRef = useRef<HTMLDivElement>(null)
  const watchScrollRef = useRef<HTMLElement>(null)
  const pendingInspectRef = useRef<{ board: BoardKind; code: string; fallbackItem?: StockRow } | null>(null)
  const [inspectedFallbackRow, setInspectedFallbackRow] = useState<StockRow | null>(null)
  const strategyIdRef = useRef(strategyId)
  strategyIdRef.current = strategyId

  useEffect(() => {
    writeStorage(STRATEGY_ID_KEY, strategyId)
  }, [strategyId])

  useEffect(() => {
    writeStorage(STRATEGY_PULLBACK_KEY, strategyPullbackOnly ? "1" : "0")
  }, [strategyPullbackOnly])

  useEffect(() => {
    writeStorage(STRATEGY_ACCEL_KEY, strategyIncludeAccel ? "1" : "0")
  }, [strategyIncludeAccel])
  const isStrategyPage = page === "strategy"
  const filters = isStrategyPage
    ? strategyFilters
    : board === "zt"
      ? ztFilters
      : board === "jjzt"
        ? jjztFilters
        : lxszFilters
  const defaultFiltersForBoard = isStrategyPage
    ? STRATEGY_FILTERS
    : board === "lxsz"
      ? DEFAULT_FILTERS
      : ZT_FILTERS
  const setFilters = isStrategyPage
    ? setStrategyFilters
    : board === "zt"
      ? setZtFilters
      : board === "jjzt"
        ? setJjztFilters
        : setLxszFilters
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
  const customPresetsRef = useRef(customPresets)
  customPresetsRef.current = customPresets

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
  const [skippedVersion, setSkippedVersion] = useState<string | null>(() => readStorage(SKIP_VERSION_KEY))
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
  const keywordRef = useRef<HTMLInputElement>(null)
  const activeSession = useRef(0)
  const settledSessionRef = useRef(0)
  const refreshingBoardRef = useRef<BoardKind>("lxsz")
  const unmountedRef = useRef(false)
  const bannerTimer = useRef<number | null>(null)
  const boardRef = useRef(board)
  boardRef.current = board
  const pageRef = useRef(page)
  pageRef.current = page
  const refreshingRef = useRef(refreshing)
  refreshingRef.current = refreshing

  const showBanner = useCallback(
    (
      text: string,
      tone: BannerState["tone"],
      meta?: BannerState["reason"] | BannerAction,
    ) => {
      if (bannerTimer.current != null) window.clearTimeout(bannerTimer.current)
      const reason = typeof meta === "string" ? meta : undefined
      const action = typeof meta === "object" && meta != null ? meta : undefined
      setBanner((prev) =>
        prev.text === text &&
        prev.tone === tone &&
        prev.reason === reason &&
        prev.action?.label === action?.label &&
        !action
          ? prev
          : { text, tone, reason, action },
      )
      if (tone === "success") {
        const ms = action ? 6000 : text.length > 26 ? 3800 : 2400
        bannerTimer.current = window.setTimeout(() => setBanner({ text: "", tone: null }), ms)
      } else if (tone === "error" && reason !== "missing-deepseek-key") {
        bannerTimer.current = window.setTimeout(() => setBanner({ text: "", tone: null }), 7500)
      }
    },
    [],
  )

  const handleDismissBanner = useCallback(() => {
    if (bannerTimer.current != null) window.clearTimeout(bannerTimer.current)
    setBanner({ text: "", tone: null })
  }, [])

  const handleCloseMenu = useCallback(() => setMenu(null), [])
  const {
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
  } = useWatchlistState({
    page,
    pageRef,
    boardRef,
    unmountedRef,
    showBanner,
    safeLog,
    onCloseMenu: handleCloseMenu,
  })

  const clearSelectedStock = useCallback(() => setSelectedCode(null), [])
  const {
    historyDates,
    historyDate,
    historyDateRef,
    historySnapshot,
    historySnapshotBoard,
    historyLoading,
    historyDiffOpen,
    historyDiffLoading,
    historyDiff,
    handleToggleHistory,
    handleExitHistory,
    handleBoardChange,
    handleChangeHistoryDate,
    handleToggleHistoryDiff,
  } = useHistoryReplay({
    boardRef,
    unmountedRef,
    showBanner,
    onSelectionClear: clearSelectedStock,
  })

  // 处于历史回溯但目标榜单的历史快照尚未就绪时，展示空快照 + 加载态，防止闪现今日实时榜单。
  const activeSnapshot =
    board !== "jjzt" && historyDate
      ? historySnapshot && historySnapshotBoard === board
        ? historySnapshot
        : EMPTY_SNAPSHOT
      : snapshot
  const activeSnapshotBoard: BoardKind | null =
    board !== "jjzt" && historyDate ? historySnapshotBoard : snapshotBoard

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
      dailyPctDays: filters.dailyPctDays,
      dailyPctMin: filters.dailyPctMin,
      dailyPctMax: filters.dailyPctMax,
      recentUptrend: filters.recentUptrend,
      uptrendWithPullback: filters.uptrendWithPullback,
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
      filters.dailyPctDays,
      filters.dailyPctMin,
      filters.dailyPctMax,
      filters.recentUptrend,
      filters.uptrendWithPullback,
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

  const strategyEvalOpts = useMemo(
    () => ({
      rule,
      uptrendWithPullback: strategyPullbackOnly,
      includeBreakoutAccel: strategyIncludeAccel,
    }),
    [rule, strategyPullbackOnly, strategyIncludeAccel],
  )
  const rowsByBoard = useMemo(() => {
    void cacheVersion
    return {
      lxsz: board === "lxsz" ? activeSnapshot.rows : (snapshotCacheRef.current.lxsz?.rows ?? []),
      zt: board === "zt" ? activeSnapshot.rows : (snapshotCacheRef.current.zt?.rows ?? []),
      jjzt: board === "jjzt" ? activeSnapshot.rows : (snapshotCacheRef.current.jjzt?.rows ?? []),
    }
  }, [cacheVersion, board, activeSnapshot.rows])
  const sourceTotals = useMemo(
    () => ({
      lxsz: rowsByBoard.lxsz.length,
      zt: rowsByBoard.zt.length,
      jjzt: rowsByBoard.jjzt.length,
    }),
    [rowsByBoard],
  )
  const strategyCounts = useMemo(() => {
    if (isStrategyPage) {
      return countStrategiesMatchesByBoard(rowsByBoard, strategyFilters.excludeSt, strategyEvalOpts)
    }
    const def = getStrategy(strategyId)
    const rows = rowsByBoard[def.source]
    let hits = 0
    if (rows && rows.length > 0) {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]
        if (strategyFilters.excludeSt && isStStock(row["股票简称"])) continue
        if (evaluateStrategyRow(strategyId, row, strategyEvalOpts).matched) hits += 1
      }
    }
    return {
      "chip-coiled-breakout": 0,
      "vacuum-steady-climb": 0,
      "recent-uptrend-pullback": 0,
      "steady-small-yang": 0,
      "jjzt-open-red": 0,
      "zt-strong-first-board": 0,
      "low-buy-accumulation": 0,
      [strategyId]: hits,
    } as Record<StrategyId, number>
  }, [isStrategyPage, strategyId, rowsByBoard, strategyFilters.excludeSt, strategyEvalOpts])
  const chipCoverage = useMemo(
    () => (isStrategyPage ? detectChipDataCoverage(rowsByBoard.lxsz) : { hasChipMetrics: false, maxSampleDays: 0, hasZeroDays: false }),
    [isStrategyPage, rowsByBoard.lxsz],
  )
  const strategyMatchedRows = useMemo(
    () =>
      isStrategyPage
        ? activeSnapshot.rows.filter((row) => evaluateStrategyRow(strategyId, row, strategyEvalOpts).matched)
        : activeSnapshot.rows,
    [isStrategyPage, activeSnapshot.rows, strategyId, strategyEvalOpts],
  )

  const faceted = useMemo(
    () => filterAndCountFacets(strategyMatchedRows, filterCriteriaKey, rule, true),
    [strategyMatchedRows, filterCriteriaKey, rule],
  )
  const filtered = useMemo(
    () =>
      filters.sort === "strategyScore"
        ? sortByStrategyScore(faceted.filtered, strategyId, sortDir, strategyEvalOpts)
        : sortRows(faceted.filtered, filters.sort, sortDir),
    [faceted.filtered, filters.sort, sortDir, strategyId, strategyEvalOpts],
  )
  const days = useMemo(
    () => (sidebarOpen ? daysFromCounts(faceted.dayCounts, filters.exactDay) : []),
    [sidebarOpen, faceted.dayCounts, filters.exactDay],
  )
  const totalIndustryCount = faceted.industryCounts.size
  const industries = useMemo(
    () =>
      sidebarOpen
        ? topIndustriesFromCounts(
            faceted.industryCounts,
            showAllIndustries ? Math.max(12, totalIndustryCount) : 12,
            filters.industry,
          )
        : [],
    [sidebarOpen, faceted.industryCounts, showAllIndustries, totalIndustryCount, filters.industry],
  )
  const rowByCode = useMemo(() => {
    const map = new Map<string, StockRow>()
    for (let i = 0; i < activeSnapshot.rows.length; i += 1) {
      const row = activeSnapshot.rows[i]
      const raw = row["股票代码"]
      map.set(raw, row)
      const norm = normalizeStockCode(raw)
      if (norm && !map.has(norm)) map.set(norm, row)
    }
    return map
  }, [activeSnapshot.rows])
  const cardGroups = useMemo(() => {
    if (page === "watch" || filters.viewMode !== "cards") return []
    return isStrategyPage
      ? groupByStrategyTier(filtered, strategyId, strategyEvalOpts)
      : filters.recentUptrend
        ? groupByUptrendDays(filtered)
        : groupByDays(filtered)
  }, [page, filters.viewMode, filtered, isStrategyPage, strategyId, strategyEvalOpts, filters.recentUptrend])
  const orderedCodes = useMemo(() => {
    if (page === "watch") return watchVisibleCodes
    if (filters.viewMode === "list") return filtered.map((r) => r["股票代码"])
    return cardGroups.flatMap((g) => g.items.map((r) => r["股票代码"]))
  }, [page, watchVisibleCodes, filters.viewMode, filtered, cardGroups])
  const selected = useMemo(() => {
    if (!selectedCode) return null
    const hit = rowByCode.get(selectedCode) ?? rowByCode.get(normalizeStockCode(selectedCode))
    if (hit) return hit
    if (
      inspectedFallbackRow &&
      normalizeStockCode(inspectedFallbackRow["股票代码"]) === normalizeStockCode(selectedCode)
    ) {
      return inspectedFallbackRow
    }
    return null
  }, [rowByCode, selectedCode, inspectedFallbackRow])
  const drawerItem = page === "watch" ? watchSelected : selected
  const drawerCode = normalizeStockCode(drawerItem?.["股票代码"])
  const drawerWatch = useMemo(
    () => (drawerCode ? watchByCode.get(drawerCode) ?? null : null),
    [watchByCode, drawerCode],
  )
  const activeStrategyDef = getStrategy(strategyId)
  const strategyToggleActive =
    isStrategyPage &&
    ((Boolean(activeStrategyDef.supportsPullbackToggle) && strategyPullbackOnly) ||
      (Boolean(activeStrategyDef.supportsAccelToggle) && strategyIncludeAccel))
  const filtersActive = useMemo(
    () => hasActiveFilters(filters, defaultFiltersForBoard) || strategyToggleActive,
    [filters, defaultFiltersForBoard, strategyToggleActive],
  )
  const sidebarHasClearableFilters = useMemo(
    () => hasActiveFilters(filters, CLEAR_FILTERS) || strategyToggleActive,
    [filters, strategyToggleActive],
  )

  useEffect(() => {
    if (stageScrollRef.current) {
      stageScrollRef.current.scrollTop = 0
    }
    if (workspaceMainRef.current) {
      workspaceMainRef.current.scrollTop = 0
    }
    setShowBackToTop(false)
  }, [page, board, strategyId, filters.industry, filters.exactDay, filters.sort, sortDir, filters.viewMode, historyDate])

  useEffect(() => {
    if (!hasDeepseekKey) return
    setBanner((current) =>
      current.reason === "missing-deepseek-key" ? { text: "", tone: null } : current,
    )
  }, [hasDeepseekKey])

  const loadSnapshot = useCallback(async (kind: BoardKind) => {
    const requestId = ++snapshotLoadId.current
    snapshotAbortRef.current?.abort()
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null
    snapshotAbortRef.current = controller
    snapshotInflightBoardsRef.current.add(kind)
    try {
      const data = await getSnapshot(kind, { signal: controller?.signal })
      const prev = snapshotCacheRef.current[kind]
      const normalized: Snapshot =
        data === prev
          ? prev
          : {
              rows: data.rows ?? [],
              updatedAt: data.updatedAt ?? null,
              count: data.count ?? data.rows?.length ?? 0,
              maxDays: data.maxDays ?? 0,
              quoteAt: data.quoteAt ?? null,
              industries: data.industries ?? [],
            }
      const effective = isSameSnapshot(prev, normalized) ? prev! : normalized
      const changed = snapshotCacheRef.current[kind] !== effective
      snapshotCacheRef.current[kind] = effective
      if (changed && !unmountedRef.current) {
        setCacheVersion((v) => v + 1)
      }
      if (unmountedRef.current || requestId !== snapshotLoadId.current || boardRef.current !== kind) {
        return effective
      }
      setSnapshotBoard(kind)
      setSnapshot((cur) => (cur === effective ? cur : effective))
      setSnapshotLoading(false)
      const pending = pendingInspectRef.current
      if (pending && pending.board === kind) {
        pendingInspectRef.current = null
        const hit = effective.rows.find((r) => normalizeStockCode(r["股票代码"]) === pending.code)
        if (hit) {
          setInspectedFallbackRow(null)
          setSelectedCode(hit["股票代码"])
        } else if (pending.fallbackItem) {
          setInspectedFallbackRow(pending.fallbackItem)
          setSelectedCode(pending.fallbackItem["股票代码"] || pending.code)
        } else {
          setSelectedCode(null)
          showBanner(`该标的（${pending.code}）当前不在榜单中`, "error")
        }
      }
      return effective
    } catch (err) {
      if (controller?.signal.aborted || isAbortError(err)) {
        return snapshotCacheRef.current[kind] ?? EMPTY_SNAPSHOT
      }
      if (!unmountedRef.current && requestId === snapshotLoadId.current && boardRef.current === kind) {
        setSnapshotLoading(false)
        if (pendingInspectRef.current?.board === kind) {
          pendingInspectRef.current = null
        }
      }
      throw err
    } finally {
      snapshotInflightBoardsRef.current.delete(kind)
    }
  }, [showBanner])

  const refreshCachedSnapshot = useCallback(async (kind: BoardKind) => {
    try {
      const data = await getSnapshot(kind)
      const prev = snapshotCacheRef.current[kind]
      const normalized: Snapshot =
        data === prev
          ? prev
          : {
              rows: data.rows ?? [],
              updatedAt: data.updatedAt ?? null,
              count: data.count ?? data.rows?.length ?? 0,
              maxDays: data.maxDays ?? 0,
              quoteAt: data.quoteAt ?? null,
              industries: data.industries ?? [],
            }
      const effective = isSameSnapshot(prev, normalized) ? prev! : normalized
      const changed = snapshotCacheRef.current[kind] !== effective
      snapshotCacheRef.current[kind] = effective
      if (changed && !unmountedRef.current) {
        setCacheVersion((v) => v + 1)
      }
      return effective
    } catch {
      delete snapshotCacheRef.current[kind]
      if (!unmountedRef.current) {
        setCacheVersion((v) => v + 1)
      }
      return null
    }
  }, [])

  // 进入「策略」板块时，静默从本地磁盘预读未加载的其余榜单缓存（零外网），让所有分组策略实时显示准确命中数。
  useEffect(() => {
    if (!isStrategyPage) return
    const kinds: BoardKind[] = ["lxsz", "zt", "jjzt"]
    for (const kind of kinds) {
      if (snapshotCacheRef.current[kind] || snapshotInflightBoardsRef.current.has(kind)) continue
      snapshotInflightBoardsRef.current.add(kind)
      void getSnapshot(kind)
        .then((data) => {
          if (unmountedRef.current || snapshotCacheRef.current[kind]) return
          const normalized: Snapshot = {
            rows: data.rows ?? [],
            updatedAt: data.updatedAt ?? null,
            count: data.count ?? data.rows?.length ?? 0,
            maxDays: data.maxDays ?? 0,
            quoteAt: data.quoteAt ?? null,
            industries: data.industries ?? [],
          }
          snapshotCacheRef.current[kind] = normalized
          setCacheVersion((v) => v + 1)
        })
        .catch(() => undefined)
        .finally(() => {
          snapshotInflightBoardsRef.current.delete(kind)
        })
    }
  }, [isStrategyPage])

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
      setSkippedVersion(skipped)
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
      ?.setAttribute("content", theme === "light" ? "#f6f6f8" : "#09090b")
    writeStorage(THEME_KEY, theme)
  }, [theme])

  useEffect(() => {
    applyDocumentSeo(page)
  }, [page])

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
      const sid = event.sessionId || 0
      if (sid > 0) {
        if (sid < activeSession.current) return
        activeSession.current = sid
      }
      const targetBoard = event.board ?? refreshingBoardRef.current
      if (event.phase === "running") {
        if (sid > 0 && sid <= settledSessionRef.current) return
        setRefreshing(true)
        showBanner(event.progress || "正在刷新…", "busy")
      } else if (event.phase === "done") {
        // 同步抢占终态结算权，避免 onRefreshEvent 与 reconcileTauriRefreshState 对同一会话并发拉取快照。
        if (sid > 0 && sid <= settledSessionRef.current) return
        if (sid > 0) settledSessionRef.current = sid
        refreshingRef.current = false
        try {
          if (boardRef.current === targetBoard) {
            const data = await loadSnapshot(targetBoard)
            if (disposed || unmountedRef.current) return
            showBanner(event.progress || `已更新 ${data.count} 只`, "success")
          } else {
            await refreshCachedSnapshot(targetBoard)
            if (disposed || unmountedRef.current) return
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
        if (sid > 0 && sid <= settledSessionRef.current) return
        if (sid > 0) settledSessionRef.current = sid
        refreshingRef.current = false
        setRefreshing(false)
        showBanner(event.error || "刷新失败", "error")
      } else if (event.phase === "cancelled") {
        if (sid > 0 && sid <= settledSessionRef.current) return
        if (sid > 0) settledSessionRef.current = sid
        refreshingRef.current = false
        setRefreshing(false)
        showBanner("已取消", "error")
      }
    })
    return () => {
      disposed = true
      unlisten.then((fn) => fn()).catch(() => undefined)
    }
  }, [loadSnapshot, refreshCachedSnapshot, showBanner])

  const pollUntilSettled = useCallback(async (targetBoard: BoardKind) => {
    try {
      let trackedSession: number | null = null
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
        if (trackedSession == null) {
          trackedSession = status.sessionId
          activeSession.current = Math.max(activeSession.current, trackedSession)
        } else if (status.sessionId > trackedSession) {
          trackedSession = status.sessionId
          activeSession.current = trackedSession
        } else if (status.sessionId < trackedSession) {
          showBanner("刷新状态已重置，请重试", "error")
          return
        }
        const resolvedBoard = status.board ?? targetBoard
        if (status.phase === "idle") {
          showBanner("刷新状态已重置，请重试", "error")
          return
        }
        if (status.progress) showBanner(status.progress, "busy")
        if (status.phase === "done") {
          if (boardRef.current === resolvedBoard) {
            const data = await loadSnapshot(resolvedBoard)
            if (!unmountedRef.current) {
              showBanner(status.progress || `已更新 ${data.count} 只`, "success")
            }
          } else {
            await refreshCachedSnapshot(resolvedBoard)
            if (!unmountedRef.current) {
              showBanner(status.progress || "后台刷新已完成", "success")
            }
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
      refreshingRef.current = false
      if (!unmountedRef.current) setRefreshing(false)
    }
  }, [loadSnapshot, refreshCachedSnapshot, showBanner])

  // 页面刷新或 WebView 重载后同步后端可能仍在执行的刷新任务，避免前后端状态脱节
  useEffect(() => {
    let alive = true
    void getRefreshSnapshot()
      .then((status) => {
        if (!alive || unmountedRef.current || status.phase !== "running") return
        const target = status.board ?? boardRef.current
        activeSession.current = Math.max(activeSession.current, status.sessionId)
        refreshingBoardRef.current = target
        refreshingRef.current = true
        setRefreshing(true)
        if (status.progress) showBanner(status.progress, "busy")
        if (!isTauri()) {
          void pollUntilSettled(target).catch(() => undefined)
        }
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [pollUntilSettled, showBanner])

  const reconcileTauriRefreshState = useCallback(async (fallbackBoard: BoardKind) => {
    if (!isTauri() || !refreshingRef.current) return
    try {
      const status = await getRefreshSnapshot()
      if (unmountedRef.current || !refreshingRef.current) return
      const sid = status.sessionId || 0
      if (status.phase === "running") {
        if (sid > activeSession.current) activeSession.current = sid
        if (status.progress) showBanner(status.progress, "busy")
        return
      }
      if (sid > activeSession.current) activeSession.current = sid
      if (sid > 0 && sid <= settledSessionRef.current) {
        refreshingRef.current = false
        setRefreshing(false)
        return
      }
      if (sid > 0) settledSessionRef.current = sid
      const resolvedBoard = status.board ?? fallbackBoard
      refreshingRef.current = false
      setRefreshing(false)
      if (status.phase === "done") {
        if (boardRef.current === resolvedBoard) {
          const data = await loadSnapshot(resolvedBoard)
          if (!unmountedRef.current) showBanner(status.progress || `已更新 ${data.count} 只`, "success")
        } else {
          await refreshCachedSnapshot(resolvedBoard)
          if (!unmountedRef.current) showBanner(status.progress || "后台刷新已完成", "success")
        }
      } else if (status.phase === "error") {
        showBanner(status.error || "刷新失败", "error")
      } else if (status.phase === "cancelled") {
        showBanner("已取消", "error")
      }
    } catch {
      // 状态对齐失败时保留事件监听通道
    }
  }, [loadSnapshot, refreshCachedSnapshot, showBanner])

  const handleRefresh = useCallback(async () => {
    if (pageRef.current === "watch") {
      await refreshWatchQuotes(true)
      return
    }
    if (refreshingRef.current) return
    refreshingRef.current = true
    if (historyDateRef.current) {
      handleExitHistory()
    }
    const currentBoard = boardRef.current
    refreshingBoardRef.current = currentBoard
    setRefreshing(true)
    showBanner(
      currentBoard === "jjzt"
        ? "正在抓取昨日涨停今红…"
        : currentBoard === "zt"
          ? "正在计算涨停天梯…"
          : "正在同步全市场行情与连涨趋势…",
      "busy",
    )
    try {
      await startRefresh(currentBoard)
      if (!isTauri()) {
        await pollUntilSettled(currentBoard)
      } else {
        // 兜底对齐：若事件监听尚未就绪或后端任务已瞬间收敛，立即同步终态防止 UI 永久卡死在「同步中」。
        await reconcileTauriRefreshState(currentBoard)
      }
    } catch (e) {
      const message = errorMessage(e, "刷新失败")
      refreshingRef.current = false
      setRefreshing(false)
      showBanner(message, "error")
      safeLog("error", "ui", `刷新失败: ${message}`)
    }
  }, [handleExitHistory, historyDateRef, refreshWatchQuotes, showBanner, pollUntilSettled, reconcileTauriRefreshState])

  const handleRefreshRef = useRef(handleRefresh)
  handleRefreshRef.current = handleRefresh

  const {
    autoRefreshSec,
    autoRefreshAnytime,
    autoRefreshState,
    handleChangeAutoRefreshSec,
    handleToggleAutoRefreshAnytime,
  } = useAutoRefresh({
    page,
    historyDate,
    pageRef,
    historyDateRef,
    refreshingRef,
    quoteRefreshingRef,
    watchlistRef,
    handleRefreshRef,
    refreshWatchQuotes,
  })

  const handleOpenDeepseekSettingsFor = useCallback((scene: PromptEditorScene) => {
    setSettingsTab("deepseek")
    setSettingsPromptScene(scene)
    setSettingsOpen(true)
  }, [])

  const {
    analyzeHistory,
    pickHistory,
    latestAiByCode,
    aiHistoryTotal,
    aiHistoryOpen,
    setAiHistoryOpen,
    aiHistoryKeyword,
    handleOpenAiHistory,
    handleOpenAiHistoryBlank,
    analyzeOpen,
    analyzeLoading,
    analyzeStreamText,
    analyzeError,
    analyzeResult,
    analyzeTitle,
    analyzeBoard,
    handleAnalyze,
    handleCancelAnalyze,
    handleCloseAnalyze,
    handleRetryAnalyze,
    handleReopenAnalyzeRecord,
    pickOpen,
    setPickOpen,
    pickLoading,
    pickStartedAt,
    pickError,
    pickResult,
    pickSource,
    handleStockPick,
    handleCancelPick,
    handleReopenPickRecord,
    handleDeleteAnalyzeRecord,
    handleClearAnalyzeRecords,
    handleDeletePickRecord,
    handleClearPickRecords,
    importHistories,
  } = useAiWorkbench({
    board,
    snapshotBoard: activeSnapshotBoard,
    activeSnapshot,
    rowsByBoard,
    filtered,
    hasDeepseekKey,
    drawerWatch,
    pageRef,
    boardRef,
    unmountedRef,
    showBanner,
    safeLog,
    onCloseMenu: handleCloseMenu,
    onOpenDeepseekSettingsFor: handleOpenDeepseekSettingsFor,
  })

  useAppShortcuts({
    page,
    viewMode: filters.viewMode,
    menuOpen: menu != null,
    watchEditorOpen: watchEditor != null,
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
    orderedCodes,
    keywordRef,
    onCloseMenu: handleCloseMenu,
    onCloseWatchEditor: () => setWatchEditor(null),
    onCloseSectorHeat: () => setSectorHeatOpen(false),
    onCloseAiHistory: () => setAiHistoryOpen(false),
    onCloseMoreFilters: () => setMoreFiltersOpen(false),
    onCloseSettings: () => setSettingsOpen(false),
    onClosePick: () => setPickOpen(false),
    onCloseAnalyze: handleCloseAnalyze,
    onClearSelection: () => {
      setSelectedCode(null)
      setWatchSelectedCode(null)
    },
    onCloseSidebar: () => setSidebarOpen(false),
    onToggleSidebar: () => setSidebarOpen((cur) => !cur),
    onSelectCode: setSelectedCode,
    onSelectWatchCode: setWatchSelectedCode,
    onChangeViewMode: (viewMode) => setFilters((cur) => ({ ...cur, viewMode })),
    onRefresh: () => void handleRefresh(),
    onToggleTheme: () => setTheme((cur) => (cur === "dark" ? "light" : "dark")),
    onOpenSettings: () => {
      setSettingsTab("crawl")
      setSettingsOpen(true)
    },
    onWatchSelected: () => {
      if (selected) openWatchFromStock(selected)
    },
  })

  const switchBoardData = useCallback(
    (targetBoard: BoardKind) => {
      if (targetBoard === boardRef.current) return
      boardRef.current = targetBoard
      setBoard(targetBoard)
      handleBoardChange(targetBoard)
      const cached = snapshotCacheRef.current[targetBoard]
      if (cached) {
        setSnapshotBoard(targetBoard)
        setSnapshot(cached)
        setSnapshotLoading(false)
      } else {
        setSnapshot(EMPTY_SNAPSHOT)
        setSnapshotLoading(true)
      }
      void loadSnapshot(targetBoard).catch((error) => showBanner(errorMessage(error, "加载快照失败"), "error"))
    },
    [handleBoardChange, loadSnapshot, showBanner],
  )

  const handleConsumeWatchAlertFilter = useCallback(() => {
    setWatchAlertFilterReq(null)
  }, [])

  const openPage = useCallback((next: AppPage) => {
    pendingInspectRef.current = null
    setInspectedFallbackRow(null)
    setSelectedCode(null)
    setWatchSelectedCode(null)
    setMenu(null)
    setMoreFiltersOpen(false)
    setSectorHeatOpen(false)
    setShowAllIndustries(false)
    setSortDir("desc")
    setBanner((cur) => (cur.tone === "busy" ? cur : { text: "", tone: null }))
    if (next === "watch") {
      if (pageRef.current !== "watch") setPage("watch")
      return
    }
    setWatchAlertFilterReq(null)
    if (next === "jjzt") {
      const prevSource = getStrategy(strategyIdRef.current).source
      setPage("strategy")
      setStrategyId("jjzt-open-red")
      setStrategyFilters((cur) =>
        prevSource !== "jjzt"
          ? {
              ...cur,
              sort: "strategyScore",
              exactDay: null,
              minDays: 0,
              dailyPctDays: null,
              dailyPctMin: null,
              dailyPctMax: null,
              recentUptrend: false,
              uptrendWithPullback: false,
            }
          : { ...cur, sort: "strategyScore" },
      )
      switchBoardData("jjzt")
      return
    }
    if (next === "strategy") {
      setPage("strategy")
      const targetBoard = getStrategy(strategyIdRef.current).source
      switchBoardData(targetBoard)
      return
    }
    setPage(next)
    switchBoardData(next)
  }, [setWatchSelectedCode, switchBoardData])

  const handleSelectStrategy = useCallback(
    (nextId: StrategyId) => {
      const prevSource = getStrategy(strategyIdRef.current).source
      const targetBoard = getStrategy(nextId).source
      setStrategyId(nextId)
      setSelectedCode(null)
      setSortDir("desc")
      setShowAllIndustries(false)
      setStrategyFilters((cur) =>
        prevSource !== targetBoard
          ? {
              ...cur,
              sort: "strategyScore",
              exactDay: null,
              minDays: 0,
              dailyPctDays: null,
              dailyPctMin: null,
              dailyPctMax: null,
              recentUptrend: false,
              uptrendWithPullback: false,
            }
          : { ...cur, sort: "strategyScore" },
      )
      switchBoardData(targetBoard)
    },
    [switchBoardData],
  )

  const handleApplyPreset = useCallback(
    (preset: FilterPreset) => {
      setFilters((cur) => applyPresetToFilters(preset, cur, CLEAR_FILTERS))
      if (preset.rule) {
        setRule({ ...DEFAULT_HIGHLIGHT, ...preset.rule })
      }
      showBanner(`已应用模板「${preset.name}」`, "success")
    },
    [setFilters, showBanner],
  )

  const filtersRef = useRef(filters)
  filtersRef.current = filters
  const ruleRef = useRef(rule)
  ruleRef.current = rule

  const handleSavePreset = useCallback(
    (name: string) => {
      const preset = buildPresetFromState(name, filtersRef.current, ruleRef.current)
      setCustomPresets((prev) => {
        const next = [preset, ...prev.filter((item) => item.name !== preset.name)]
        return saveCustomPresets(next)
      })
      showBanner(`已保存模板「${preset.name}」`, "success")
    },
    [showBanner],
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

  const handleCancel = useCallback(() => {
    void cancelRefresh()
      .then(() => reconcileTauriRefreshState(refreshingBoardRef.current))
      .catch((e) => {
        safeLog("error", "ui", `取消失败: ${errorMessage(e, "取消失败")}`)
      })
  }, [reconcileTauriRefreshState])

  function ensureTextExportExt(rawPath: string, ext: "csv" | "json" | "html"): string {
    const trimmed = rawPath.trim()
    const suffix = `.${ext}`
    return trimmed.toLowerCase().endsWith(suffix) ? trimmed : `${trimmed}${suffix}`
  }

  async function handleExport(format: "html" | "csv" | "json") {
    if (pageRef.current === "watch") {
      showBanner("请先回到榜单再导出", "error")
      return
    }
    if (activeSnapshot.rows.length === 0) {
      showBanner("当前榜单暂无可导出数据，请先刷新行情", "error")
      return
    }
    try {
      const { downloadText, rowsToCsv, rowsToJson, timestampName } = await import("./files")
      const currentBoard = boardRef.current
      const mobile = isMobileApp(isTauri())
      if (format === "csv" || format === "json") {
        if (filtered.length === 0) {
          showBanner("当前筛选结果为空，暂无可导出数据", "error")
          return
        }
        const exportRows = filtered
        const filename = timestampName(format, currentBoard)
        const text = format === "csv" ? rowsToCsv(exportRows) : rowsToJson(exportRows)
        if (isTauri()) {
          let targetPath = filename
          if (!mobile) {
            const { save } = await import("@tauri-apps/plugin-dialog")
            const selectedPath = await save({
              defaultPath: filename,
              filters: [{ name: format.toUpperCase(), extensions: [format] }],
            })
            if (typeof selectedPath !== "string" || !selectedPath) return
            targetPath = ensureTextExportExt(selectedPath, format)
          }
          const savedPath = await saveTextExport(targetPath, text)
          safeLog("info", "ui", `已导出 ${format.toUpperCase()} ${exportRows.length} 只 → ${savedPath}`)
          showBanner(
            mobile ? `已导出当前筛选 ${exportRows.length} 只 → ${savedPath}` : `已导出当前筛选 ${exportRows.length} 只`,
            "success",
          )
          return
        }
        downloadText(
          filename,
          text,
          format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8",
        )
        safeLog("info", "ui", `已导出 ${format.toUpperCase()} ${exportRows.length} 只`)
        showBanner(`已导出当前筛选 ${exportRows.length} 只`, "success")
        return
      }
      let path: string | null = timestampName(format, currentBoard)
      if (isTauri() && !mobile && format === "html") {
        const { save } = await import("@tauri-apps/plugin-dialog")
        const selectedPath = await save({
          defaultPath: timestampName("html", currentBoard),
          filters: [{ name: "HTML", extensions: ["html"] }],
        })
        path = typeof selectedPath === "string" && selectedPath ? ensureTextExportExt(selectedPath, "html") : null
      }
      if (!path) return
      const result = await exportSnapshot(format, path, currentBoard, historyDateRef.current)
      if (!isTauri()) {
        await downloadExportedFile(result.path)
      }
      safeLog("info", "ui", `已导出 ${format.toUpperCase()} ${result.count} 只 → ${result.path}`)
      showBanner(
        mobile && isTauri() ? `已导出 ${result.count} 只 → ${result.path}` : `已导出 ${result.count} 只`,
        "success",
      )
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

  const handleCloseDrawer = useCallback(() => {
    setInspectedFallbackRow(null)
    setSelectedCode(null)
    setWatchSelectedCode(null)
  }, [setWatchSelectedCode])

  function dismissUpdate() {
    if (update?.latestVersion) {
      writeStorage(SKIP_VERSION_KEY, update.latestVersion)
      setSkippedVersion(update.latestVersion)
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
    handleOpenDeepseekSettingsFor("pick")
  }

  async function handleExportBackup(): Promise<string> {
    const [{ backupFilename, buildBackupPayload }, { downloadText }] = await Promise.all([
      import("./backup"),
      import("./files"),
    ])
    const payload = buildBackupPayload({
      watchlist,
      customPresets,
      settings,
      aiAnalyzeHistory: analyzeHistory,
      aiPickHistory: pickHistory,
    })
    const filename = backupFilename()
    const content = `${JSON.stringify(payload, null, 2)}\n`
    let savedLabel = filename
    if (isTauri()) {
      const mobile = isMobileApp(true)
      let targetPath = filename
      if (!mobile) {
        const { save } = await import("@tauri-apps/plugin-dialog")
        const picked = await save({
          defaultPath: filename,
          filters: [{ name: "JSON 备份", extensions: ["json"] }],
        })
        if (typeof picked !== "string" || !picked) {
          return "已取消导出备份"
        }
        targetPath = ensureTextExportExt(picked, "json")
      }
      savedLabel = await saveTextExport(targetPath, content)
    } else {
      downloadText(filename, content, "application/json;charset=utf-8")
    }
    const summary = `已导出 ${savedLabel}（${payload.watchlist.length} 只自选、${payload.customPresets.length} 套筛选方案、提示词，不含 API Key）`
    safeLog("info", "backup", summary)
    return summary
  }

  async function handleImportBackup(
    rawJson: string,
  ): Promise<{ message: string; nextSettings: SettingsView | null }> {
    const { chunkWatchInputs, parseBackupPayload, promptsToSettingsPatch } = await import("./backup")
    const parsed = parseBackupPayload(rawJson)
    let addedWatch = 0
    let skippedWatch = 0
    let mergedPresets = 0
    let promptsSaved = false
    let nextSettingsView: SettingsView | null = null
    try {
      if (parsed.watchlist.length > 0) {
        const chunks = chunkWatchInputs(parsed.watchlist)
        let latestView = null
        try {
          for (const batch of chunks) {
            const res = await batchAddWatchlist(batch)
            addedWatch += res.added
            skippedWatch += res.skipped.length
            latestView = res.view
          }
        } finally {
          if (latestView) {
            replaceWatchlistFromBackup(latestView.items, addedWatch > 0)
          }
        }
      }
      if (parsed.customPresets.length > 0) {
        const prev = customPresetsRef.current
        const seenNames = new Set(prev.map((p) => p.name))
        const seenIds = new Set(prev.map((p) => p.id))
        const additions: FilterPreset[] = []
        let seq = 0
        for (const preset of parsed.customPresets) {
          if (seenNames.has(preset.name)) continue
          seenNames.add(preset.name)
          let id = preset.id
          while (seenIds.has(id)) {
            seq += 1
            id = `custom_imp_${Date.now().toString(36)}_${seq}`
          }
          seenIds.add(id)
          additions.push(id === preset.id ? preset : { ...preset, id })
        }
        const capacity = Math.max(0, 24 - prev.length)
        const toAdd = additions.slice(0, capacity)
        mergedPresets = toAdd.length
        if (toAdd.length > 0) {
          const next = [...prev, ...toAdd]
          saveCustomPresets(next)
          setCustomPresets(next)
        }
      }
      const promptPatch = promptsToSettingsPatch(parsed.prompts)
      if (promptPatch) {
        nextSettingsView = await saveSettings(promptPatch)
        setSettings(nextSettingsView)
        promptsSaved = true
      }
      importHistories(parsed.aiAnalyzeHistory, parsed.aiPickHistory)
    } catch (err) {
      const doneParts: string[] = []
      if (addedWatch > 0) doneParts.push(`已导入自选 ${addedWatch} 只`)
      if (mergedPresets > 0) doneParts.push(`已合并方案 ${mergedPresets} 套`)
      if (promptsSaved) doneParts.push("已恢复提示词")
      const detail = errorMessage(err, "恢复备份失败")
      throw new Error(doneParts.length > 0 ? `${detail}（部分已完成：${doneParts.join("、")}）` : detail)
    }
    const msg = `恢复完成：自选新增 ${addedWatch} 只${skippedWatch > 0 ? `（跳过 ${skippedWatch} 只已存在或未通过校验）` : ""}，筛选方案 +${mergedPresets}${promptsSaved ? "，已恢复自定义提示词" : ""}`
    safeLog("info", "backup", msg)
    showBanner(msg, "success")
    return { message: msg, nextSettings: nextSettingsView }
  }

  const handleResetFilters = useCallback(() => {
    setSortDir("desc")
    if (pageRef.current === "strategy") {
      const def = getStrategy(strategyIdRef.current)
      setStrategyFilters((cur) => ({ ...STRATEGY_FILTERS, viewMode: cur.viewMode }))
      if (def.supportsPullbackToggle) setStrategyPullbackOnly(false)
      if (def.supportsAccelToggle) setStrategyIncludeAccel(false)
      return
    }
    setFilters((cur) => ({
      ...(boardRef.current === "lxsz" ? DEFAULT_FILTERS : ZT_FILTERS),
      viewMode: cur.viewMode,
    }))
  }, [setFilters])

  const handleClearAllFilters = useCallback(() => {
    setSortDir("desc")
    if (pageRef.current === "strategy") {
      const def = getStrategy(strategyIdRef.current)
      setStrategyFilters((cur) => ({
        ...CLEAR_FILTERS,
        sort: "strategyScore",
        viewMode: cur.viewMode,
      }))
      if (def.supportsPullbackToggle) setStrategyPullbackOnly(false)
      if (def.supportsAccelToggle) setStrategyIncludeAccel(false)
      return
    }
    setFilters((cur) => ({
      ...CLEAR_FILTERS,
      viewMode: cur.viewMode,
    }))
  }, [setFilters])

  const handleSortColumn = useCallback(
    (key: SortKey) => {
      if (filters.sort === key) {
        setSortDir((dir) => (dir === "desc" ? "asc" : "desc"))
        return
      }
      setSortDir("desc")
      setFilters((cur) => ({ ...cur, sort: key }))
    },
    [filters.sort, setFilters],
  )

  const handleSearchEnter = useCallback(() => {
    if (pageRef.current !== "watch" && orderedCodes.length > 0) {
      setSelectedCode(orderedCodes[0])
    }
  }, [orderedCodes])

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
    handleOpenRelease,
    dismissUpdate,
  })
  latestHandlersRef.current = {
    handleExport,
    handleStockPick,
    handleInstallUpdate,
    handleOpenRelease,
    dismissUpdate,
  }

  const handleCopyError = useCallback(
    () => showBanner("复制失败，请检查剪贴板权限", "error"),
    [showBanner],
  )
  const handleToggleAllIndustries = useCallback(() => setShowAllIndustries((v) => !v), [])
  const handleTogglePullback = useCallback(() => setStrategyPullbackOnly((v) => !v), [])
  const handleToggleAccel = useCallback(() => setStrategyIncludeAccel((v) => !v), [])
  const watchQuotesRef = useRef(watchQuotes)
  watchQuotesRef.current = watchQuotes
  const handleAnalyzeWatch = useCallback(
    (entry: Parameters<typeof watchEntryToRow>[0]) => {
      const row = watchEntryToRow(entry, watchQuotesRef.current[entry.code])
      const scene =
        entry.source === "zt" || entry.source === "jjzt" || entry.source === "lxsz"
          ? entry.source
          : "lxsz"
      void handleAnalyze(row, scene)
    },
    [handleAnalyze],
  )

  const handleExportStable = useCallback((fmt: "html" | "csv" | "json") => {
    void latestHandlersRef.current.handleExport(fmt)
  }, [])

  const handlePickStable = useCallback(() => {
    void latestHandlersRef.current.handleStockPick()
  }, [])

  const handleInstallUpdateStable = useCallback(() => {
    void latestHandlersRef.current.handleInstallUpdate()
  }, [])

  const handleOpenReleaseStable = useCallback((url?: string) => {
    void latestHandlersRef.current.handleOpenRelease(url)
  }, [])

  const handleLaterUpdate = useCallback(() => {
    setUpdateNotice(false)
  }, [])

  const dismissUpdateStable = useCallback(() => {
    latestHandlersRef.current.dismissUpdate()
  }, [])

  const bannerActionRef = useRef(banner.action)
  bannerActionRef.current = banner.action
  const handleBannerAction = useCallback(() => {
    const fn = bannerActionRef.current?.onClick
    handleDismissBanner()
    fn?.()
  }, [handleDismissBanner])

  // 排除 keyword / sort / viewMode，避免搜索键入、排序或切换卡片/表格视图穿透 memo(WorkspaceSidebar)。
  const sidebarFilters = useMemo<FilterState>(
    () => ({
      ...filters,
      keyword: "",
      sort: "days",
      viewMode: "cards",
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      filters.onlyHighlight,
      filters.industry,
      filters.exactDay,
      filters.minDays,
      filters.priceRange,
      filters.pctRange,
      filters.turnoverRange,
      filters.retailRange,
      filters.priceMin,
      filters.priceMax,
      filters.todayPctMin,
      filters.todayPctMax,
      filters.pctTotalMin,
      filters.pctTotalMax,
      filters.turnTotalMin,
      filters.turnTotalMax,
      filters.volumeRatioMin,
      filters.volumeRatioMax,
      filters.retailMin,
      filters.retailMax,
      filters.nearDayHigh,
      filters.excludeSt,
      filters.dailyPctDays,
      filters.dailyPctMin,
      filters.dailyPctMax,
      filters.recentUptrend,
      filters.uptrendWithPullback,
    ],
  )

  const useInlineInspector = isWideSplit && !isMobile
  const hasBlockingOverlay = Boolean(
    menu ||
      watchEditor ||
      moreFiltersOpen ||
      sectorHeatOpen ||
      aiHistoryOpen ||
      settingsOpen ||
      pickOpen ||
      analyzeOpen ||
      (!useInlineInspector && drawerItem),
  )
  const boardPull = usePullToRefresh({
    enabled: isMobile && page !== "watch" && !sidebarOpen && !hasBlockingOverlay,
    containerRef: workspaceMainRef,
    refreshing,
    onRefresh: handleLadderRefresh,
  })
  const watchPull = usePullToRefresh({
    enabled: isMobile && page === "watch" && !hasBlockingOverlay && watchlist.length > 0,
    containerRef: watchScrollRef,
    refreshing: quoteRefreshing,
    onRefresh: handleRefreshWatch,
  })
  const workspaceSwipe = useWorkspaceSwipe({
    enabled: isMobile && !sidebarOpen && !hasBlockingOverlay,
    containerRef: workspaceBodyRef,
    page,
    canOpenSidebar: page !== "watch",
    onOpenSidebar: () => setSidebarOpen(true),
    onChangePage: openPage,
  })
  const activeDailyPctDays = isDailyPctFilterActive(filters) ? filters.dailyPctDays : null
  const currentSelectedInOrder = page === "watch" ? watchSelectedCode : selectedCode
  const currentOrderIdx =
    currentSelectedInOrder && orderedCodes.length > 0
      ? orderedCodes.indexOf(currentSelectedInOrder)
      : -1
  // 停留 180ms 后静默预取相邻 ±1 只日 K 缓存，使 ↑↓ 切股与移动端左右滑切零骨架闪烁
  useEffect(() => {
    if (!drawerCode || currentOrderIdx < 0 || orderedCodes.length < 2) return
    const neighbors = [orderedCodes[currentOrderIdx + 1], orderedCodes[currentOrderIdx - 1]].filter(
      (c): c is string => Boolean(c) && !peekStockKline(c),
    )
    if (neighbors.length === 0) return
    const timer = window.setTimeout(() => {
      for (const code of neighbors) {
        void loadStockKline(code).catch(() => undefined)
      }
    }, 180)
    return () => window.clearTimeout(timer)
  }, [drawerCode, currentOrderIdx, orderedCodes])
  const drawerPositionLabel =
    currentOrderIdx >= 0 ? `${currentOrderIdx + 1}/${orderedCodes.length}` : undefined
  const orderedCodesRef = useRef(orderedCodes)
  orderedCodesRef.current = orderedCodes
  const currentOrderIdxRef = useRef(currentOrderIdx)
  currentOrderIdxRef.current = currentOrderIdx
  const hasDrawerPrev = currentOrderIdx > 0
  const hasDrawerNext = currentOrderIdx >= 0 && currentOrderIdx < orderedCodes.length - 1
  const handleDrawerPrev = useCallback(() => {
    const idx = currentOrderIdxRef.current
    const prevCode = orderedCodesRef.current[idx - 1]
    if (!prevCode) return
    if (pageRef.current === "watch") setWatchSelectedCode(prevCode)
    else setSelectedCode(prevCode)
  }, [setWatchSelectedCode])
  const handleDrawerNext = useCallback(() => {
    const idx = currentOrderIdxRef.current
    const nextCode = orderedCodesRef.current[idx + 1]
    if (!nextCode) return
    if (pageRef.current === "watch") setWatchSelectedCode(nextCode)
    else setSelectedCode(nextCode)
  }, [setWatchSelectedCode])
  const handleDrawerAnalyze = useCallback(
    (stock: StockRow) => {
      void handleAnalyze(stock)
    },
    [handleAnalyze],
  )
  const drawerItemRef = useRef(drawerItem)
  drawerItemRef.current = drawerItem
  const drawerWatchRef = useRef(drawerWatch)
  drawerWatchRef.current = drawerWatch
  const handleDrawerWatch = useCallback(() => {
    if (drawerItemRef.current) openWatchFromStock(drawerItemRef.current)
    else if (drawerWatchRef.current) handleEditWatch(drawerWatchRef.current)
  }, [handleEditWatch, openWatchFromStock])
  const handleDrawerRemoveWatch = useCallback(() => {
    const code = drawerWatchRef.current?.code
    if (code) void removeWatch(code).catch(() => undefined)
  }, [removeWatch])

  const inspectorNode = drawerItem ? (
    <FeatureErrorBoundary
      modal={!useInlineInspector}
      label="标的详情"
      resetKey={drawerCode}
      onReset={handleCloseDrawer}
    >
      <Suspense fallback={null}>
        <StockDrawer
          item={drawerItem}
          rule={rule}
          inline={useInlineInspector}
          dailyPctDays={page === "watch" ? null : activeDailyPctDays}
          recentUptrend={
            page !== "watch" &&
            (filters.recentUptrend || (isStrategyPage && strategyId === "recent-uptrend-pullback"))
          }
          onClose={handleCloseDrawer}
          onPrev={hasDrawerPrev ? handleDrawerPrev : undefined}
          onNext={hasDrawerNext ? handleDrawerNext : undefined}
          positionLabel={drawerPositionLabel}
          onAnalyze={handleDrawerAnalyze}
          analyzeLabel={page !== "watch" && board === "jjzt" ? "昨涨今红分析" : "AI 短线复盘"}
          watchEntry={drawerWatch}
          lastAiRecord={drawerCode ? latestAiByCode.get(drawerCode) ?? null : null}
          onOpenAiHistory={handleOpenAiHistory}
          onWatch={handleDrawerWatch}
          onRemoveWatch={drawerWatch ? handleDrawerRemoveWatch : undefined}
        />
      </Suspense>
    </FeatureErrorBoundary>
  ) : null

  const toolbarUpdate =
    update?.available && update.latestVersion !== skippedVersion ? update : null

  return (
    <div className="shell">
      <Toolbar
        settings={settings}
        page={page}
        strategyCount={strategyCounts[strategyId] ?? 0}
        watchCount={watchlist.length}
        watchAlertCount={watchAlertCount}
        keyword={filters.keyword}
        onKeywordChange={handleKeywordChange}
        onSearchEnter={handleSearchEnter}
        keywordRef={keywordRef}
        pickCandidateCount={activeSnapshotBoard === board ? filtered.length : 0}
        pickLoading={pickLoading}
        onPickStocks={handlePickStable}
        onOpenSectorHeat={handleOpenSectorHeat}
        canHistory={board !== "jjzt"}
        historyDate={historyDate}
        historyLoading={historyLoading}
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
        update={toolbarUpdate}
      />

      {bootError ? (
        <div className="refresh-banner is-visible is-error" role="alert">
          <span className="refresh-banner-text">{bootError}</span>
          <button
            type="button"
            className="refresh-banner-close"
            onClick={() => setBootError(null)}
            aria-label="关闭错误提示"
          >
            ✕
          </button>
        </div>
      ) : null}
      {updateNotice ? (
        <UpdateBanner
          info={update}
          installing={updateInstalling}
          onView={openAbout}
          onInstall={handleInstallUpdateStable}
          onOpenRelease={handleOpenReleaseStable}
          onLater={handleLaterUpdate}
          onSkipVersion={dismissUpdateStable}
        />
      ) : null}
      <RefreshBanner
        text={banner.text}
        tone={banner.tone}
        actionLabel={banner.action?.label}
        onAction={banner.action ? handleBannerAction : undefined}
        onDismiss={handleDismissBanner}
      />
      {watchAlertToast ? (
        <div className="refresh-banner is-visible is-alert" role="status">
          <span>{watchAlertToast}</span>
          <span className="update-banner-actions">
            {page !== "watch" ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setWatchAlertToast(null)
                  setWatchAlertFilterReq({ filter: "all", nonce: Date.now() })
                  openPage("watch")
                }}
              >
                前往自选查看
              </button>
            ) : null}
            <button type="button" className="btn" onClick={() => setWatchAlertToast(null)}>
              知道了
            </button>
          </span>
        </div>
      ) : null}

      <div ref={workspaceBodyRef} className="workspace-body">
        {workspaceSwipe.hint ? (
          <div
            className={`gesture-edge-pill is-${workspaceSwipe.hint.side}${workspaceSwipe.hint.ready ? " is-ready" : ""}`}
            aria-hidden="true"
          >
            {workspaceSwipe.hint.side === "left"
              ? `← ${workspaceSwipe.hint.label}`
              : `${workspaceSwipe.hint.label} →`}
          </div>
        ) : null}
        {page === "watch" ? (
          <main ref={watchScrollRef} className="workspace-watch-scroll">
            {isMobile ? (
              <div
                className={`ptr-indicator${watchPull.pulling ? " is-pulling" : ""}${watchPull.ready ? " is-ready" : ""}`}
                style={{ height: watchPull.pullY, opacity: Math.min(1, watchPull.pullY / 32) }}
                aria-hidden="true"
              >
                {watchPull.pullY > 0 ? (
                  <>
                    <span className="ptr-arrow">↓</span>
                    <span>{watchPull.ready ? "松手立即刷新现价" : "下拉刷新自选现价"}</span>
                  </>
                ) : null}
              </div>
            ) : null}
            <FeatureErrorBoundary label="自选池" onReset={() => openPage("lxsz")}>
              <Suspense fallback={<div className="empty-state-modern"><h3>正在加载自选池…</h3></div>}>
                <WatchlistPage
                  items={watchlist}
                  quotes={watchQuotes}
                  loaded={watchLoaded}
                  error={watchError}
                  refreshing={quoteRefreshing}
                  quoteError={quoteError}
                  selectedCode={watchSelectedCode}
                  requestedAlertFilter={watchAlertFilterReq}
                  onConsumeAlertFilter={handleConsumeWatchAlertFilter}
                  searchRef={keywordRef}
                  onAdd={handleAddWatch}
                  onEdit={handleEditWatch}
                  onRemove={removeWatch}
                  onBatchAdd={handleBatchAddWatch}
                  onBatchRemove={handleBatchRemoveWatch}
                  onBatchGroup={handleBatchGroupWatch}
                  onOpen={handleOpenWatch}
                  onAnalyze={handleAnalyzeWatch}
                  onRefresh={handleRefreshWatch}
                  onRetry={handleRetryWatch}
                  onOpenPage={openPage}
                  onVisibleCodesChange={setWatchVisibleCodes}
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
              filters={sidebarFilters}
              rule={rule}
              customPresets={customPresets}
              days={days}
              dayCounts={faceted.dayCounts}
              dayTotal={faceted.dayTotal}
              industryTotal={faceted.industryTotal}
              filteredCount={filtered.length}
              industries={industries}
              totalIndustryCount={totalIndustryCount}
              showAllIndustries={showAllIndustries}
              onToggleAllIndustries={handleToggleAllIndustries}
              activeMoreCount={activeMoreCount}
              hasActiveFilters={sidebarHasClearableFilters}
              autoRefreshSec={autoRefreshSec}
              autoRefreshAnytime={autoRefreshAnytime}
              autoRefreshStatus={autoRefreshState.status}
              autoRefreshDueAt={autoRefreshState.dueAt}
              showLogBar={logOpen}
              onChangeFilters={handleChangeFilters}
              onResetFilters={handleClearAllFilters}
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

            <div
              ref={workspaceMainRef}
              className="workspace-main"
              onScroll={(e) => {
                const shouldShow = e.currentTarget.scrollTop > 560
                setShowBackToTop((prev) => (prev === shouldShow ? prev : shouldShow))
              }}
            >
              {isMobile ? (
                <div
                  className={`ptr-indicator${boardPull.pulling ? " is-pulling" : ""}${boardPull.ready ? " is-ready" : ""}`}
                  style={{ height: boardPull.pullY, opacity: Math.min(1, boardPull.pullY / 32) }}
                  aria-hidden="true"
                >
                  {boardPull.pullY > 0 ? (
                    <>
                      <span className="ptr-arrow">↓</span>
                      <span>{boardPull.ready ? "松手立即同步行情" : "下拉刷新最新行情"}</span>
                    </>
                  ) : null}
                </div>
              ) : null}
              {isStrategyPage ? (
                <StrategyBar
                  activeId={strategyId}
                  counts={strategyCounts}
                  sourceTotals={sourceTotals}
                  hasChipMetrics={chipCoverage.hasChipMetrics}
                  maxSampleDays={chipCoverage.maxSampleDays}
                  uptrendWithPullback={strategyPullbackOnly}
                  includeBreakoutAccel={strategyIncludeAccel}
                  loading={snapshotLoading || historyLoading}
                  historyDate={historyDate}
                  refreshing={refreshing || historyLoading || snapshotLoading}
                  onSelect={handleSelectStrategy}
                  onTogglePullback={handleTogglePullback}
                  onToggleAccel={handleToggleAccel}
                  onRefresh={handleLadderRefresh}
                />
              ) : null}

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
                    {!sidebarOpen && sidebarHasClearableFilters ? (
                      <span className="sidebar-filter-badge" aria-label="已有筛选生效">
                        {Math.max(
                          1,
                          activeMoreCount +
                            (filters.onlyHighlight ? 1 : 0) +
                            (filters.industry !== "all" ? 1 : 0) +
                            (filters.exactDay !== null ? 1 : 0) +
                            (filters.minDays > 0 ? 1 : 0) +
                            (filters.recentUptrend ? 1 : 0) +
                            (filters.nearDayHigh ? 1 : 0) +
                            (!filters.excludeSt ? 1 : 0),
                        )}
                      </span>
                    ) : null}
                  </button>

                  <span className="result-counter">
                    {isStrategyPage ? (
                      <>
                        <b>{filtered.length}</b> / {strategyMatchedRows.length} 只
                        {strategyMatchedRows.length !== activeSnapshot.count ? (
                          <span className="muted"> (全池 {activeSnapshot.count})</span>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <b>{filtered.length}</b> / {activeSnapshot.count} 只
                      </>
                    )}
                  </span>

                  <div className="active-filter-pills">
                    {!filters.excludeSt ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ excludeSt: true })}
                      >
                        含 ST ✕
                      </button>
                    ) : null}
                    {filters.recentUptrend ? (
                      <>
                        <button
                          type="button"
                          className="active-pill is-trend"
                          onClick={() =>
                            handleChangeFilters({ recentUptrend: false, uptrendWithPullback: false })
                          }
                          title="点击关闭近期上涨趋势筛选"
                        >
                          近期上涨趋势(3-5日) ✕
                        </button>
                        {filters.uptrendWithPullback ? (
                          <button
                            type="button"
                            className="active-pill is-trend"
                            onClick={() => handleChangeFilters({ uptrendWithPullback: false })}
                          >
                            仅含回调 ✕
                          </button>
                        ) : null}
                      </>
                    ) : null}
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
                        {filters.exactDay === 0 && board === "lxsz"
                          ? "今日平/跌"
                          : `${filters.exactDay}${board === "lxsz" ? "天" : "板"}`}{" "}
                        ✕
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
                    {filters.todayPctMin !== null || filters.todayPctMax !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ todayPctMin: null, todayPctMax: null })}
                      >
                        {filters.todayPctMin === 0 && filters.todayPctMax === null
                          ? "今日红盘"
                          : formatRangeChip("今日涨幅", filters.todayPctMin, filters.todayPctMax, "%")}{" "}
                        ✕
                      </button>
                    ) : null}
                    {isDailyPctFilterActive(filters) ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() =>
                          handleChangeFilters({
                            dailyPctDays: null,
                            dailyPctMin: null,
                            dailyPctMax: null,
                          })
                        }
                      >
                        {formatDailyPctFilterLabel(filters)} ✕
                      </button>
                    ) : null}
                    {filters.retailRange !== "all" ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ retailRange: "all" })}
                      >
                        {filters.retailRange === "out"
                          ? "散户净流出"
                          : filters.retailRange === "in"
                            ? "散户净流入"
                            : `散户 ${filters.retailRange}%`}{" "}
                        ✕
                      </button>
                    ) : null}
                    {filters.retailMin !== null || filters.retailMax !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ retailMin: null, retailMax: null })}
                      >
                        {formatRangeChip("散户", filters.retailMin, filters.retailMax, "%")} ✕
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
                    {filters.priceMin !== null || filters.priceMax !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ priceMin: null, priceMax: null })}
                      >
                        {formatRangeChip("股价", filters.priceMin, filters.priceMax, "元")} ✕
                      </button>
                    ) : null}
                    {filters.pctRange !== "all" ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ pctRange: "all" })}
                      >
                        均涨 {filters.pctRange}% ✕
                      </button>
                    ) : null}
                    {filters.turnoverRange !== "all" ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ turnoverRange: "all" })}
                      >
                        均换 {filters.turnoverRange}% ✕
                      </button>
                    ) : null}
                    {filters.volumeRatioMin !== null || filters.volumeRatioMax !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ volumeRatioMin: null, volumeRatioMax: null })}
                      >
                        {formatRangeChip("量比", filters.volumeRatioMin, filters.volumeRatioMax, "倍")} ✕
                      </button>
                    ) : null}
                    {filters.pctTotalMin !== null || filters.pctTotalMax !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ pctTotalMin: null, pctTotalMax: null })}
                      >
                        {formatRangeChip("累计涨", filters.pctTotalMin, filters.pctTotalMax, "%")} ✕
                      </button>
                    ) : null}
                    {filters.turnTotalMin !== null || filters.turnTotalMax !== null ? (
                      <button
                        type="button"
                        className="active-pill"
                        onClick={() => handleChangeFilters({ turnTotalMin: null, turnTotalMax: null })}
                      >
                        {formatRangeChip("累计换", filters.turnTotalMin, filters.turnTotalMax, "%")} ✕
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="stage-subbar-right">
                  {filtersActive ? (
                    <button type="button" className="reset-link-btn" onClick={handleResetFilters}>
                      重置
                    </button>
                  ) : null}
                  <span className="kbd-nav-hint" title="方向键 ↑↓ 切股 · W 加入自选">
                    ↑↓ 切股 · W 自选
                  </span>

                  <div className="sort-cluster">
                    <select
                      className="terminal-select"
                      aria-label="选择排序方式"
                      value={filters.sort}
                      onChange={(e) => {
                        setSortDir("desc")
                        handleChangeFilters({ sort: e.target.value as SortKey })
                      }}
                    >
                      {isStrategyPage ? <option value="strategyScore">按策略契合度</option> : null}
                      {isStrategyPage ? <option value="profitRatio">按筹码获利盘</option> : null}
                      {board === "zt" || (isStrategyPage && strategyId === "zt-strong-first-board") ? (
                        <option value="firstSeal">按首次封板</option>
                      ) : null}
                      {board === "jjzt" || (isStrategyPage && strategyId === "jjzt-open-red") ? (
                        <option value="openGainPct">按今开涨幅</option>
                      ) : null}
                      <option value="days">按梯队天数</option>
                      <option value="trendPct">按近期趋势涨幅</option>
                      <option value="pct">按累计涨幅</option>
                      <option value="todayPct">按今日涨幅</option>
                      <option value="bodyPct">按实体涨幅</option>
                      <option value="avgPct">按日均涨幅</option>
                      <option value="todayTurnover">按今日换手</option>
                      <option value="avgTurnover">按日均换手</option>
                      <option value="volumeRatio">按量比</option>
                      <option value="retail">按散户指数</option>
                      <option value="price">按现价</option>
                      <option value="close">按收盘价</option>
                    </select>
                    <button
                      type="button"
                      className={`sort-dir-btn${sortDir === "asc" ? " is-asc" : ""}`}
                      onClick={() => setSortDir((dir) => (dir === "desc" ? "asc" : "desc"))}
                      aria-label={sortDir === "desc" ? "当前降序，点击切换升序" : "当前升序，点击切换降序"}
                      title={sortDir === "desc" ? "降序（点击切换升序）" : "升序（点击切换降序）"}
                    >
                      {sortDir === "desc" ? "↓" : "↑"}
                    </button>
                  </div>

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
                    board={board}
                    dates={historyDates}
                    selectedDate={historyDate}
                    loading={historyLoading}
                    diffOpen={historyDiffOpen}
                    diffLoading={historyDiffLoading}
                    diff={historyDiff}
                    onChangeDate={handleChangeHistoryDate}
                    onToggleDiff={handleToggleHistoryDiff}
                    onSelectStock={setSelectedCode}
                    onExit={handleExitHistory}
                  />
                </Suspense>
              ) : null}

              <main
                ref={stageScrollRef}
                className="stage-scroll"
                onScroll={(e) => {
                  const shouldShow = e.currentTarget.scrollTop > 560
                  setShowBackToTop((prev) => (prev === shouldShow ? prev : shouldShow))
                }}
              >
                <Ladder
                  rows={activeSnapshot.rows}
                  filtered={filtered}
                  viewMode={filters.viewMode}
                  rule={rule}
                  selectedCode={selectedCode}
                  loading={snapshotLoading || historyLoading}
                  refreshing={refreshing || historyLoading || snapshotLoading}
                  sortKey={filters.sort}
                  sortDir={sortDir}
                  onSortColumn={handleSortColumn}
                  onCopyError={handleCopyError}
                  onRefresh={handleLadderRefresh}
                  onReset={handleClearAllFilters}
                  onSelect={setSelectedCode}
                  onContextStock={handleContextStock}
                  board={board}
                  dailyPctDays={activeDailyPctDays}
                  recentUptrend={filters.recentUptrend}
                  strategyId={isStrategyPage ? strategyId : null}
                  strategyPullbackOnly={strategyPullbackOnly}
                  strategyIncludeAccel={strategyIncludeAccel}
                  precomputedGroups={cardGroups}
                  watchedCodes={watchedCodes}
                  onWatch={openWatchFromStock}
                />
              </main>
              {showBackToTop ? (
                <button
                  type="button"
                  className="back-to-top-btn"
                  onClick={() => {
                    stageScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })
                    workspaceMainRef.current?.scrollTo({ top: 0, behavior: "smooth" })
                  }}
                  title="回到榜单顶部"
                  aria-label="回到顶部"
                >
                  ↑ 顶部
                </button>
              ) : null}
            </div>
          </>
        )}

        {useInlineInspector ? inspectorNode : null}
      </div>

      {!useInlineInspector ? inspectorNode : null}

      {moreFiltersOpen ? (
        <FeatureErrorBoundary modal label="高级筛选" onReset={() => setMoreFiltersOpen(false)}>
          <Suspense fallback={null}>
            <MoreFilters
              open={moreFiltersOpen}
              onClose={() => setMoreFiltersOpen(false)}
              filters={filters}
              rule={rule}
              matchCount={filtered.length}
              totalCount={isStrategyPage ? strategyMatchedRows.length : activeSnapshot.count}
              onChange={handleChangeFilters}
              onRuleChange={(patch) => setRule((cur) => ({ ...cur, ...patch }))}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}

      {sectorHeatOpen && page !== "watch" ? (
        <FeatureErrorBoundary modal label="板块热度透视" onReset={() => setSectorHeatOpen(false)}>
          <Suspense fallback={null}>
            <SectorHeatModal
              open={sectorHeatOpen}
              rows={isStrategyPage ? strategyMatchedRows : activeSnapshot.rows}
              rule={rule}
              board={board}
              isStrategy={isStrategyPage}
              activeIndustry={filters.industry}
              onSelectIndustry={handleSelectIndustry}
              onSelectStock={setSelectedCode}
              onClose={() => setSectorHeatOpen(false)}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      {aiHistoryOpen ? (
        <FeatureErrorBoundary modal label="AI 复盘档案" onReset={() => setAiHistoryOpen(false)}>
          <Suspense fallback={null}>
            <AiHistoryModal
              open={aiHistoryOpen}
              initialKeyword={aiHistoryKeyword}
              analyzeRecords={analyzeHistory}
              pickRecords={pickHistory}
              onReopenAnalyze={handleReopenAnalyzeRecord}
              onDeleteAnalyze={handleDeleteAnalyzeRecord}
              onClearAnalyze={handleClearAnalyzeRecords}
              onReopenPick={handleReopenPickRecord}
              onDeletePick={handleDeletePickRecord}
              onClearPick={handleClearPickRecords}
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
        <FeatureErrorBoundary modal label="AI 短线分析" onReset={handleCloseAnalyze}>
          <Suspense fallback={null}>
            <AnalyzeFloat
              open={analyzeOpen}
              loading={analyzeLoading}
              streamText={analyzeStreamText}
              error={analyzeError}
              result={analyzeResult}
              title={analyzeTitle}
              board={analyzeBoard}
              trapFocus={isMobile || (!useInlineInspector && drawerItem != null)}
              onClose={handleCloseAnalyze}
              onCancel={handleCancelAnalyze}
              onRetry={handleRetryAnalyze}
            />
          </Suspense>
        </FeatureErrorBoundary>
      ) : null}
      {pickOpen ? (
        <FeatureErrorBoundary modal label="AI 快速选股" onReset={() => setPickOpen(false)}>
          <Suspense fallback={null}>
            <StockPickModal
              open={pickOpen}
              loading={pickLoading}
              startedAt={pickStartedAt}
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
                const normalized = normalizeStockCode(code) || code.trim()
                const fallbackRow: StockRow | null = item
                  ? {
                      ...item,
                      股票代码: item["股票代码"] || normalized,
                    }
                  : normalized
                    ? { 股票代码: normalized, 股票简称: normalized }
                    : null
                if (historyDateRef.current) {
                  if (boardRef.current === scene) {
                    const hit = activeSnapshot.rows.find(
                      (r) => normalizeStockCode(r["股票代码"]) === normalized,
                    )
                    if (hit) {
                      setInspectedFallbackRow(null)
                      setSelectedCode(hit["股票代码"])
                      return
                    }
                  }
                  handleExitHistory()
                }
                const staysOnStrategy = pageRef.current === "strategy" && boardRef.current === scene
                if (!staysOnStrategy && pageRef.current !== scene) {
                  openPage(scene)
                  const cached = snapshotCacheRef.current[scene]
                  if (cached) {
                    const hit = cached.rows.find((r) => normalizeStockCode(r["股票代码"]) === normalized)
                    if (hit) {
                      setInspectedFallbackRow(null)
                      setSelectedCode(hit["股票代码"])
                    } else if (fallbackRow) {
                      setInspectedFallbackRow(fallbackRow)
                      setSelectedCode(fallbackRow["股票代码"])
                    } else {
                      showBanner(`该标的（${normalized}）当前不在榜单中`, "error")
                    }
                    return
                  }
                  pendingInspectRef.current = {
                    board: scene,
                    code: normalized,
                    fallbackItem: fallbackRow ?? undefined,
                  }
                  return
                }
                const hit = snapshot.rows.find((r) => normalizeStockCode(r["股票代码"]) === normalized)
                if (hit) {
                  setInspectedFallbackRow(null)
                  setSelectedCode(hit["股票代码"])
                } else if (fallbackRow) {
                  setInspectedFallbackRow(fallbackRow)
                  setSelectedCode(fallbackRow["股票代码"])
                } else {
                  showBanner(`该标的（${normalized}）当前不在榜单中`, "error")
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
        <FeatureErrorBoundary modal label="自选编辑" onReset={() => setWatchEditor(null)}>
          <Suspense fallback={null}>
            <WatchlistEditor
              open={watchEditor != null}
              mode={watchEditor.mode}
              session={watchEditorSession}
              initial={watchEditor.draft}
              liveQuote={watchQuotes[watchEditor.draft.code] ?? null}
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
        <FeatureErrorBoundary modal label="系统设置" onReset={() => setSettingsOpen(false)}>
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
              onExportBackup={handleExportBackup}
              onImportBackup={handleImportBackup}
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
