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
  type WatchPrefs,
  type WatchQuery,
  type WatchRangeKey,
} from "../watchView"
import {
  WATCH_GROUP_MAX,
  WATCH_GROUP_PRESETS,
  changeSinceAdded,
  countWatchAlerts,
  formatAlertSummary,
  formatAmount,
  formatSignedPct,
  formatWatchPrice,
  parseWatchSort,
  sortWatchEntries,
  sourceLabel,
  watchAlertLabel,
  watchAlertStatus,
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
  searchRef?: RefObject<HTMLInputElement | null>
  onAdd: () => void
  onEdit: (entry: WatchEntry) => void
  onRemove: (code: string) => void | Promise<void>
  onBatchAdd?: (items: WatchInput[]) => Promise<BatchWatchAddResult>
  onBatchRemove?: (codes: string[]) => Promise<void>
  onBatchGroup?: (codes: string[], group: string) => Promise<void>
  onOpen: (entry: WatchEntry) => void
  onRefresh: () => void
  onRetry: () => void
  onOpenPage: (page: BoardKind) => void
  onVisibleCodesChange?: (codes: string[]) => void
}

const SORTS: Array<[string, string]> = [
  ["addedDate:desc", "自选日期 · 新到旧"],
  ["addedDate:asc", "自选日期 · 旧到新"],
  ["alert:desc", "价格提醒 · 优先触发"],
  ["addedPrice:desc", "自选价格 · 高到低"],
  ["addedPrice:asc", "自选价格 · 低到高"],
  ["price:desc", "现价 · 高到低"],
  ["price:asc", "现价 · 低到高"],
  ["change:desc", "自选以来 · 涨幅高"],
  ["change:asc", "自选以来 · 跌幅深"],
  ["todayPct:desc", "今日涨跌 · 高到低"],
  ["todayPct:asc", "今日涨跌 · 低到高"],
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

export function WatchlistPage({
  items,
  quotes,
  loaded,
  error,
  refreshing,
  quoteError,
  selectedCode = null,
  requestedAlertFilter = null,
  searchRef,
  onAdd,
  onEdit,
  onRemove,
  onBatchAdd,
  onBatchRemove,
  onBatchGroup,
  onOpen,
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
  const hasUngrouped = useMemo(
    () => groups.length > 0 && items.some((item) => !(item.group || "").trim()),
    [groups.length, items],
  )

  const alerts = useMemo(() => countWatchAlerts(items, quotes), [items, quotes])

  const activeAlertFilter: WatchAlertFilter =
    query.alertFilter || (query.onlyAlerts ? "all" : "")

  useEffect(() => {
    if (!requestedAlertFilter?.nonce) return
    setQuery((prev) => ({
      ...prev,
      alertFilter: requestedAlertFilter.filter,
      onlyAlerts: requestedAlertFilter.filter === "all",
    }))
  }, [requestedAlertFilter])

  useEffect(() => {
    if (!onVisibleCodesChange) return
    onVisibleCodesChange(visible.map((item) => item.code))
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
      return changed ? next : prev
    })
  }, [groups, hasUngrouped, industries, markets, alerts.total, alerts.target, alerts.stop])
  const { above, below, avgReturn, winRate, avgToday } = useMemo(() => {
    let upCount = 0
    let downCount = 0
    let retSum = 0
    let retCount = 0
    let todaySum = 0
    let todayCount = 0
    for (const item of items) {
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
      }
    }
    return {
      above: upCount,
      below: downCount,
      avgReturn: retCount > 0 ? retSum / retCount : null,
      winRate: retCount > 0 ? Math.round((upCount / retCount) * 100) : null,
      avgToday: todayCount > 0 ? todaySum / todayCount : null,
    }
  }, [items, quotes])
  const effectiveExportScope = exportScope === "filtered" && visible.length === 0 ? "all" : exportScope
  const exportCount = effectiveExportScope === "all" ? items.length : visible.length
  const activeRangeCount = useMemo(
    () =>
      Object.values(query.ranges).filter((r) => Boolean(r && (r.min.trim() || r.max.trim()))).length,
    [query.ranges],
  )
  const hasWatchFilter = useMemo(
    () =>
      Boolean(
        query.keyword.trim() ||
          query.market ||
          query.industry ||
          query.group ||
          activeAlertFilter ||
          activeRangeCount > 0,
      ),
    [query.keyword, query.market, query.industry, query.group, activeAlertFilter, activeRangeCount],
  )
  const visibleCodeSet = useMemo(() => new Set(visible.map((item) => item.code)), [visible])
  const visibleSelectedCodes = useMemo(
    () => [...selectedCodes].filter((code) => visibleCodeSet.has(code)),
    [selectedCodes, visibleCodeSet],
  )
  const hiddenSelectedCount = selectedCodes.size - visibleSelectedCodes.length
  const allVisibleSelected =
    visible.length > 0 && visible.every((item) => selectedCodes.has(item.code))

  function toggleAlertFilter(target: Exclude<WatchAlertFilter, "">) {
    setQuery((prev) => {
      const cur: WatchAlertFilter = prev.alertFilter || (prev.onlyAlerts ? "all" : "")
      const next: WatchAlertFilter = cur === target ? "" : target
      return { ...prev, alertFilter: next, onlyAlerts: next === "all" }
    })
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

  const confirmRemove = useCallback(async (code: string) => {
    setRemoving(true)
    try {
      await onRemove(code)
      if (mountedRef.current) setPendingCode(null)
    } catch {
      /* 上层已提示失败，保留确认状态以便重试。 */
    } finally {
      if (mountedRef.current) setRemoving(false)
    }
  }, [onRemove])

  const handleAskRemove = useCallback((code: string) => setPendingCode(code), [])
  const handleCancelRemove = useCallback(() => setPendingCode(null), [])
  const handleConfirmRemove = useCallback((code: string) => {
    void confirmRemove(code)
  }, [confirmRemove])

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
    return <div className="empty-state-modern"><h3>正在读取自选池…</h3></div>
  }

  return (
    <section className={`watch-page is-${prefs.view}`} aria-label="自选池">
      <header className="watch-head">
        <div>
          <h2>自选池</h2>
          <p>记录加入日期、当时价格和原因。现价单独刷新，不会覆盖自选价格。仅作个人记录，不构成投资建议。</p>
        </div>
        <div className="watch-head-actions">
          <div className="view-mode-toggle" role="group" aria-label="自选视图">
            <button type="button" className={prefs.view === "cards" ? "on" : ""} onClick={() => commitPrefs((prev) => ({ ...prev, view: "cards" }))}>卡片</button>
            <button type="button" className={prefs.view === "list" ? "on" : ""} onClick={() => commitPrefs((prev) => ({ ...prev, view: "list" }))}>列表</button>
          </div>
          <button type="button" className="btn" onClick={onRefresh} disabled={refreshing || items.length === 0}>
            {refreshing ? "刷新中…" : "刷新行情"}
          </button>
          {onBatchAdd ? (
            <button type="button" className="btn" onClick={() => setBatchModalOpen(true)}>
              批量导入
            </button>
          ) : null}
          <button type="button" className="btn primary" onClick={onAdd}>添加自选</button>
        </div>
      </header>

      <div className="watch-summary">
        <span><strong>{items.length}</strong> 只自选</span>
        <span className="up">高于成本 {above}</span>
        <span className="down">低于成本 {below}</span>
        {avgReturn != null ? (
          <span className={`font-mono ${avgReturn > 0 ? "up" : avgReturn < 0 ? "down" : ""}`}>
            均盈 {avgReturn > 0 ? "+" : ""}{avgReturn.toFixed(2)}%
          </span>
        ) : null}
        {winRate != null ? <span className="font-mono">胜率 {winRate}%</span> : null}
        {avgToday != null ? (
          <span className={`font-mono ${avgToday > 0 ? "up" : avgToday < 0 ? "down" : ""}`}>
            今日均涨 {avgToday > 0 ? "+" : ""}{avgToday.toFixed(2)}%
          </span>
        ) : null}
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
        {quoteError ? <span className="warn">{quoteError}</span> : null}
      </div>

      {items.length > 0 && (groups.length > 0 || alerts.total > 0) ? (
        <div className="watch-group-bar" role="region" aria-label="自选分组与提醒筛选">
          <button
            type="button"
            className={`watch-group-pill${!query.group && !activeAlertFilter ? " on" : ""}`}
            onClick={() => setQuery((prev) => ({ ...prev, group: "", alertFilter: "", onlyAlerts: false }))}
          >
            全部 ({items.length})
          </button>
          {groups.map((name) => (
            <button
              key={name}
              type="button"
              className={`watch-group-pill${query.group === name ? " on" : ""}`}
              onClick={() =>
                setQuery((prev) => ({ ...prev, group: prev.group === name ? "" : name }))
              }
            >
              {name}
            </button>
          ))}
          {hasUngrouped ? (
            <button
              type="button"
              className={`watch-group-pill${query.group === "__ungrouped__" ? " on" : ""}`}
              onClick={() =>
                setQuery((prev) => ({
                  ...prev,
                  group: prev.group === "__ungrouped__" ? "" : "__ungrouped__",
                }))
              }
            >
              未分组
            </button>
          ) : null}
          {alerts.total > 0 ? (
            <button
              type="button"
              className={`watch-group-pill is-alert${activeAlertFilter === "all" ? " on" : ""}`}
              aria-pressed={activeAlertFilter === "all"}
              onClick={() => toggleAlertFilter("all")}
            >
              仅看触发提醒 ({alerts.total})
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="watch-inline-error">
          <span>自选池读取失败：{error}</span>
          <button type="button" className="btn" onClick={onRetry}>重试</button>
        </div>
      ) : null}

      {items.length === 0 && !error ? (
        <div className="empty-state-modern">
          <div className="empty-icon-wrap">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
          </div>
          <h3>还没有自选股票</h3>
          <p>从连涨、涨停或昨日涨停里加入，也可以手动填写代码、价格和原因。</p>
          <div className="watch-empty-actions">
            <button type="button" className="btn primary" onClick={onAdd}>手动添加</button>
            {onBatchAdd ? (
              <button type="button" className="btn" onClick={() => setBatchModalOpen(true)}>批量导入代码</button>
            ) : null}
            <button type="button" className="btn" onClick={() => onOpenPage("lxsz")}>去连涨天梯挑选</button>
          </div>
        </div>
      ) : (
        <>
          <div className="watch-toolbar">
            <label className="watch-search">
              <input
                ref={searchRef}
                type="search"
                value={query.keyword}
                placeholder="搜索代码、名称、行业或原因"
                aria-label="搜索自选"
                onChange={(event) => setQuery((prev) => ({ ...prev, keyword: event.target.value }))}
              />
            </label>
            <label className="watch-sort">
              <span>市场</span>
              <select aria-label="市场筛选" value={query.market} onChange={(event) => setQuery((prev) => ({ ...prev, market: event.target.value }))}>
                <option value="">全部市场</option>
                {markets.map((market) => <option key={market} value={market}>{market}</option>)}
              </select>
            </label>
            <label className="watch-sort">
              <span>行业</span>
              <select aria-label="行业筛选" value={query.industry} onChange={(event) => setQuery((prev) => ({ ...prev, industry: event.target.value }))}>
                <option value="">全部行业</option>
                {industries.map((industry) => <option key={industry} value={industry}>{industry}</option>)}
              </select>
            </label>
            <label className="watch-sort">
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
                {sortOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <button
              type="button"
              className={`btn${filtersOpen ? " primary" : ""}`}
              aria-expanded={filtersOpen}
              onClick={() => togglePanel("filters")}
            >
              区间筛选{activeRangeCount > 0 ? ` (${activeRangeCount})` : ""}
            </button>
            <button
              type="button"
              className={`btn${columnsOpen ? " primary" : ""}`}
              aria-expanded={columnsOpen}
              onClick={() => togglePanel("columns")}
            >
              展示字段
            </button>
            <button
              type="button"
              className={`btn${exportOpen ? " primary" : ""}`}
              aria-expanded={exportOpen}
              disabled={items.length === 0}
              title={items.length === 0 ? "没有可导出的自选" : "导出 Excel"}
              onClick={() => togglePanel("export")}
            >
              导出 Excel
            </button>
            {hasWatchFilter ? (
              <button type="button" className="btn" onClick={resetQuery}>重置筛选</button>
            ) : null}
            <span className="watch-count">筛选后 {visible.length} / {items.length}</span>
          </div>

          {filtersOpen ? (
            <div className="watch-panel" aria-label="区间筛选">
              <div className="watch-panel-head">
                <strong>数值区间</strong>
                <button type="button" className="btn" onClick={resetQuery}>重置筛选</button>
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
                <button type="button" className="btn" onClick={() => commitPrefs((prev) => ({ ...prev, order: defaultWatchPrefs().order, hidden: defaultWatchPrefs().hidden }))}>恢复默认</button>
              </div>
              <p>代码和简称始终显示。这里的顺序同时用于列表和 Excel。</p>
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
                          className="btn"
                          aria-label={`上移 ${column.label}`}
                          disabled={index === 0}
                          onClick={() => commitPrefs((prev) => ({ ...prev, order: moveColumn(prev.order, id, -1) }))}
                        >
                          上移
                        </button>
                        <button
                          type="button"
                          className="btn"
                          aria-label={`下移 ${column.label}`}
                          disabled={index === prefs.order.length - 1}
                          onClick={() => commitPrefs((prev) => ({ ...prev, order: moveColumn(prev.order, id, 1) }))}
                        >
                          下移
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
                <span>文件名类似 {EXPORT_FILENAME_SAMPLE}</span>
              </div>
              <p>在本机生成工作簿，不上传自选。股票代码按文本保存以保留前导零；缺失留空，0 会保留。导出顺序与当前排序一致，列与当前展示字段一致。</p>
              <div className="watch-export-scopes" role="radiogroup" aria-label="导出范围">
                <label>
                  <input type="radio" name="watch-export-scope" checked={effectiveExportScope === "all"} onChange={() => { setExportNote(null); setExportScope("all") }} />
                  全部自选（{sortedAll.length}）
                </label>
                <label>
                  <input type="radio" name="watch-export-scope" checked={effectiveExportScope === "filtered"} disabled={visible.length === 0} onChange={() => { setExportNote(null); setExportScope("filtered") }} />
                  当前筛选结果（{visible.length}）
                </label>
              </div>
              <p>本次列：{columns.map(exportHeader).join("、")}</p>
              <div className="watch-editor-actions">
                <button type="button" className="btn primary" disabled={exporting || exportCount === 0} onClick={() => void runExport()}>
                  {exporting ? "正在导出…" : exportCount === 0 ? "没有可导出的行" : `导出 ${exportCount} 行`}
                </button>
                {exportNote?.tone === "error" ? <button type="button" className="btn" onClick={() => void runExport()} disabled={exporting}>重试</button> : null}
              </div>
              {exportNote ? <p className={exportNote.tone === "error" ? "watch-form-error" : "watch-export-ok"}>{exportNote.text}</p> : null}
            </div>
          ) : null}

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

          {visible.length === 0 ? (
            <div className="empty-state-modern">
              <h3>没有符合筛选条件的自选</h3>
              <p>
                {filtered.errors.length > 0
                  ? `筛选区间存在问题：${filtered.errors.join("；")}`
                  : `当前已筛选条件过滤掉了全部 ${items.length} 只自选，可重置筛选查看全部。`}
              </p>
              <button type="button" className="btn primary" onClick={resetQuery}>重置筛选</button>
            </div>
          ) : prefs.view === "list" ? (
            <div className="watch-table-wrap">
              <table className="watch-table">
                <thead>
                  <tr>
                    {(onBatchGroup || onBatchRemove) ? (
                      <th className="watch-check-col">
                        <input
                          type="checkbox"
                          aria-label="全选当前自选"
                          checked={allVisibleSelected}
                          onChange={toggleSelectAllVisible}
                        />
                      </th>
                    ) : null}
                    {columns.map((id) => {
                      const column = columnById(id)
                      const numeric = column.kind !== "text" && column.kind !== "date"
                      const ariaSort = column.sortKey
                        ? (sortKey === column.sortKey ? (sortDir === "asc" ? "ascending" : "descending") : "none")
                        : undefined
                      return (
                        <th key={id} className={numeric ? "num" : undefined} aria-sort={ariaSort}>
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
                      removing={removing}
                      onOpen={onOpen}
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
                  removing={removing}
                  onOpen={onOpen}
                  onEdit={onEdit}
                  onAskRemove={handleAskRemove}
                  onCancelRemove={handleCancelRemove}
                  onConfirmRemove={handleConfirmRemove}
                />
              ))}
            </div>
          )}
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
}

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

const WatchTableRow = memo(function WatchTableRow({
  item,
  quote,
  columns,
  selectable,
  selected,
  active,
  onToggleSelect,
  pending,
  removing,
  onOpen,
  onEdit,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
}: RowProps & {
  columns: WatchColumnId[]
  selectable: boolean
  selected: boolean
  active: boolean
  onToggleSelect: (code: string) => void
  onOpen: (entry: WatchEntry) => void
}) {
  const alertStatus = watchAlertStatus(item, quote)
  return (
    <tr
      className={`${pending ? "is-pending" : ""} ${selected ? "is-selected" : ""} ${active ? "is-active" : ""}`.trim()}
      onClick={(e) => {
        const target = e.target as HTMLElement | null
        if (target?.closest("button, a, input, label, select")) return
        if (window.getSelection?.()?.toString().trim()) return
        onOpen(item)
      }}
    >
      {selectable ? (
        <td className="watch-check-col" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            aria-label={`选择 ${item.name} ${item.code}`}
            checked={selected}
            onChange={() => onToggleSelect(item.code)}
          />
        </td>
      ) : null}
      {columns.map((id) => {
        const column = columnById(id)
        const cell = watchCell(id, item, quote)
        const numeric = column.kind !== "text" && column.kind !== "date"
        const tone = id === "todayPct" || id === "sinceAdded" ? pctClass(cell.kind === "number" ? cell.value : null) : ""
        return (
          <td key={id} className={`${numeric ? "num" : ""} ${tone}`.trim()}>
            {id === "name" || id === "code" ? (
              <button type="button" className="watch-name" onClick={() => onOpen(item)}>
                {id === "name" ? <strong>{item.name}</strong> : <span>{item.code}</span>}
              </button>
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
    <button type="button" className={active ? "on" : ""} onClick={onClick}>
      {label}{active ? (dir === "asc" ? " ↑" : " ↓") : ""}
    </button>
  )
}

const WatchCard = memo(function WatchCard({
  item,
  quote,
  selectable,
  selected,
  active,
  onToggleSelect,
  onOpen,
  ...actions
}: RowProps & {
  selectable: boolean
  selected: boolean
  active: boolean
  onToggleSelect: (code: string) => void
  onOpen: (entry: WatchEntry) => void
}) {
  const change = changeSinceAdded(item.addedPrice, quote?.price)
  const alertStatus = watchAlertStatus(item, quote)
  const alertSummary = formatAlertSummary(item, quote)
  return (
    <article
      className={`watch-card ${actions.pending ? "is-pending" : ""} ${selected ? "is-selected" : ""} ${active ? "is-active" : ""}`.trim()}
    >
      <div className="watch-card-top">
        {selectable ? (
          <input
            type="checkbox"
            className="watch-card-check"
            aria-label={`选择 ${item.name} ${item.code}`}
            checked={selected}
            onChange={() => onToggleSelect(item.code)}
          />
        ) : null}
        <button type="button" className="watch-card-main" onClick={() => onOpen(item)}>
          <div className="watch-card-title">
            <strong>{item.name}</strong>
            <span>{item.code}</span>
            <em>{sourceLabel(item.source)}</em>
            {item.group?.trim() ? <span className="watch-group-tag">{item.group.trim()}</span> : null}
            {alertStatus ? (
              <span className={`watch-alert-badge is-${alertStatus === "hit-target" ? "target" : "stop"}`}>
                {watchAlertLabel(alertStatus)}
              </span>
            ) : null}
          </div>
          <p>{item.reason}</p>
        </button>
      </div>
      <dl>
        <div><dt>自选日期</dt><dd>{item.addedDate}</dd></div>
        <div><dt>自选价格</dt><dd>{formatWatchPrice(item.addedPrice)}</dd></div>
        <div><dt>现价</dt><dd>{formatWatchPrice(quote?.price)}</dd></div>
        <div><dt>自选以来</dt><dd className={pctClass(change)}>{formatSignedPct(change)}</dd></div>
        <div><dt>今日</dt><dd className={pctClass(quote?.changePct)}>{formatSignedPct(quote?.changePct)}</dd></div>
        {alertSummary ? (
          <div>
            <dt>价格提醒</dt>
            <dd className={alertStatus === "hit-target" ? "up" : alertStatus === "hit-stop" ? "down" : ""}>
              {alertSummary}
            </dd>
          </div>
        ) : null}
        <div><dt>连涨</dt><dd>{quote?.riseDays == null ? "--" : `${quote.riseDays}天`}</dd></div>
        <div><dt>连板</dt><dd>{quote?.limitDays == null ? "--" : `${quote.limitDays}板`}</dd></div>
        <div><dt>换手</dt><dd>{quote?.turnover == null ? "--" : `${quote.turnover.toFixed(2)}%`}</dd></div>
        <div><dt>量比</dt><dd>{quote?.volumeRatio == null ? "--" : quote.volumeRatio.toFixed(2)}</dd></div>
        <div><dt>成交额</dt><dd>{quote?.amount == null ? "--" : (formatAmount(quote.amount) || "0.00万")}</dd></div>
        <div><dt>行业</dt><dd>{quote?.industry || item.industry || "--"}</dd></div>
      </dl>
      <RowActions {...actions} item={item} />
    </article>
  )
})

type RowProps = {
  item: WatchEntry
  quote?: WatchQuote
  pending: boolean
  removing: boolean
  onEdit: (entry: WatchEntry) => void
  onAskRemove: (code: string) => void
  onCancelRemove: () => void
  onConfirmRemove: (code: string) => void
}

function RowActions({ item, pending, removing, onEdit, onAskRemove, onCancelRemove, onConfirmRemove }: Omit<RowProps, "quote">) {
  return (
    <div className="watch-actions">
      <TonghuashunButton code={item.code} name={item.name} className="btn" />
      <button type="button" className="btn" aria-label={`编辑 ${item.name} ${item.code}`} onClick={() => onEdit(item)}>编辑</button>
      {pending ? (
        <>
          <button type="button" className="btn danger" aria-label={`确认移除 ${item.name} ${item.code}`} onClick={() => onConfirmRemove(item.code)} disabled={removing}>
            {removing ? "移除中…" : "确认移除"}
          </button>
          <button type="button" className="btn" onClick={onCancelRemove} disabled={removing}>取消</button>
        </>
      ) : (
        <button type="button" className="btn danger" aria-label={`移除 ${item.name} ${item.code}`} onClick={() => onAskRemove(item.code)}>移除</button>
      )}
    </div>
  )
}
