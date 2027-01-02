import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import "./WatchlistPage.css"
import type { RefObject } from "react"
import type { BoardKind } from "../types"
import { pctClass } from "../stock"
import { TonghuashunButton } from "./TonghuashunButton"
import {
  EMPTY_WATCH_QUERY,
  WATCH_COLUMNS,
  WATCH_PREFS_KEY,
  applyWatchQuery,
  columnById,
  defaultWatchPrefs,
  exportHeader,
  formatWatchCell,
  loadWatchPrefs,
  moveColumn,
  serializeWatchPrefs,
  toggleColumn,
  visibleColumns,
  watchCell,
  watchExportFilename,
  watchGroupOptions,
  watchIndustryOptions,
  watchMarketOptions,
  type WatchAlertFilter,
  type WatchColumnId,
  type WatchPnlFilter,
  type WatchPrefs,
  type WatchQuery,
  type WatchRangeKey,
} from "../watchView"
import {
  WATCH_GROUP_MAX,
  WATCH_GROUP_PRESETS,
  changeSinceAdded,
  countWatchAlerts,
  displayedIndustry,
  formatAlertSummary,
  formatAmount,
  formatSignedPct,
  formatWatchPrice,
  parseWatchSort,
  sortWatchEntries,
  sourceLabel,
  watchAlertLabel,
  watchAlertStatus,
  watchMarketLabel,
  watchSortValue,
  type BatchWatchAddResult,
  type WatchEntry,
  type WatchInput,
  type WatchQuote,
  type WatchSortDir,
  type WatchSortKey,
} from "../watchlist"

const WatchlistBatchModal = lazy(() =>
  import("./WatchlistBatchModal").then((m) => ({ default: m.WatchlistBatchModal })),
)

type Props = {
  items: WatchEntry[]
  quotes: Record<string, WatchQuote | undefined>
  loaded: boolean
  error: string | null
  refreshing: boolean
  quoteError: string | null
  selectedCode?: string | null
  requestedAlertFilter?: { filter: WatchAlertFilter; nonce: number } | null
  onConsumeAlertFilter?: () => void
  searchRef?: RefObject<HTMLInputElement | null>
  onAdd: () => void
  onEdit: (entry: WatchEntry) => void
  onRemove: (code: string) => void | Promise<void>
  onBatchAdd?: (items: WatchInput[], prefetchedQuotes?: WatchQuote[]) => Promise<BatchWatchAddResult>
  onBatchRemove?: (codes: string[]) => Promise<void>
  onBatchGroup?: (codes: string[], group: string) => Promise<void>
  onOpen: (entry: WatchEntry) => void
  onAnalyze?: (entry: WatchEntry) => void
  onRefresh: () => void
  onRetry: () => void
  onOpenPage: (page: BoardKind) => void
  onVisibleCodesChange?: (codes: string[]) => void
}

const SORTS: Array<[string, string]> = [
  ["addedDate:desc", "自选日期 · 新到旧"],
  ["addedDate:asc", "自选日期 · 旧到新"],
  ["alert:desc", "价格提醒 · 优先触发"],
  ["change:desc", "自选以来 · 涨幅高"],
  ["change:asc", "自选以来 · 跌幅深"],
  ["todayPct:desc", "今日涨跌 · 高到低"],
  ["todayPct:asc", "今日涨跌 · 低到高"],
  ["price:desc", "现价 · 高到低"],
  ["price:asc", "现价 · 低到高"],
  ["addedPrice:desc", "自选价格 · 高到低"],
  ["addedPrice:asc", "自选价格 · 低到高"],
  ["riseDays:desc", "连涨天数 · 多到少"],
  ["riseDays:asc", "连涨天数 · 少到多"],
  ["group:asc", "分组"],
  ["name:asc", "名称"],
  ["code:asc", "代码"],
  ["reason:asc", "原因"],
]

const RANGE_COLUMNS = WATCH_COLUMNS.filter((column) => column.range)
const EXPORT_FILENAME_SAMPLE = watchExportFilename(new Date(2000, 0, 2, 3, 4, 5)).replace(
  "20000102_030405",
  "日期_时间",
)

function readStoredPrefs(): { prefs: WatchPrefs; repaired: boolean } {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(WATCH_PREFS_KEY)
  } catch {
    raw = null
  }
  const width = typeof window === "undefined" ? 1200 : window.innerWidth
  return loadWatchPrefs(raw, width <= 860 ? "cards" : "list")
}

function storePrefs(prefs: WatchPrefs) {
  try {
    localStorage.setItem(WATCH_PREFS_KEY, serializeWatchPrefs(prefs))
  } catch {
    /* 偏好写不进去时仍使用当前内存配置，不改自选记录。 */
  }
}

function hasActiveTextSelection(): boolean {
  if (typeof window === "undefined") return false
  const sel = window.getSelection?.()
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0)
}

export const WatchlistPage = memo(function WatchlistPage({
  items,
  quotes,
  loaded,
  error,
  refreshing,
  quoteError,
  selectedCode = null,
  requestedAlertFilter = null,
  onConsumeAlertFilter,
  searchRef,
  onAdd,
  onEdit,
  onRemove,
  onBatchAdd,
  onBatchRemove,
  onBatchGroup,
  onOpen,
  onAnalyze,
  onRefresh,
  onRetry,
  onOpenPage,
  onVisibleCodesChange,
}: Props) {
  const [initialState] = useState(readStoredPrefs)
  const [prefs, setPrefs] = useState<WatchPrefs>(initialState.prefs)
  const [query, setQuery] = useState<WatchQuery>(EMPTY_WATCH_QUERY)
  const [sortKey, setSortKey] = useState<WatchSortKey>("addedDate")
  const [sortDir, setSortDir] = useState<WatchSortDir>("desc")
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportScope, setExportScope] = useState<"all" | "filtered">("filtered")
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null)
  const [pendingCode, setPendingCode] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const removingRef = useRef(false)
  const lastVisibleCodesKeyRef = useRef("")
  const [copiedCode, setCopiedCode] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopyCode = useCallback(async (code: string) => {
    let ok = false
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(code)
        ok = true
      } catch {
        // fallback below
      }
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea")
        ta.value = code
        ta.setAttribute("readonly", "")
        ta.style.position = "fixed"
        ta.style.opacity = "0"
        ta.style.pointerEvents = "none"
        document.body.appendChild(ta)
        ta.select()
        ok = document.execCommand("copy")
        document.body.removeChild(ta)
      } catch {
        ok = false
      }
    }
    if (!ok) return
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    setCopiedCode(code)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopiedCode((cur) => (cur === code ? null : cur))
    }, 1400)
  }, [])
  const [batchModalOpen, setBatchModalOpen] = useState(false)
  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(() => new Set())
  const [batchGroupDraft, setBatchGroupDraft] = useState("")
  const [batchConfirmRemove, setBatchConfirmRemove] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (initialState.repaired) storePrefs(initialState.prefs)
  }, [initialState])

  const existingCodes = useMemo(() => new Set(items.map((item) => item.code)), [items])

  useEffect(() => {
    setSelectedCodes((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<string>()
      for (const code of prev) {
        if (existingCodes.has(code)) next.add(code)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [existingCodes])

  const columns = useMemo(() => visibleColumns(prefs), [prefs])
  const filtered = useMemo(() => applyWatchQuery(items, quotes, query), [items, quotes, query])
  const visible = useMemo(
    () => sortWatchEntries(filtered.items, quotes, sortKey, sortDir),
    [filtered.items, quotes, sortKey, sortDir],
  )
  const sortedAll = useMemo(
    () => (exportOpen ? sortWatchEntries(items, quotes, sortKey, sortDir) : []),
    [exportOpen, items, quotes, sortKey, sortDir],
  )
  const markets = useMemo(() => watchMarketOptions(items), [items])
  const industries = useMemo(() => watchIndustryOptions(items, quotes), [items, quotes])
  const groups = useMemo(() => watchGroupOptions(items), [items])
  const { groupCounts, ungroupedCount } = useMemo(() => {
    const counts = new Map<string, number>()
    let ungrouped = 0
    for (const item of items) {
      const g = (item.group || "").trim()
      if (g) counts.set(g, (counts.get(g) ?? 0) + 1)
      else ungrouped += 1
    }
    return { groupCounts: counts, ungroupedCount: ungrouped }
  }, [items])
  const hasUngrouped = groups.length > 0 && ungroupedCount > 0

  const alerts = useMemo(() => countWatchAlerts(items, quotes), [items, quotes])
  const activeAlertFilter: WatchAlertFilter =
    query.alertFilter || (query.onlyAlerts ? "all" : "")
  const activePnlFilter: WatchPnlFilter = query.pnlFilter || ""

  const {
    above,
    below,
    avgReturn,
    winRate,
    avgToday,
    todayUp,
    todayDown,
    alertConfiguredCount,
  } = useMemo(() => {
    let upCount = 0
    let downCount = 0
    let retSum = 0
    let retCount = 0
    let todaySum = 0
    let todayCount = 0
    let tUp = 0
    let tDown = 0
    let configured = 0
    for (const item of items) {
      if (item.targetPrice != null || item.stopPrice != null) configured += 1
      const q = quotes[item.code]
      const delta = changeSinceAdded(item.addedPrice, q?.price)
      if (delta != null) {
        retSum += delta
        retCount += 1
        if (delta > 0) upCount += 1
        else if (delta < 0) downCount += 1
      }
      if (q?.changePct != null && Number.isFinite(q.changePct)) {
        todaySum += q.changePct
        todayCount += 1
        if (q.changePct > 0) tUp += 1
        else if (q.changePct < 0) tDown += 1
      }
    }
    return {
      above: upCount,
      below: downCount,
      avgReturn: retCount > 0 ? retSum / retCount : null,
      winRate: retCount > 0 ? Math.round((upCount / retCount) * 100) : null,
      avgToday: todayCount > 0 ? todaySum / todayCount : null,
      todayUp: tUp,
      todayDown: tDown,
      alertConfiguredCount: configured,
    }
  }, [items, quotes])

  useEffect(() => {
    if (!requestedAlertFilter?.nonce) return
    setQuery((prev) => ({
      ...prev,
      alertFilter: requestedAlertFilter.filter,
      onlyAlerts: requestedAlertFilter.filter === "all",
    }))
    onConsumeAlertFilter?.()
  }, [requestedAlertFilter, onConsumeAlertFilter])

  useEffect(() => {
    if (!selectedCode || typeof document === "undefined") return
    const safeCode =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(selectedCode)
        : selectedCode.replace(/["\\]/g, "\\$&")
    document
      .querySelector<HTMLElement>(`.watch-page [data-stock-code="${safeCode}"]`)
      ?.scrollIntoView?.({ block: "nearest" })
  }, [selectedCode])

  useEffect(() => {
    if (!onVisibleCodesChange) return
    const codes = visible.map((item) => item.code)
    const key = codes.join(",")
    if (key === lastVisibleCodesKeyRef.current) return
    lastVisibleCodesKeyRef.current = key
    onVisibleCodesChange(codes)
  }, [visible, onVisibleCodesChange])

  useEffect(() => {
    setQuery((prev) => {
      let changed = false
      const next = { ...prev }
      if (prev.group && prev.group !== "__ungrouped__" && !groups.includes(prev.group)) {
        next.group = ""
        changed = true
      } else if (prev.group === "__ungrouped__" && !hasUngrouped) {
        next.group = ""
        changed = true
      }
      if (prev.industry && !industries.includes(prev.industry)) {
        next.industry = ""
        changed = true
      }
      if (prev.market && !markets.includes(prev.market)) {
        next.market = ""
        changed = true
      }
      const curAlert: WatchAlertFilter = prev.alertFilter || (prev.onlyAlerts ? "all" : "")
      if (
        (curAlert === "all" && alerts.total === 0) ||
        (curAlert === "hit-target" && alerts.target === 0) ||
        (curAlert === "hit-stop" && alerts.stop === 0)
      ) {
        next.alertFilter = ""
        next.onlyAlerts = false
        changed = true
      }
      if (
        (prev.pnlFilter === "profit" && above === 0) ||
        (prev.pnlFilter === "loss" && below === 0)
      ) {
        next.pnlFilter = ""
        changed = true
      }
      return changed ? next : prev
    })
  }, [groups, hasUngrouped, industries, markets, alerts.total, alerts.target, alerts.stop, above, below])

  const effectiveExportScope = exportScope === "filtered" && visible.length === 0 ? "all" : exportScope
  const exportCount = effectiveExportScope === "all" ? items.length : visible.length
  const activeRangeCount = useMemo(
    () =>
      Object.values(query.ranges).filter((r) => Boolean(r && (r.min.trim() || r.max.trim()))).length,
    [query.ranges],
  )
  const hasWatchChipFilter = useMemo(
    () =>
      Boolean(
        query.market ||
          query.industry ||
          query.group ||
          activeAlertFilter ||
          activePnlFilter ||
          activeRangeCount > 0,
      ),
    [query.market, query.industry, query.group, activeAlertFilter, activePnlFilter, activeRangeCount],
  )
  const visibleCodeSet = useMemo(() => new Set(visible.map((item) => item.code)), [visible])
  const visibleSelectedCodes = useMemo(
    () => [...selectedCodes].filter((code) => visibleCodeSet.has(code)),
    [selectedCodes, visibleCodeSet],
  )
  const visibleSelectedKey = visibleSelectedCodes.join(",")

  useEffect(() => {
    setBatchConfirmRemove(false)
  }, [visibleSelectedKey])

  useEffect(() => {
    setPendingCode((cur) =>
      cur && (!existingCodes.has(cur) || !visibleCodeSet.has(cur)) ? null : cur,
    )
  }, [existingCodes, visibleCodeSet])
  const hiddenSelectedCount = selectedCodes.size - visibleSelectedCodes.length
  const allVisibleSelected =
    visible.length > 0 && visible.every((item) => selectedCodes.has(item.code))
  const sortValue = watchSortValue(sortKey, sortDir)
  const sortOptions = SORTS.some(([value]) => value === sortValue)
    ? SORTS
    : [[sortValue, `${columnLabel(sortKey)} · ${sortDir === "asc" ? "升序" : "降序"}`], ...SORTS] as Array<[string, string]>

  const commitPrefs = useCallback((updater: (prev: WatchPrefs) => WatchPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev)
      storePrefs(next)
      return next
    })
  }, [])

  function toggleAlertFilter(target: Exclude<WatchAlertFilter, "">) {
    setQuery((prev) => {
      const cur: WatchAlertFilter = prev.alertFilter || (prev.onlyAlerts ? "all" : "")
      const next: WatchAlertFilter = cur === target ? "" : target
      return { ...prev, alertFilter: next, onlyAlerts: next === "all" }
    })
  }

  function togglePnlFilter(target: Exclude<WatchPnlFilter, "">) {
    setQuery((prev) => ({
      ...prev,
      pnlFilter: prev.pnlFilter === target ? "" : target,
    }))
  }

  function togglePanel(which: "filters" | "columns" | "export") {
    if (which === "filters") {
      setFiltersOpen((v) => !v)
      setColumnsOpen(false)
      setExportOpen(false)
    } else if (which === "columns") {
      setColumnsOpen((v) => !v)
      setFiltersOpen(false)
      setExportOpen(false)
    } else {
      setExportNote(null)
      setExportScope(visible.length === 0 ? "all" : "filtered")
      setExportOpen((v) => !v)
      setFiltersOpen(false)
      setColumnsOpen(false)
    }
  }

  function toggleSort(key: WatchSortKey) {
    if (sortKey === key) {
      setSortDir((dir) => (dir === "asc" ? "desc" : "asc"))
      return
    }
    setSortKey(key)
    setSortDir(
      key === "name" ||
        key === "code" ||
        key === "group" ||
        key === "reason" ||
        key === "market" ||
        key === "industry" ||
        key === "source"
        ? "asc"
        : "desc",
    )
  }

  function resetQuery() {
    setQuery(EMPTY_WATCH_QUERY)
  }

  const toggleSelectCode = useCallback((code: string) => {
    setBatchConfirmRemove(false)
    setSelectedCodes((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }, [])

  const toggleSelectAllVisible = useCallback(() => {
    setBatchConfirmRemove(false)
    setSelectedCodes((prev) => {
      const allOn = visible.length > 0 && visible.every((item) => prev.has(item.code))
      const next = new Set(prev)
      if (allOn) {
        for (const item of visible) next.delete(item.code)
      } else {
        for (const item of visible) next.add(item.code)
      }
      return next
    })
  }, [visible])

  async function runBatchGroup(groupName: string) {
    if (!onBatchGroup || visibleSelectedCodes.length === 0 || batchBusy) return
    const targetCodes = [...visibleSelectedCodes]
    setBatchBusy(true)
    try {
      await onBatchGroup(targetCodes, groupName.trim())
      if (mountedRef.current) {
        setBatchGroupDraft("")
        const done = new Set(targetCodes)
        setSelectedCodes((prev) => {
          const next = new Set(prev)
          for (const c of done) next.delete(c)
          return next
        })
      }
    } catch {
      /* 上层已通过 banner 提示失败 */
    } finally {
      if (mountedRef.current) setBatchBusy(false)
    }
  }

  async function runBatchRemove() {
    if (!onBatchRemove || visibleSelectedCodes.length === 0 || batchBusy) return
    const targetCodes = [...visibleSelectedCodes]
    setBatchBusy(true)
    try {
      await onBatchRemove(targetCodes)
      if (mountedRef.current) {
        const done = new Set(targetCodes)
        setSelectedCodes((prev) => {
          const next = new Set(prev)
          for (const c of done) next.delete(c)
          return next
        })
        setBatchConfirmRemove(false)
      }
    } catch {
      /* 上层已通过 banner 提示失败 */
    } finally {
      if (mountedRef.current) setBatchBusy(false)
    }
  }

  const confirmRemove = useCallback(
    async (code: string) => {
      if (removingRef.current) return
      removingRef.current = true
      setRemoving(true)
      try {
        await onRemove(code)
        if (mountedRef.current) setPendingCode(null)
      } catch {
        /* 上层已提示失败，保留确认状态以便重试。 */
      } finally {
        removingRef.current = false
        if (mountedRef.current) setRemoving(false)
      }
    },
    [onRemove],
  )

  const handleAskRemove = useCallback((code: string) => setPendingCode(code), [])
  const handleCancelRemove = useCallback(() => setPendingCode(null), [])
  const handleConfirmRemove = useCallback(
    (code: string) => {
      void confirmRemove(code)
    },
    [confirmRemove],
  )

  async function runExport() {
    const rows = effectiveExportScope === "all" ? sortedAll : visible
    if (rows.length === 0 || columns.length === 0) return
    setExporting(true)
    setExportNote(null)
    try {
      const { exportWatchXlsx } = await import("../watchExport")
      const result = await exportWatchXlsx({ columns, rows, quotes })
      if (!mountedRef.current || result.status === "cancelled") return
      setExportNote({ tone: "ok", text: `已保存 ${result.filename}` })
    } catch (err) {
      if (!mountedRef.current) return
      const message = err instanceof Error ? err.message : String(err)
      setExportNote({ tone: "error", text: `导出失败：${message}` })
    } finally {
      if (mountedRef.current) setExporting(false)
    }
  }

  if (!loaded) {
    return (
      <div className="empty-state-modern" role="status" aria-live="polite">
        <div className="empty-icon-wrap">
          <span className="refresh-banner-spinner" aria-hidden="true" />
        </div>
        <h3>正在读取自选池…</h3>
      </div>
    )
  }

  return (
    <section className={`watch-page is-${prefs.view}`} aria-label="自选池">
      {/* 精炼顶栏：标题 + 核心操作 */}
      <header className="watch-head">
        <div className="watch-head-title">
          <div className="watch-head-title-row">
            <h2>自选池</h2>
            {items.length > 0 ? (
              <span className="watch-head-count font-mono">{items.length} 只</span>
            ) : null}
          </div>
          <p>现价单独刷新，不覆盖自选成本价与记录 · 仅供个人复盘参考</p>
        </div>
        <div className="watch-head-actions">
          <div className="view-mode-toggle" role="group" aria-label="自选视图">
            <button
              type="button"
              className={prefs.view === "cards" ? "on" : ""}
              aria-pressed={prefs.view === "cards"}
              onClick={() => commitPrefs((prev) => ({ ...prev, view: "cards" }))}
            >
              卡片
            </button>
            <button
              type="button"
              className={prefs.view === "list" ? "on" : ""}
              aria-pressed={prefs.view === "list"}
              onClick={() => commitPrefs((prev) => ({ ...prev, view: "list" }))}
            >
              列表
            </button>
          </div>
          <button
            type="button"
            className={`btn watch-refresh-btn${refreshing ? " is-loading" : ""}`}
            onClick={onRefresh}
            disabled={refreshing || items.length === 0}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            {refreshing ? "刷新中…" : "刷新行情"}
          </button>
          {onBatchAdd ? (
            <button type="button" className="btn" onClick={() => setBatchModalOpen(true)}>
              批量导入
            </button>
          ) : null}
          <button type="button" className="btn primary" onClick={onAdd}>
            + 添加自选
          </button>
        </div>
      </header>

      {/* 4 格交互式组合 KPI 看板 */}
      {items.length > 0 ? (
        <div className="watch-kpi-grid" role="region" aria-label="自选组合概览">
          <div className="watch-kpi-tile">
            <span className="watch-kpi-label">盈亏分布</span>
            <div className="watch-kpi-chips">
              <button
                type="button"
                className={`watch-kpi-pill is-up${activePnlFilter === "profit" ? " on" : ""}`}
                aria-pressed={activePnlFilter === "profit"}
                disabled={above === 0}
                onClick={() => togglePnlFilter("profit")}
                title="点击仅看高于自选成本的标的"
              >
                高于成本 <em className="font-mono">{above}</em>
              </button>
              <button
                type="button"
                className={`watch-kpi-pill is-down${activePnlFilter === "loss" ? " on" : ""}`}
                aria-pressed={activePnlFilter === "loss"}
                disabled={below === 0}
                onClick={() => togglePnlFilter("loss")}
                title="点击仅看低于自选成本的标的"
              >
                低于成本 <em className="font-mono">{below}</em>
              </button>
            </div>
          </div>

          <div className="watch-kpi-tile">
            <span className="watch-kpi-label">自选以来均盈</span>
            <div className="watch-kpi-val-row">
              <strong className={`watch-kpi-hero font-mono ${pctClass(avgReturn)}`}>
                {formatSignedPct(avgReturn)}
              </strong>
              {winRate != null ? (
                <span className="watch-kpi-sub font-mono">胜率 {winRate}%</span>
              ) : null}
            </div>
          </div>

          <div className="watch-kpi-tile">
            <span className="watch-kpi-label">今日组合表现</span>
            <div className="watch-kpi-val-row">
              <strong className={`watch-kpi-hero font-mono ${pctClass(avgToday)}`}>
                {formatSignedPct(avgToday)}
              </strong>
              {todayUp > 0 || todayDown > 0 ? (
                <span className="watch-kpi-sub font-mono">
                  <em className="up">红 {todayUp}</em> / <em className="down">绿 {todayDown}</em>
                </span>
              ) : null}
            </div>
          </div>

          <div className="watch-kpi-tile">
            <span className="watch-kpi-label">价格提醒监控</span>
            {alerts.target > 0 || alerts.stop > 0 ? (
              <div className="watch-kpi-chips">
                {alerts.target > 0 ? (
                  <button
                    type="button"
                    className={`watch-alert-summary is-target${activeAlertFilter === "hit-target" ? " on" : ""}`}
                    aria-pressed={activeAlertFilter === "hit-target"}
                    onClick={() => toggleAlertFilter("hit-target")}
                    title="点击仅看已达到目标价的自选"
                  >
                    达目标 {alerts.target}
                  </button>
                ) : null}
                {alerts.stop > 0 ? (
                  <button
                    type="button"
                    className={`watch-alert-summary is-stop${activeAlertFilter === "hit-stop" ? " on" : ""}`}
                    aria-pressed={activeAlertFilter === "hit-stop"}
                    onClick={() => toggleAlertFilter("hit-stop")}
                    title="点击仅看已触及止损价的自选"
                  >
                    触止损 {alerts.stop}
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="watch-kpi-val-row">
                <span className="watch-kpi-muted">
                  {alertConfiguredCount > 0
                    ? `监控中 ${alertConfiguredCount} 只 · 暂未触发`
                    : "在编辑页设置目标/止损价"}
                </span>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {quoteError ? (
        <div className="watch-quote-warn" role="status">
          <span>现价刷新提示：{quoteError}</span>
          <button type="button" className="btn" onClick={onRefresh} disabled={refreshing}>
            重试刷新
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="watch-inline-error" role="alert">
          <span>自选池读取失败：{error}</span>
          <button type="button" className="btn" onClick={onRetry}>重试</button>
        </div>
      ) : null}

      {items.length === 0 ? (
        !error ? (
          <div className="empty-state-modern watch-empty">
            <div className="empty-icon-wrap">
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
            </div>
            <h3>还没有自选股票</h3>
            <p>从连涨、涨停或策略池一键收藏，也可手动录入成本价、目标价与止损价持续追踪。</p>
            <div className="watch-empty-actions">
              <button type="button" className="btn primary" onClick={onAdd}>+ 手动添加</button>
              {onBatchAdd ? (
                <button type="button" className="btn" onClick={() => setBatchModalOpen(true)}>批量导入代码</button>
              ) : null}
              <button type="button" className="btn" onClick={() => onOpenPage("lxsz")}>去连涨天梯挑选</button>
            </div>
          </div>
        ) : null
      ) : (
        <>
          {/* 分组 & 提醒横向胶囊栏 */}
          {items.length > 0 && (groups.length > 0 || alerts.total > 0) ? (
            <div className="watch-group-bar" role="region" aria-label="自选分组与提醒筛选">
              <button
                type="button"
                className={`watch-group-pill${!query.group && !activeAlertFilter ? " on" : ""}`}
                aria-pressed={!query.group && !activeAlertFilter}
                onClick={() => setQuery((prev) => ({ ...prev, group: "", alertFilter: "", onlyAlerts: false }))}
              >
                全部 <em className="font-mono">{items.length}</em>
              </button>
              {groups.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`watch-group-pill${query.group === name ? " on" : ""}`}
                  aria-pressed={query.group === name}
                  onClick={() =>
                    setQuery((prev) => ({ ...prev, group: prev.group === name ? "" : name }))
                  }
                >
                  {name} <em className="font-mono">{groupCounts.get(name) ?? 0}</em>
                </button>
              ))}
              {hasUngrouped ? (
                <button
                  type="button"
                  className={`watch-group-pill${query.group === "__ungrouped__" ? " on" : ""}`}
                  aria-pressed={query.group === "__ungrouped__"}
                  onClick={() =>
                    setQuery((prev) => ({
                      ...prev,
                      group: prev.group === "__ungrouped__" ? "" : "__ungrouped__",
                    }))
                  }
                >
                  未分组 <em className="font-mono">{ungroupedCount}</em>
                </button>
              ) : null}
              {alerts.total > 0 ? (
                <button
                  type="button"
                  className={`watch-group-pill is-alert${activeAlertFilter === "all" ? " on" : ""}`}
                  aria-pressed={activeAlertFilter === "all"}
                  onClick={() => toggleAlertFilter("all")}
                >
                  仅看触发提醒 <em className="font-mono">{alerts.total}</em>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* 精炼终端工具条 */}
          <div className="watch-toolbar">
            <div className="watch-search">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                ref={searchRef}
                type="search"
                value={query.keyword}
                placeholder="搜代码、简称、行业或原因…"
                aria-label="搜索自选"
                onChange={(event) => setQuery((prev) => ({ ...prev, keyword: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key === "Escape") {
                    event.preventDefault()
                    event.stopPropagation()
                    if (query.keyword) {
                      setQuery((prev) => ({ ...prev, keyword: "" }))
                    } else {
                      event.currentTarget.blur()
                    }
                  } else if (event.key === "Enter" && visible.length > 0) {
                    event.preventDefault()
                    event.currentTarget.blur()
                    onOpen(visible[0])
                  }
                }}
              />
              {query.keyword ? (
                <button
                  type="button"
                  className="watch-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setQuery((prev) => ({ ...prev, keyword: "" }))}
                >
                  ✕
                </button>
              ) : null}
            </div>

            <div className="watch-toolbar-controls">
              <label className="watch-sort">
                <span>市场</span>
                <select
                  aria-label="市场筛选"
                  value={query.market}
                  onChange={(event) => setQuery((prev) => ({ ...prev, market: event.target.value }))}
                >
                  <option value="">全部</option>
                  {markets.map((market) => (
                    <option key={market} value={market}>{market}</option>
                  ))}
                </select>
              </label>
              <label className="watch-sort">
                <span>行业</span>
                <select
                  aria-label="行业筛选"
                  value={query.industry}
                  onChange={(event) => setQuery((prev) => ({ ...prev, industry: event.target.value }))}
                >
                  <option value="">全部</option>
                  {industries.map((industry) => (
                    <option key={industry} value={industry}>{industry}</option>
                  ))}
                </select>
              </label>
              <label className="watch-sort watch-sort-wide">
                <span>排序</span>
                <select
                  value={sortValue}
                  aria-label="自选排序"
                  onChange={(event) => {
                    const next = parseWatchSort(event.target.value)
                    setSortKey(next.key)
                    setSortDir(next.dir)
                  }}
                >
                  {sortOptions.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className={`btn watch-tool-btn${filtersOpen || activeRangeCount > 0 ? " is-on" : ""}`}
                aria-expanded={filtersOpen}
                onClick={() => togglePanel("filters")}
              >
                区间筛选{activeRangeCount > 0 ? ` (${activeRangeCount})` : ""}
              </button>
              <button
                type="button"
                className={`btn watch-tool-btn${columnsOpen ? " is-on" : ""}`}
                aria-expanded={columnsOpen}
                onClick={() => togglePanel("columns")}
              >
                展示字段 {columns.length}/{WATCH_COLUMNS.length}
              </button>
              <button
                type="button"
                className={`btn watch-tool-btn${exportOpen ? " is-on" : ""}`}
                aria-expanded={exportOpen}
                disabled={items.length === 0}
                title={items.length === 0 ? "没有可导出的自选" : "导出 Excel"}
                onClick={() => togglePanel("export")}
              >
                导出 Excel
              </button>
              {prefs.view === "cards" && (onBatchGroup || onBatchRemove) && visible.length > 0 ? (
                <button
                  type="button"
                  className={`btn watch-tool-btn${allVisibleSelected ? " is-on" : ""}`}
                  aria-pressed={allVisibleSelected}
                  onClick={toggleSelectAllVisible}
                >
                  {allVisibleSelected ? "取消全选" : "全选当前"}
                </button>
              ) : null}
            </div>

            <span className="watch-count font-mono">
              <b>{visible.length}</b> / {items.length}
            </span>
          </div>

          {/* 生效筛选条件胶囊条 */}
          {hasWatchChipFilter ? (
            <div className="watch-active-pills" aria-label="当前生效筛选">
              {query.keyword.trim() ? (
                <button
                  type="button"
                  className="active-pill"
                  onClick={() => setQuery((prev) => ({ ...prev, keyword: "" }))}
                >
                  关键词：{query.keyword.trim()} ✕
                </button>
              ) : null}
              {activePnlFilter ? (
                <button
                  type="button"
                  className="active-pill"
                  onClick={() => setQuery((prev) => ({ ...prev, pnlFilter: "" }))}
                >
                  {activePnlFilter === "profit" ? "高于成本" : "低于成本"} ✕
                </button>
              ) : null}
              {activeAlertFilter ? (
                <button
                  type="button"
                  className="active-pill is-gold"
                  onClick={() => setQuery((prev) => ({ ...prev, alertFilter: "", onlyAlerts: false }))}
                >
                  {activeAlertFilter === "hit-target"
                    ? "仅看达目标"
                    : activeAlertFilter === "hit-stop"
                      ? "仅看触止损"
                      : "仅看触发提醒"}{" "}
                  ✕
                </button>
              ) : null}
              {query.group ? (
                <button
                  type="button"
                  className="active-pill"
                  onClick={() => setQuery((prev) => ({ ...prev, group: "" }))}
                >
                  分组：{query.group === "__ungrouped__" ? "未分组" : query.group} ✕
                </button>
              ) : null}
              {query.market ? (
                <button
                  type="button"
                  className="active-pill"
                  onClick={() => setQuery((prev) => ({ ...prev, market: "" }))}
                >
                  {query.market} ✕
                </button>
              ) : null}
              {query.industry ? (
                <button
                  type="button"
                  className="active-pill"
                  onClick={() => setQuery((prev) => ({ ...prev, industry: "" }))}
                >
                  {query.industry} ✕
                </button>
              ) : null}
              {activeRangeCount > 0 ? (
                <button
                  type="button"
                  className="active-pill"
                  onClick={() => setQuery((prev) => ({ ...prev, ranges: {} }))}
                >
                  数值区间 ({activeRangeCount}) ✕
                </button>
              ) : null}
              <button type="button" className="reset-link-btn" onClick={resetQuery}>
                重置筛选
              </button>
            </div>
          ) : null}

          {filtersOpen ? (
            <div className="watch-panel" aria-label="区间筛选">
              <div className="watch-panel-head">
                <strong>数值区间</strong>
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn" onClick={resetQuery}>重置筛选</button>
                  <button type="button" className="btn" onClick={() => setFiltersOpen(false)}>收起</button>
                </div>
              </div>
              <p>空着表示不限制。缺失行情不会当成 0；0 仍会按 0 参与比较。无效数字或上下限颠倒时，该条件不生效。</p>
              <div className="watch-range-grid">
                {RANGE_COLUMNS.map((column) => {
                  const key = column.id as WatchRangeKey
                  const range = query.ranges[key] ?? { min: "", max: "" }
                  return (
                    <fieldset key={column.id}>
                      <legend>{column.label}{column.unit ? `（${column.unit}）` : ""}</legend>
                      <label>
                        下限
                        <input
                          inputMode="decimal"
                          aria-label={`${column.label}下限`}
                          value={range.min}
                          onChange={(event) =>
                            setQuery((prev) => ({
                              ...prev,
                              ranges: {
                                ...prev.ranges,
                                [key]: { ...(prev.ranges[key] ?? { min: "", max: "" }), min: event.target.value },
                              },
                            }))
                          }
                        />
                      </label>
                      <label>
                        上限
                        <input
                          inputMode="decimal"
                          aria-label={`${column.label}上限`}
                          value={range.max}
                          onChange={(event) =>
                            setQuery((prev) => ({
                              ...prev,
                              ranges: {
                                ...prev.ranges,
                                [key]: { ...(prev.ranges[key] ?? { min: "", max: "" }), max: event.target.value },
                              },
                            }))
                          }
                        />
                      </label>
                    </fieldset>
                  )
                })}
              </div>
              {filtered.errors.length > 0 ? <p className="watch-form-error">{filtered.errors.join("；")}</p> : null}
            </div>
          ) : null}

          {columnsOpen ? (
            <div className="watch-panel" aria-label="展示字段">
              <div className="watch-panel-head">
                <strong>列表与导出字段</strong>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      commitPrefs((prev) => ({
                        ...prev,
                        order: defaultWatchPrefs().order,
                        hidden: defaultWatchPrefs().hidden,
                      }))
                    }
                  >
                    恢复默认
                  </button>
                  <button type="button" className="btn" onClick={() => setColumnsOpen(false)}>收起</button>
                </div>
              </div>
              <p>
                代码和简称始终显示。这里的顺序同时用于列表和 Excel。
                {prefs.view === "cards" ? "（当前为卡片视图，字段配置仅作用于列表与导出）" : ""}
              </p>
              <ul className="watch-column-list">
                {prefs.order.map((id, index) => {
                  const column = columnById(id)
                  const hidden = prefs.hidden.includes(id)
                  return (
                    <li key={id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={!hidden}
                          disabled={column.required}
                          onChange={() => commitPrefs((prev) => ({ ...prev, hidden: toggleColumn(prev.hidden, id) }))}
                        />
                        {column.label}{column.required ? "（必选）" : ""}
                      </label>
                      <span>
                        <button
                          type="button"
                          className="btn watch-col-move-btn"
                          aria-label={`上移 ${column.label}`}
                          title={`上移 ${column.label}`}
                          disabled={index === 0}
                          onClick={() => commitPrefs((prev) => ({ ...prev, order: moveColumn(prev.order, id, -1) }))}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="btn watch-col-move-btn"
                          aria-label={`下移 ${column.label}`}
                          title={`下移 ${column.label}`}
                          disabled={index === prefs.order.length - 1}
                          onClick={() => commitPrefs((prev) => ({ ...prev, order: moveColumn(prev.order, id, 1) }))}
                        >
                          ↓
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}

          {exportOpen ? (
            <div className="watch-panel" aria-label="导出 Excel">
              <div className="watch-panel-head">
                <strong>导出 .xlsx</strong>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className="muted" style={{ fontSize: 12 }}>文件名类似 {EXPORT_FILENAME_SAMPLE}</span>
                  <button type="button" className="btn" onClick={() => setExportOpen(false)}>收起</button>
                </div>
              </div>
              <p>在本机生成工作簿，不上传自选。股票代码按文本保存以保留前导零；缺失留空，0 会保留。导出顺序与当前排序一致，列与当前展示字段一致。</p>
              <div className="watch-export-scopes" role="radiogroup" aria-label="导出范围">
                <label>
                  <input
                    type="radio"
                    name="watch-export-scope"
                    checked={effectiveExportScope === "all"}
                    onChange={() => {
                      setExportNote(null)
                      setExportScope("all")
                    }}
                  />
                  全部自选（{sortedAll.length}）
                </label>
                <label>
                  <input
                    type="radio"
                    name="watch-export-scope"
                    checked={effectiveExportScope === "filtered"}
                    disabled={visible.length === 0}
                    onChange={() => {
                      setExportNote(null)
                      setExportScope("filtered")
                    }}
                  />
                  当前筛选结果（{visible.length}）
                </label>
              </div>
              <p>本次列：{columns.map(exportHeader).join("、")}</p>
              <div className="watch-editor-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={exporting || exportCount === 0}
                  onClick={() => void runExport()}
                >
                  {exporting ? "正在导出…" : exportCount === 0 ? "没有可导出的行" : `导出 ${exportCount} 行`}
                </button>
                {exportNote?.tone === "error" ? (
                  <button type="button" className="btn" onClick={() => void runExport()} disabled={exporting}>
                    重试
                  </button>
                ) : null}
              </div>
              {exportNote ? (
                <p className={exportNote.tone === "error" ? "watch-form-error" : "watch-export-ok"}>{exportNote.text}</p>
              ) : null}
            </div>
          ) : null}

          {visible.length === 0 ? (
            <div className="empty-state-modern">
              <div className="empty-icon-wrap">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              </div>
              <h3>没有符合筛选条件的自选</h3>
              <p>
                {filtered.errors.length > 0
                  ? `筛选区间存在问题：${filtered.errors.join("；")}`
                  : `当前已筛选条件过滤掉了全部 ${items.length} 只自选，可重置筛选查看全部。`}
              </p>
              <button type="button" className="btn primary" onClick={resetQuery}>重置筛选</button>
            </div>
          ) : prefs.view === "list" ? (
            <div className={`watch-table-wrap${onBatchGroup || onBatchRemove ? " has-check" : ""}`}>
              <table className="watch-table">
                <thead>
                  <tr>
                    {(onBatchGroup || onBatchRemove) ? (
                      <th className="watch-check-col sticky-col-check">
                        <input
                          type="checkbox"
                          aria-label="全选当前自选"
                          checked={allVisibleSelected}
                          onChange={toggleSelectAllVisible}
                        />
                      </th>
                    ) : null}
                    {columns.map((id, colIdx) => {
                      const column = columnById(id)
                      const numeric = column.kind !== "text" && column.kind !== "date"
                      const ariaSort = column.sortKey
                        ? (sortKey === column.sortKey ? (sortDir === "asc" ? "ascending" : "descending") : "none")
                        : undefined
                      const pinClass = colIdx === 0 ? "sticky-col-first" : ""
                      return (
                        <th key={id} className={`${numeric ? "num" : ""} ${pinClass}`.trim() || undefined} aria-sort={ariaSort}>
                          {column.sortKey ? (
                            <SortButton
                              label={exportHeader(id)}
                              active={sortKey === column.sortKey}
                              dir={sortDir}
                              onClick={() => toggleSort(column.sortKey!)}
                            />
                          ) : exportHeader(id)}
                        </th>
                      )
                    })}
                    <th className="sticky-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((item) => (
                    <WatchTableRow
                      key={item.code}
                      item={item}
                      quote={quotes[item.code]}
                      columns={columns}
                      selectable={Boolean(onBatchGroup || onBatchRemove)}
                      selected={selectedCodes.has(item.code)}
                      active={selectedCode === item.code}
                      onToggleSelect={toggleSelectCode}
                      pending={pendingCode === item.code}
                      removing={pendingCode === item.code && removing}
                      copied={copiedCode === item.code}
                      onCopyCode={handleCopyCode}
                      onOpen={onOpen}
                      onAnalyze={onAnalyze}
                      onEdit={onEdit}
                      onAskRemove={handleAskRemove}
                      onCancelRemove={handleCancelRemove}
                      onConfirmRemove={handleConfirmRemove}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="watch-cards">
              {visible.map((item) => (
                <WatchCard
                  key={item.code}
                  item={item}
                  quote={quotes[item.code]}
                  selectable={Boolean(onBatchGroup || onBatchRemove)}
                  selected={selectedCodes.has(item.code)}
                  active={selectedCode === item.code}
                  onToggleSelect={toggleSelectCode}
                  pending={pendingCode === item.code}
                  removing={pendingCode === item.code && removing}
                  copied={copiedCode === item.code}
                  onCopyCode={handleCopyCode}
                  onRefresh={onRefresh}
                  refreshing={refreshing}
                  onOpen={onOpen}
                  onAnalyze={onAnalyze}
                  onEdit={onEdit}
                  onAskRemove={handleAskRemove}
                  onCancelRemove={handleCancelRemove}
                  onConfirmRemove={handleConfirmRemove}
                />
              ))}
            </div>
          )}

          {selectedCodes.size > 0 && (onBatchGroup || onBatchRemove) ? (
            <div className="watch-batch-bar" role="region" aria-label="批量操作">
              <div className="watch-batch-bar-left">
                <strong>当前已选 {visibleSelectedCodes.length} 只</strong>
                {hiddenSelectedCount > 0 ? (
                  <span className="watch-batch-hidden-note">
                    另有 {hiddenSelectedCount} 只在当前筛选外（不参与本次批量操作）
                  </span>
                ) : null}
                <button type="button" className="btn" onClick={toggleSelectAllVisible} disabled={batchBusy}>
                  {allVisibleSelected ? "取消全选当前" : `全选当前 (${visible.length})`}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setSelectedCodes(new Set())
                    setBatchConfirmRemove(false)
                  }}
                  disabled={batchBusy}
                >
                  清空选择
                </button>
              </div>
              <div className="watch-batch-bar-right">
                {onBatchGroup ? (
                  <form
                    className="watch-batch-group-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void runBatchGroup(batchGroupDraft)
                    }}
                  >
                    <input
                      type="text"
                      maxLength={WATCH_GROUP_MAX}
                      list="watch-group-suggestions"
                      placeholder="移至分组（留空清除）"
                      aria-label="批量分组名称"
                      value={batchGroupDraft}
                      onChange={(e) => setBatchGroupDraft(e.target.value)}
                    />
                    <datalist id="watch-group-suggestions">
                      {[...new Set([...WATCH_GROUP_PRESETS, ...groups])].map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                    <button
                      type="submit"
                      className="btn"
                      disabled={batchBusy || visibleSelectedCodes.length === 0}
                    >
                      {batchGroupDraft.trim() ? "应用分组" : "清除分组"}
                    </button>
                  </form>
                ) : null}
                {onBatchRemove ? (
                  batchConfirmRemove ? (
                    <>
                      <button
                        type="button"
                        className="btn danger"
                        disabled={batchBusy || visibleSelectedCodes.length === 0}
                        onClick={() => void runBatchRemove()}
                      >
                        {batchBusy ? "处理中…" : `确认移除 ${visibleSelectedCodes.length} 只`}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={batchBusy}
                        onClick={() => setBatchConfirmRemove(false)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn danger"
                      disabled={batchBusy || visibleSelectedCodes.length === 0}
                      onClick={() => setBatchConfirmRemove(true)}
                    >
                      批量移除
                    </button>
                  )
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}

      {batchModalOpen && onBatchAdd ? (
        <Suspense fallback={null}>
          <WatchlistBatchModal
            open={batchModalOpen}
            existingCodes={existingCodes}
            onClose={() => setBatchModalOpen(false)}
            onSubmitBatch={onBatchAdd}
          />
        </Suspense>
      ) : null}
    </section>
  )
})

function formatTableNumber(id: WatchColumnId, cell: ReturnType<typeof watchCell>): string {
  if (cell.kind === "number") {
    if (id === "amount") return formatAmount(cell.value) || "0.00万"
    if (id === "todayPct" || id === "sinceAdded") {
      const sign = cell.value > 0 ? "+" : ""
      return `${sign}${cell.value.toFixed(cell.digits)}%`
    }
    if (id === "turnover") return `${cell.value.toFixed(cell.digits)}%`
    if (id === "riseDays") return `${Math.trunc(cell.value)}天`
    if (id === "limitDays") return `${Math.trunc(cell.value)}板`
  }
  return formatWatchCell(cell)
}

type TargetGauge = {
  stopPrice: number | null
  targetPrice: number | null
  costPct: number
  curPct: number | null
  stopPct: number | null
  targetPct: number | null
  distTarget: number | null
  distStop: number | null
  fillLeft: number
  fillWidth: number
  fillTone: "up" | "down"
}

function buildTargetGauge(entry: WatchEntry, quote?: WatchQuote): TargetGauge | null {
  const stop =
    entry.stopPrice != null && Number.isFinite(entry.stopPrice) && entry.stopPrice > 0
      ? entry.stopPrice
      : null
  const target =
    entry.targetPrice != null && Number.isFinite(entry.targetPrice) && entry.targetPrice > 0
      ? entry.targetPrice
      : null
  const cost = entry.addedPrice
  if ((stop == null && target == null) || !Number.isFinite(cost) || cost <= 0) return null
  const cur =
    quote?.price != null && Number.isFinite(quote.price) && quote.price > 0 ? quote.price : null
  const points = [cost]
  if (stop != null) points.push(stop)
  if (target != null) points.push(target)
  if (cur != null) points.push(cur)

  let lo = Math.min(...points)
  let hi = Math.max(...points)
  const rawSpan = Math.max(hi - lo, cost * 0.06, 0.01)
  lo -= rawSpan * 0.08
  hi += rawSpan * 0.08
  const span = hi - lo

  const posOf = (v: number) => Math.max(2, Math.min(98, ((v - lo) / span) * 100))
  const costPct = posOf(cost)
  const curPct = cur != null ? posOf(cur) : null
  const stopPct = stop != null ? posOf(stop) : null
  const targetPct = target != null ? posOf(target) : null

  const ref = cur ?? cost
  const distTarget = target != null && ref > 0 ? ((target - ref) / ref) * 100 : null
  const distStop = stop != null && ref > 0 ? ((stop - ref) / ref) * 100 : null

  const fillLeft = curPct != null ? Math.min(costPct, curPct) : costPct
  const fillWidth = curPct != null ? Math.abs(curPct - costPct) : 0
  const fillTone: "up" | "down" = cur != null && cur >= cost ? "up" : "down"

  return {
    stopPrice: stop,
    targetPrice: target,
    costPct,
    curPct,
    stopPct,
    targetPct,
    distTarget,
    distStop,
    fillLeft,
    fillWidth,
    fillTone,
  }
}

function InlineCodeCopy({
  code,
  copied,
  onCopyCode,
}: {
  code: string
  copied: boolean
  onCopyCode: (code: string) => void
}) {
  return (
    <button
      type="button"
      className={`watch-code-copy font-mono${copied ? " copied" : ""}`}
      title="点击复制股票代码"
      onClick={(e) => {
        e.stopPropagation()
        void onCopyCode(code)
      }}
    >
      {copied ? "已复制 ✓" : code}
    </button>
  )
}

const WatchTableRow = memo(function WatchTableRow({
  item,
  quote,
  columns,
  selectable,
  selected,
  active,
  copied,
  onCopyCode,
  onToggleSelect,
  pending,
  removing,
  onOpen,
  onAnalyze,
  onEdit,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
}: RowProps & {
  columns: WatchColumnId[]
  selectable: boolean
  selected: boolean
  active: boolean
  copied: boolean
  onCopyCode: (code: string) => void
  onToggleSelect: (code: string) => void
  onOpen: (entry: WatchEntry) => void
}) {
  const alertStatus = watchAlertStatus(item, quote)
  const alertClass =
    alertStatus === "hit-target"
      ? "is-hit-target"
      : alertStatus === "hit-stop"
        ? "is-hit-stop"
        : ""
  return (
    <tr
      data-stock-code={item.code}
      tabIndex={0}
      className={`${pending ? "is-pending" : ""} ${selected ? "is-selected" : ""} ${active ? "is-active" : ""} ${alertClass}`.trim()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onOpen(item)
        }
      }}
      onClick={(e) => {
        const target = e.target as HTMLElement | null
        if (target?.closest("button, a, input, label, select")) return
        if (hasActiveTextSelection()) return
        onOpen(item)
      }}
    >
      {selectable ? (
        <td className="watch-check-col sticky-col-check" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            aria-label={`选择 ${item.name} ${item.code}`}
            checked={selected}
            onChange={() => onToggleSelect(item.code)}
          />
        </td>
      ) : null}
      {columns.map((id, colIdx) => {
        const column = columnById(id)
        const cell = watchCell(id, item, quote)
        const numeric = column.kind !== "text" && column.kind !== "date"
        const tone = id === "todayPct" || id === "sinceAdded" ? pctClass(cell.kind === "number" ? cell.value : null) : ""
        const pinClass = colIdx === 0 ? "sticky-col-first" : ""
        return (
          <td key={id} className={`${numeric ? "num" : ""} ${tone} ${pinClass}`.trim()}>
            {id === "name" ? (
              <button type="button" className="watch-name" onClick={() => onOpen(item)}>
                <strong>{item.name}</strong>
              </button>
            ) : id === "code" ? (
              <InlineCodeCopy code={item.code} copied={copied} onCopyCode={onCopyCode} />
            ) : id === "group" ? (
              item.group?.trim() ? <span className="watch-group-tag">{item.group.trim()}</span> : "--"
            ) : id === "alert" ? (
              alertStatus ? (
                <span className={`watch-alert-badge is-${alertStatus === "hit-target" ? "target" : "stop"}`}>
                  {formatAlertSummary(item, quote)}
                </span>
              ) : (
                <span className="watch-alert-idle">{formatTableNumber(id, cell)}</span>
              )
            ) : id === "reason" ? (
              <span className="watch-reason" title={item.reason}>{formatTableNumber(id, cell)}</span>
            ) : formatTableNumber(id, cell)}
          </td>
        )
      })}
      <td className="sticky-actions">
        <RowActions
          item={item}
          pending={pending}
          removing={removing}
          onAnalyze={onAnalyze}
          onEdit={onEdit}
          onAskRemove={onAskRemove}
          onCancelRemove={onCancelRemove}
          onConfirmRemove={onConfirmRemove}
        />
      </td>
    </tr>
  )
})

function columnLabel(key: WatchSortKey): string {
  return WATCH_COLUMNS.find((column) => column.sortKey === key)?.label ?? "排序"
}

function SortButton({ label, active, dir, onClick }: { label: string; active: boolean; dir: WatchSortDir; onClick: () => void }) {
  return (
    <button type="button" className={`watch-sort-th-btn${active ? " on" : ""}`} onClick={onClick}>
      <span>{label}</span>
      {active ? (
        <span aria-hidden="true">{dir === "asc" ? "↑" : "↓"}</span>
      ) : (
        <span className="watch-sort-idle" aria-hidden="true">⇅</span>
      )}
    </button>
  )
}

const WatchCard = memo(function WatchCard({
  item,
  quote,
  selectable,
  selected,
  active,
  copied,
  onCopyCode,
  onToggleSelect,
  onRefresh,
  refreshing,
  onOpen,
  onAnalyze,
  pending,
  removing,
  onEdit,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
}: RowProps & {
  selectable: boolean
  selected: boolean
  active: boolean
  copied: boolean
  onCopyCode: (code: string) => void
  onToggleSelect: (code: string) => void
  onRefresh: () => void
  refreshing: boolean
  onOpen: (entry: WatchEntry) => void
}) {
  const change = changeSinceAdded(item.addedPrice, quote?.price)
  const alertStatus = watchAlertStatus(item, quote)
  const gauge = useMemo(() => buildTargetGauge(item, quote), [item, quote])
  const industry = displayedIndustry(item, quote)
  const market = watchMarketLabel(item.code)
  const todayTone = pctClass(quote?.changePct)
  const pnlTone = pctClass(change)
  const alertToneClass =
    alertStatus === "hit-target"
      ? "is-hit-target"
      : alertStatus === "hit-stop"
        ? "is-hit-stop"
        : ""
  const hasTelemetry =
    quote != null &&
    ((quote.riseDays ?? 0) > 0 ||
      (quote.limitDays ?? 0) > 0 ||
      quote.turnover != null ||
      quote.volumeRatio != null ||
      quote.amount != null)

  return (
    <article
      data-stock-code={item.code}
      tabIndex={0}
      className={`watch-card ${pending ? "is-pending" : ""} ${selected ? "is-selected" : ""} ${active ? "is-active" : ""} ${alertToneClass}`.trim()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onOpen(item)
        }
      }}
      onClick={(e) => {
        const target = e.target as HTMLElement | null
        if (target?.closest("button, a, input, label, select")) return
        if (hasActiveTextSelection()) return
        onOpen(item)
      }}
    >
      {/* 1. 顶部身份行：勾选 + 简称 + 代码一键复制 + 行业 + 分组/提醒标签 */}
      <div className="watch-card-head">
        <div className="watch-card-ident">
          {selectable ? (
            <input
              type="checkbox"
              className="watch-card-check"
              aria-label={`选择 ${item.name} ${item.code}`}
              checked={selected}
              onClick={(e) => e.stopPropagation()}
              onChange={() => onToggleSelect(item.code)}
            />
          ) : null}
          <button
            type="button"
            className="watch-card-name-btn"
            onClick={() => onOpen(item)}
            title={`查看 ${item.name} ${item.code} K线与筹码详情`}
          >
            <strong>{item.name}</strong>
          </button>
          <InlineCodeCopy code={item.code} copied={copied} onCopyCode={onCopyCode} />
          {industry || market ? (
            <span className="watch-card-meta-tag" title={`${market}${industry ? ` · ${industry}` : ""}`}>
              {industry || market}
            </span>
          ) : null}
        </div>
        <div className="watch-card-badges">
          {item.group?.trim() ? (
            <span className="watch-group-tag">{item.group.trim()}</span>
          ) : null}
          {alertStatus ? (
            <span className={`watch-alert-badge is-${alertStatus === "hit-target" ? "target" : "stop"}`}>
              {watchAlertLabel(alertStatus)}
            </span>
          ) : null}
        </div>
      </div>

      {/* 2. 核心盈亏 & 现价带 */}
      <div className="watch-card-hero">
        <div className="watch-card-pnl">
          <span className="watch-card-micro-label">自选以来</span>
          <strong className={`watch-card-pnl-val font-mono ${pnlTone}`}>
            {formatSignedPct(change)}
          </strong>
          <span
            className="watch-card-cost-line font-mono"
            title={`自选日期 ${item.addedDate} · 来源：${sourceLabel(item.source)}`}
          >
            成本 {formatWatchPrice(item.addedPrice)} · {item.addedDate.slice(5)}
          </span>
        </div>

        <div className="watch-card-quote">
          <span className="watch-card-micro-label">现价 / 今日</span>
          <strong className="watch-card-price font-mono">
            {formatWatchPrice(quote?.price)}
          </strong>
          <span className={`watch-today-pill font-mono ${todayTone}`}>
            {formatSignedPct(quote?.changePct)}
          </span>
        </div>
      </div>

      {/* 3. 目标价 / 止损价区间可视化进度条（仅当配置了提醒价时显示） */}
      {gauge ? (
        <div className="watch-card-gauge" aria-label="目标与止损价位置">
          <div className="watch-gauge-labels font-mono">
            {gauge.stopPrice != null ? (
              <span className={alertStatus === "hit-stop" ? "down is-bold" : "muted"}>
                止 {formatWatchPrice(gauge.stopPrice)}
                {gauge.distStop != null
                  ? ` (${gauge.distStop > 0 ? "+" : ""}${gauge.distStop.toFixed(1)}%)`
                  : ""}
              </span>
            ) : (
              <span className="muted">成本 {formatWatchPrice(item.addedPrice)}</span>
            )}
            {gauge.targetPrice != null ? (
              <span className={alertStatus === "hit-target" ? "up is-bold" : "muted"}>
                目 {formatWatchPrice(gauge.targetPrice)}
                {gauge.distTarget != null
                  ? ` (${gauge.distTarget > 0 ? "+" : ""}${gauge.distTarget.toFixed(1)}%)`
                  : ""}
              </span>
            ) : null}
          </div>
          <div className="watch-gauge-track" aria-hidden="true">
            {gauge.fillWidth > 0 ? (
              <div
                className={`watch-gauge-fill is-${gauge.fillTone}`}
                style={{ left: `${gauge.fillLeft}%`, width: `${gauge.fillWidth}%` }}
              />
            ) : null}
            {gauge.stopPct != null ? (
              <span className="watch-gauge-tick is-stop" style={{ left: `${gauge.stopPct}%` }} />
            ) : null}
            <span className="watch-gauge-tick is-cost" style={{ left: `${gauge.costPct}%` }} />
            {gauge.targetPct != null ? (
              <span className="watch-gauge-tick is-target" style={{ left: `${gauge.targetPct}%` }} />
            ) : null}
            {gauge.curPct != null ? (
              <span
                className={`watch-gauge-dot is-${
                  alertStatus === "hit-target"
                    ? "up"
                    : alertStatus === "hit-stop"
                      ? "down"
                      : gauge.fillTone
                }`}
                style={{ left: `${gauge.curPct}%` }}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 4. 自选原因便签 */}
      <p className="watch-card-reason" title={item.reason}>
        {item.reason}
      </p>

      {/* 5. 紧凑量价遥测条（仅展示有意义的信号，消除空白 -- 噪声） */}
      <div className="watch-card-telemetry font-mono">
        {hasTelemetry ? (
          <>
            {(quote?.limitDays ?? 0) > 0 ? (
              <span className="watch-telem-tag is-hot">{quote!.limitDays}连板</span>
            ) : (quote?.riseDays ?? 0) > 0 ? (
              <span className="watch-telem-tag is-rise">{quote!.riseDays}连涨</span>
            ) : null}
            {quote?.turnover != null ? <span>换 {quote.turnover.toFixed(1)}%</span> : null}
            {quote?.volumeRatio != null ? <span>量比 {quote.volumeRatio.toFixed(2)}</span> : null}
            {quote?.amount != null ? <span>额 {formatAmount(quote.amount) || "0.00万"}</span> : null}
          </>
        ) : quote ? (
          <span className="muted">行情已同步 · 暂无额外量价指标</span>
        ) : (
          <button
            type="button"
            className="watch-sync-link"
            disabled={refreshing}
            onClick={(e) => {
              e.stopPropagation()
              onRefresh()
            }}
          >
            {refreshing ? "正在同步实时行情…" : "点击刷新行情同步实时现价与量比"}
          </button>
        )}
        <span className="watch-card-source">{sourceLabel(item.source)}</span>
      </div>

      {/* 6. 极简底部操作条 */}
      <div className="watch-card-foot">
        <div className="watch-card-foot-left">
          {onAnalyze ? (
            <button
              type="button"
              className="btn watch-card-btn is-ai"
              onClick={() => onAnalyze(item)}
              title={`对 ${item.name} 发起 DeepSeek 短线复盘`}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
              </svg>
              AI
            </button>
          ) : null}
          <TonghuashunButton code={item.code} name={item.name} className="btn watch-card-btn" />
          <button
            type="button"
            className="btn watch-card-btn"
            aria-label={`编辑 ${item.name} ${item.code}`}
            onClick={() => onEdit(item)}
          >
            编辑
          </button>
        </div>
        <div className="watch-card-foot-right">
          {pending ? (
            <>
              <button
                type="button"
                className="btn danger watch-card-btn"
                aria-label={`确认移除 ${item.name} ${item.code}`}
                onClick={() => onConfirmRemove(item.code)}
                disabled={removing}
              >
                {removing ? "移除中…" : "确认移除"}
              </button>
              <button
                type="button"
                className="btn watch-card-btn"
                onClick={onCancelRemove}
                disabled={removing}
              >
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn watch-card-btn watch-remove-ghost"
              aria-label={`移除 ${item.name} ${item.code}`}
              onClick={() => onAskRemove(item.code)}
            >
              移除
            </button>
          )}
        </div>
      </div>
    </article>
  )
})

type RowProps = {
  item: WatchEntry
  quote?: WatchQuote
  pending: boolean
  removing: boolean
  onAnalyze?: (entry: WatchEntry) => void
  onEdit: (entry: WatchEntry) => void
  onAskRemove: (code: string) => void
  onCancelRemove: () => void
  onConfirmRemove: (code: string) => void
}

function RowActions({
  item,
  pending,
  removing,
  onAnalyze,
  onEdit,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
}: Omit<RowProps, "quote">) {
  return (
    <div className="watch-actions">
      {onAnalyze ? (
        <button
          type="button"
          className="btn watch-card-btn is-ai"
          aria-label={`AI 分析 ${item.name} ${item.code}`}
          title="DeepSeek AI 短线复盘"
          onClick={() => onAnalyze(item)}
        >
          AI
        </button>
      ) : null}
      <TonghuashunButton code={item.code} name={item.name} className="btn watch-card-btn" />
      <button
        type="button"
        className="btn watch-card-btn"
        aria-label={`编辑 ${item.name} ${item.code}`}
        onClick={() => onEdit(item)}
      >
        编辑
      </button>
      {pending ? (
        <>
          <button
            type="button"
            className="btn danger watch-card-btn"
            aria-label={`确认移除 ${item.name} ${item.code}`}
            onClick={() => onConfirmRemove(item.code)}
            disabled={removing}
          >
            {removing ? "移除中…" : "确认移除"}
          </button>
          <button type="button" className="btn watch-card-btn" onClick={onCancelRemove} disabled={removing}>
            取消
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn watch-card-btn watch-remove-ghost"
          aria-label={`移除 ${item.name} ${item.code}`}
          onClick={() => onAskRemove(item.code)}
        >
          移除
        </button>
      )}
    </div>
  )
}
