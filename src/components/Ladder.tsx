import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from "react"
import { copyText } from "../clipboard"
import { useIsMobile } from "../hooks/useIsMobile"
import { useLongPress } from "../longPress"
import {
  formatUptrendSummary,
  formatVolumeRatio,
  getBodyPct,
  getOpenGainPct,
  getRecentDailyPcts,
  getRecentUptrend,
  getRetailIndex,
  getTodayPct,
  groupByDays,
  groupByUptrendDays,
  normalizeNumber,
  normalizeStockCode,
  pctClass,
  shouldHighlight,
} from "../stock"
import {
  evaluateStrategyRow,
  getRowStrategyTelemetry,
  groupByStrategyTier,
  type StrategyId,
} from "../strategies"
import type { BoardKind, HighlightRule, SortDir, SortKey, StockRow, ViewMode } from "../types"
import { TonghuashunButton } from "./TonghuashunButton"

const CARD_BATCH = 96
const LIST_BATCH = 120

function hasActiveTextSelection(): boolean {
  if (typeof window === "undefined") return false
  const sel = window.getSelection?.()
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0)
}

type Props = {
  rows: StockRow[]
  filtered: StockRow[]
  viewMode: ViewMode
  rule: HighlightRule
  selectedCode: string | null
  loading?: boolean
  refreshing: boolean
  sortKey?: SortKey
  sortDir?: SortDir
  onSortColumn?: (key: SortKey) => void
  onCopyError?: () => void
  onRefresh: () => void
  onReset: () => void
  onSelect: (code: string) => void
  onContextStock: (item: StockRow, x: number, y: number) => void
  board?: BoardKind
  dailyPctDays?: number | null
  recentUptrend?: boolean
  strategyId?: StrategyId | null
  strategyPullbackOnly?: boolean
  strategyIncludeAccel?: boolean
  precomputedGroups?: { day: number; items: StockRow[] }[]
  watchedCodes?: ReadonlySet<string>
  isWatched?: (code: string) => boolean
  onWatch?: (item: StockRow) => void
}

export const Ladder = memo(function Ladder({
  rows,
  filtered,
  viewMode,
  rule,
  selectedCode,
  loading = false,
  refreshing,
  sortKey,
  sortDir = "desc",
  onSortColumn,
  onCopyError,
  onRefresh,
  onReset,
  onSelect,
  onContextStock,
  board = "lxsz",
  dailyPctDays = null,
  recentUptrend = false,
  strategyId = null,
  strategyPullbackOnly = false,
  strategyIncludeAccel = false,
  precomputedGroups,
  watchedCodes,
  isWatched,
  onWatch,
}: Props) {
  const isMobile = useIsMobile()
  const batchSize = viewMode === "list" ? LIST_BATCH : CARD_BATCH
  const [limitState, setLimitState] = useState<{ list: StockRow[]; mode: ViewMode; limit: number }>({
    list: filtered,
    mode: viewMode,
    limit: batchSize,
  })
  const visibleLimit =
    limitState.list === filtered && limitState.mode === viewMode ? limitState.limit : batchSize
  const hasMore = filtered.length > visibleLimit
  const remainingCount = filtered.length - visibleLimit

  const loadMore = useCallback(() => {
    setLimitState((cur) => {
      const base = cur.list === filtered && cur.mode === viewMode ? cur.limit : batchSize
      const next = Math.min(filtered.length, base + batchSize)
      return cur.list === filtered && cur.mode === viewMode && cur.limit === next
        ? cur
        : { list: filtered, mode: viewMode, limit: next }
    })
  }, [filtered, viewMode, batchSize])

  const sentinelRef = useRef<HTMLDivElement>(null)
  const sentinelVisibleRef = useRef(false)
  useEffect(() => {
    if (!hasMore || typeof IntersectionObserver === "undefined") {
      sentinelVisibleRef.current = false
      return
    }
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        const intersecting = entries.some((entry) => entry.isIntersecting)
        sentinelVisibleRef.current = intersecting
        if (intersecting) {
          loadMore()
        }
      },
      { rootMargin: "600px 0px" },
    )
    observer.observe(el)
    return () => {
      sentinelVisibleRef.current = false
      observer.disconnect()
    }
  }, [hasMore, loadMore])

  // 若加载一批后哨兵仍停留在 rootMargin 视口内，IntersectionObserver 不会二次触发，此处通过 rAF 续载防止停滞。
  useEffect(() => {
    if (!hasMore || !sentinelVisibleRef.current) return
    const frame = window.requestAnimationFrame(() => {
      if (sentinelVisibleRef.current) loadMore()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [visibleLimit, hasMore, loadMore])

  const rowByCode = useMemo(() => {
    const map = new Map<string, StockRow>()
    for (let i = 0; i < filtered.length; i += 1) {
      map.set(filtered[i]["股票代码"], filtered[i])
    }
    return map
  }, [filtered])

  const pressedItemRef = useRef<StockRow | null>(null)
  const press = useLongPress((x, y) => {
    const target = pressedItemRef.current
    if (target) onContextStock(target, x, y)
  })
  const handleContainerPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      const target = e.target as HTMLElement | null
      if (!target || target.closest("button, a, input, select")) {
        pressedItemRef.current = null
        return
      }
      const host = target.closest<HTMLElement>("[data-stock-code]")
      const code = host?.dataset.stockCode
      const item = code ? rowByCode.get(code) ?? null : null
      pressedItemRef.current = item
      if (item) press.onPointerDown(e)
    },
    [rowByCode, press],
  )

  const [copiedCode, setCopiedCode] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const copySeqRef = useRef(0)
  useEffect(
    () => () => {
      if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    },
    [],
  )
  const handleCopyCode = useCallback(async (code: string) => {
    const seq = ++copySeqRef.current
    const ok = await copyText(code)
    if (seq !== copySeqRef.current) return
    if (!ok) {
      onCopyError?.()
      return
    }
    setCopiedCode(code)
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      if (seq === copySeqRef.current) {
        setCopiedCode((cur) => (cur === code ? null : cur))
      }
    }, 1200)
  }, [onCopyError])

  const strategyEvalOpts = useMemo(
    () => ({
      rule,
      uptrendWithPullback: strategyPullbackOnly,
      includeBreakoutAccel: strategyIncludeAccel,
    }),
    [rule, strategyPullbackOnly, strategyIncludeAccel],
  )

  const groups = useMemo(() => {
    if (viewMode !== "cards") return []
    if (precomputedGroups) return precomputedGroups
    return strategyId
      ? groupByStrategyTier(filtered, strategyId, strategyEvalOpts)
      : recentUptrend
        ? groupByUptrendDays(filtered)
        : groupByDays(filtered)
  }, [precomputedGroups, filtered, viewMode, recentUptrend, strategyId, strategyEvalOpts])

  const [collapsedTiers, setCollapsedTiers] = useState<ReadonlySet<number>>(() => new Set())
  useEffect(() => {
    setCollapsedTiers(new Set())
  }, [board, strategyId, recentUptrend])

  const toggleTierCollapse = useCallback((day: number) => {
    setCollapsedTiers((cur) => {
      const next = new Set(cur)
      if (next.has(day)) next.delete(day)
      else next.add(day)
      return next
    })
  }, [])

  const containerRef = useRef<HTMLDivElement>(null)
  const lastScrolledKeyRef = useRef<string | null>(null)
  const pendingScrollCodeRef = useRef<string | null>(null)

  // 当键盘切股或外部跳转（历史回溯/板块热度/AI选股）选中标的时，自动扩展分批上限并平滑滚入视口；
  // 用户浏览中触发 loadMore 增量加载时绝不把滚动条强行拉回已选标的。
  useEffect(() => {
    if (!selectedCode) {
      lastScrolledKeyRef.current = null
      pendingScrollCodeRef.current = null
      return
    }
    const scrollKey = `${selectedCode}|${viewMode}`
    const shouldScroll =
      lastScrolledKeyRef.current !== scrollKey || pendingScrollCodeRef.current === selectedCode
    if (!shouldScroll) return
    let targetIdx = -1
    if (viewMode === "list") {
      targetIdx = filtered.findIndex((row) => row["股票代码"] === selectedCode)
    } else {
      let offset = 0
      for (const g of groups) {
        const localIdx = g.items.findIndex((row) => row["股票代码"] === selectedCode)
        if (localIdx >= 0) {
          targetIdx = offset + localIdx
          break
        }
        offset += g.items.length
      }
    }
    if (targetIdx < 0) return
    if (filtered.length > visibleLimit && targetIdx >= visibleLimit) {
      pendingScrollCodeRef.current = selectedCode
      const next = Math.min(filtered.length, Math.ceil((targetIdx + 1) / batchSize) * batchSize)
      setLimitState({ list: filtered, mode: viewMode, limit: next })
      return
    }
    lastScrolledKeyRef.current = scrollKey
    pendingScrollCodeRef.current = null
    let innerFrame = 0
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(selectedCode)
        : selectedCode.replace(/["\\]/g, "\\$&")
    const frame = window.requestAnimationFrame(() => {
      innerFrame = window.requestAnimationFrame(() => {
        const root = containerRef.current ?? document
        root
          .querySelector<HTMLElement>(`[data-stock-code="${escaped}"]`)
          ?.scrollIntoView?.({ block: "nearest" })
      })
    })
    return () => {
      window.cancelAnimationFrame(frame)
      if (innerFrame) window.cancelAnimationFrame(innerFrame)
    }
  }, [selectedCode, filtered, groups, viewMode, visibleLimit, batchSize])

  const visibleGroups = useMemo(() => {
    if (viewMode !== "cards") return []
    if (filtered.length <= visibleLimit) {
      return groups.map((g) => ({ day: g.day, totalCount: g.items.length, items: g.items }))
    }
    const sliced: Array<{ day: number; totalCount: number; items: StockRow[] }> = []
    let budget = visibleLimit
    for (let i = 0; i < groups.length && budget > 0; i += 1) {
      const g = groups[i]
      if (g.items.length <= budget) {
        sliced.push({ day: g.day, totalCount: g.items.length, items: g.items })
        budget -= g.items.length
      } else {
        sliced.push({ day: g.day, totalCount: g.items.length, items: g.items.slice(0, budget) })
        budget = 0
      }
    }
    return sliced
  }, [groups, viewMode, filtered.length, visibleLimit])

  const visibleListRows = useMemo(
    () => (viewMode === "list" ? (hasMore ? filtered.slice(0, visibleLimit) : filtered) : []),
    [viewMode, filtered, hasMore, visibleLimit],
  )

  const selectedDay = useMemo(() => {
    if (!selectedCode) return null
    const row = rowByCode.get(selectedCode)
    if (!row) return null
    if (strategyId) return evaluateStrategyRow(strategyId, row, strategyEvalOpts).score >= 78 ? 2 : 1
    return recentUptrend ? (getRecentUptrend(row)?.days ?? 0) : Number(row["连涨天数"]) || 0
  }, [selectedCode, rowByCode, recentUptrend, strategyId, strategyEvalOpts])

  // 若外部跳转或快捷键选中了已折叠梯队内的标的，自动展开该梯队以便定位
  useEffect(() => {
    if (selectedDay == null) return
    setCollapsedTiers((cur) => {
      if (!cur.has(selectedDay)) return cur
      const next = new Set(cur)
      next.delete(selectedDay)
      return next
    })
  }, [selectedDay])

  const copiedDay = useMemo(() => {
    if (!copiedCode) return null
    const row = rowByCode.get(copiedCode)
    if (!row) return null
    if (strategyId) return evaluateStrategyRow(strategyId, row, strategyEvalOpts).score >= 78 ? 2 : 1
    return recentUptrend ? (getRecentUptrend(row)?.days ?? 0) : Number(row["连涨天数"]) || 0
  }, [copiedCode, rowByCode, recentUptrend, strategyId, strategyEvalOpts])

  const checkWatched = useCallback(
    (code: string) => {
      if (watchedCodes) return watchedCodes.has(code) || watchedCodes.has(normalizeStockCode(code))
      return Boolean(isWatched?.(code))
    },
    [watchedCodes, isWatched],
  )

  if (!rows.length) {
    if (loading || refreshing) {
      const statusText = refreshing ? "正在同步最新行情…" : "正在读取本地快照…"
      return (
        <div className="ladder-skeleton" role="status" aria-live="polite" aria-busy="true">
          <div className="ladder-skeleton-head">
            <span className="refresh-banner-spinner" aria-hidden="true" />
            <span>{statusText}</span>
          </div>
          {viewMode === "list" ? (
            <div className="table-wrap skeleton-table-wrap" aria-hidden="true">
              {Array.from({ length: 8 }, (_, idx) => (
                <div key={idx} className="skeleton-table-row">
                  <span className="skeleton-block" style={{ width: 132, height: 14 }} />
                  <span className="skeleton-block" style={{ width: 42, height: 14 }} />
                  <span className="skeleton-block" style={{ width: 64, height: 14 }} />
                  <span className="skeleton-block" style={{ width: 56, height: 14 }} />
                  <span className="skeleton-block" style={{ width: 56, height: 14 }} />
                  <span className="skeleton-block" style={{ width: 72, height: 14 }} />
                </div>
              ))}
            </div>
          ) : (
            <div className="modern-cards-grid" aria-hidden="true">
              {Array.from({ length: 6 }, (_, idx) => (
                <div key={idx} className="skeleton-card">
                  <div className="skeleton-card-row">
                    <span className="skeleton-block" style={{ width: "48%", height: 15 }} />
                    <span className="skeleton-block" style={{ width: 48, height: 13 }} />
                  </div>
                  <div className="skeleton-card-row">
                    <span className="skeleton-block" style={{ width: "40%", height: 22 }} />
                    <span className="skeleton-block" style={{ width: "34%", height: 14 }} />
                  </div>
                  <div className="skeleton-card-row skeleton-card-foot">
                    <span className="skeleton-block" style={{ width: "58%", height: 11 }} />
                    <span className="skeleton-block" style={{ width: "26%", height: 11 }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )
    }
    return (
      <div className="empty-state-modern">
        <div className="empty-icon-wrap">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 3v18h18" />
            <path d="m7 15 4-4 3 3 6-6" />
          </svg>
        </div>
        <h3>暂无行情快照</h3>
        <p>本地尚未拉取最新交易日天梯数据，点击下方立即同步。</p>
        <button type="button" className="btn primary" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "正在同步…" : "立即同步行情"}
        </button>
      </div>
    )
  }

  if (!filtered.length) {
    return (
      <div className="empty-state-modern">
        <div className="empty-icon-wrap">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </div>
        <h3>无匹配标的</h3>
        <p>
          {strategyId
            ? "当前策略在当前行情与附加筛选下暂无命中标的，可切换上方策略、放宽附加条件或刷新全市场行情。"
            : "当前筛选条件或关键词过滤了所有股票，可一键清空筛选查看全部标的。"}
        </p>
        <button type="button" className="btn primary" onClick={onReset}>
          {strategyId ? "清空附加筛选" : "清空全部筛选"}
        </button>
      </div>
    )
  }

  const renderSortTh = (label: string, key: SortKey, className = "num") => {
    const active = sortKey === key
    const ariaSort = active ? (sortDir === "asc" ? "ascending" : "descending") : "none"
    if (!onSortColumn) {
      return <th className={className}>{label}</th>
    }
    return (
      <th className={className} aria-sort={ariaSort}>
        <button
          type="button"
          className={`table-sort-btn${active ? " is-active" : ""}`}
          onClick={() => onSortColumn(key)}
          title={`按${label}排序（点击切换升降序）`}
        >
          <span>{label}</span>
          {active ? (
            <span className="table-sort-dir" aria-hidden="true">
              {sortDir === "asc" ? "↑" : "↓"}
            </span>
          ) : (
            <span className="table-sort-idle" aria-hidden="true">
              ⇅
            </span>
          )}
        </button>
      </th>
    )
  }

  if (viewMode === "list") {
    const primarySortKey: SortKey = strategyId ? "strategyScore" : "days"
    const heroSortKey: SortKey =
      strategyId === "jjzt-open-red"
        ? "openGainPct"
        : strategyId === "zt-strong-first-board"
          ? "firstSeal"
          : strategyId
            ? "profitRatio"
            : recentUptrend
              ? "trendPct"
              : board === "jjzt"
                ? "openGainPct"
                : "pct"
    return (
      <div ref={containerRef} className={loading ? "is-loading-dim" : undefined}>
        <div className="table-wrap">
          <table className="list modern-table">
          <colgroup>
            <col className="col-w-stock" />
            <col className="col-w-day" />
            <col className="col-w-pct" />
            <col className="col-w-price" />
            <col className="col-w-pct" />
            <col className="col-w-pct" />
            <col className="col-w-pct" />
            <col className="col-w-pct" />
            <col className="col-w-vr" />
            <col className="col-w-ind" />
            <col className="col-w-act" />
          </colgroup>
          <thead>
            <tr>
              <th>标的</th>
              {renderSortTh(strategyId ? "契合" : board === "lxsz" ? "连涨" : "连板", primarySortKey)}
              {renderSortTh(
                strategyId === "jjzt-open-red"
                  ? "今开"
                  : strategyId === "zt-strong-first-board"
                    ? "首封"
                    : strategyId
                      ? "获利盘"
                      : recentUptrend
                        ? "趋势"
                        : board === "jjzt"
                          ? "今开"
                          : "累计",
                heroSortKey,
              )}
              {renderSortTh("现价", "price")}
              {renderSortTh("今日", "todayPct")}
              {renderSortTh("实体", "bodyPct")}
              {renderSortTh("散户", "retail")}
              {renderSortTh("换手", "todayTurnover")}
              {renderSortTh("量比", "volumeRatio")}
              <th>行业</th>
              <th className="col-action">操作</th>
            </tr>
          </thead>
          <tbody
            onPointerDown={handleContainerPointerDown}
            onPointerMove={press.onPointerMove}
            onPointerUp={press.onPointerUp}
            onPointerCancel={press.onPointerCancel}
            onPointerLeave={press.onPointerLeave}
          >
            {visibleListRows.map((item) => {
              const code = item["股票代码"]
              return (
                <StockTableRow
                  key={code}
                  item={item}
                  rule={rule}
                  active={selectedCode === code}
                  copied={copiedCode === code}
                  board={board}
                  dailyPctDays={dailyPctDays}
                  recentUptrend={recentUptrend}
                  strategyId={strategyId}
                  strategyPullbackOnly={strategyPullbackOnly}
                  strategyIncludeAccel={strategyIncludeAccel}
                  onSelect={onSelect}
                  onCopyCode={handleCopyCode}
                  onContextStock={onContextStock}
                  consumeLongPressClick={press.consumeClick}
                  watched={checkWatched(code)}
                  onWatch={onWatch}
                />
              )
            })}
          </tbody>
        </table>
      </div>
      {hasMore ? (
        <div ref={sentinelRef} className="ladder-load-more">
          <button type="button" className="btn" onClick={loadMore}>
            继续加载（剩余 {remainingCount} 只）
          </button>
        </div>
      ) : null}
    </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={`ladder-list${loading ? " is-loading-dim" : ""}`}
      onPointerDown={handleContainerPointerDown}
      onPointerMove={press.onPointerMove}
      onPointerUp={press.onPointerUp}
      onPointerCancel={press.onPointerCancel}
      onPointerLeave={press.onPointerLeave}
    >
      {visibleGroups.map((group) => (
        <LadderGroup
          key={group.day}
          day={group.day}
          totalCount={group.totalCount}
          items={group.items}
          rule={rule}
          board={board}
          dailyPctDays={dailyPctDays}
          recentUptrend={recentUptrend}
          strategyId={strategyId}
          strategyPullbackOnly={strategyPullbackOnly}
          strategyIncludeAccel={strategyIncludeAccel}
          isMobile={isMobile}
          collapsed={collapsedTiers.has(group.day)}
          onToggleCollapse={toggleTierCollapse}
          activeCode={group.day === selectedDay ? selectedCode : null}
          copiedCode={group.day === copiedDay ? copiedCode : null}
          watchedCodes={watchedCodes}
          isWatched={isWatched}
          onSelect={onSelect}
          onContextStock={onContextStock}
          onCopyCode={handleCopyCode}
          consumeLongPressClick={press.consumeClick}
          onWatch={onWatch}
        />
      ))}
      {hasMore ? (
        <div ref={sentinelRef} className="ladder-load-more">
          <button type="button" className="btn" onClick={loadMore}>
            继续加载（剩余 {remainingCount} 只）
          </button>
        </div>
      ) : null}
    </div>
  )
})

const LadderGroup = memo(function LadderGroup({
  day,
  totalCount,
  items,
  rule,
  board,
  dailyPctDays,
  recentUptrend,
  strategyId,
  strategyPullbackOnly,
  strategyIncludeAccel,
  isMobile,
  collapsed,
  onToggleCollapse,
  activeCode,
  copiedCode,
  watchedCodes,
  isWatched,
  onSelect,
  onContextStock,
  onCopyCode,
  consumeLongPressClick,
  onWatch,
}: {
  day: number
  totalCount: number
  items: StockRow[]
  rule: HighlightRule
  board: BoardKind
  dailyPctDays: number | null
  recentUptrend: boolean
  strategyId: StrategyId | null
  strategyPullbackOnly: boolean
  strategyIncludeAccel: boolean
  isMobile: boolean
  collapsed: boolean
  onToggleCollapse: (day: number) => void
  activeCode: string | null
  copiedCode: string | null
  watchedCodes?: ReadonlySet<string>
  isWatched?: (code: string) => boolean
  onSelect: (code: string) => void
  onContextStock: (item: StockRow, x: number, y: number) => void
  onCopyCode: (code: string) => void
  consumeLongPressClick: (e: SyntheticEvent) => boolean
  onWatch?: (item: StockRow) => void
}) {
  const isTopTier = strategyId ? day >= 2 : recentUptrend ? day >= 5 : day >= 4
  const isFlatTier = !strategyId && !recentUptrend && board === "lxsz" && day === 0
  const unit = board === "lxsz" ? "天" : "板"
  const badgeText = strategyId
    ? day >= 2
      ? "高契合"
      : "标准命中"
    : recentUptrend
      ? `${day} 日趋势`
      : `${day} ${unit}`
  const stageTitle = strategyId
    ? day >= 2
      ? "核心策略高分标的（契合度 ≥ 78）"
      : "符合策略全部筛选条件"
    : recentUptrend
      ? day === 5
        ? "5 日稳步走高（含震荡回调）"
        : day === 4
          ? "4 日持续上行"
          : "3 日起势走强"
      : isFlatTier
        ? "当日平盘 / 回调"
        : board === "lxsz"
          ? "连续上涨"
          : board === "jjzt"
            ? "昨日连板"
            : "连板高度"
  return (
    <section className={`group ${isTopTier ? "top-stage" : ""}${collapsed ? " is-collapsed" : ""}`}>
      <div className="group-h modern-stage-header">
        <button
          type="button"
          className={`stage-left stage-toggle-btn${collapsed ? " is-collapsed" : ""}`}
          aria-expanded={!collapsed}
          title={collapsed ? `展开 ${badgeText} 梯队` : `折叠 ${badgeText} 梯队`}
          onClick={() => onToggleCollapse(day)}
        >
          <svg
            className="stage-chevron"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <span className={`stage-badge ${isTopTier ? "top-badge" : ""}${isFlatTier ? " is-flat" : ""}`}>
            {badgeText}
          </span>
          <span className="stage-title">{stageTitle}</span>
          <span className="stage-count">{totalCount} 只</span>
        </button>
      </div>

      {!collapsed ? (
        <div className="cards modern-cards-grid">
          {items.map((item) => {
            const code = item["股票代码"]
            const watched = watchedCodes
              ? watchedCodes.has(code) || watchedCodes.has(normalizeStockCode(code))
              : Boolean(isWatched?.(code))
            return (
              <StockCard
                key={code}
                item={item}
                rule={rule}
                active={activeCode === code}
                copied={copiedCode === code}
                isMobile={isMobile}
                onSelect={onSelect}
                onContextStock={onContextStock}
                onCopyCode={onCopyCode}
                consumeLongPressClick={consumeLongPressClick}
                board={board}
                dailyPctDays={dailyPctDays}
                recentUptrend={recentUptrend}
                strategyId={strategyId}
                strategyPullbackOnly={strategyPullbackOnly}
                strategyIncludeAccel={strategyIncludeAccel}
                watched={watched}
                onWatch={onWatch}
              />
            )
          })}
        </div>
      ) : null}
    </section>
  )
})

const StockTableRow = memo(function StockTableRow({
  item,
  rule,
  active,
  copied,
  board,
  dailyPctDays,
  recentUptrend,
  strategyId,
  strategyPullbackOnly,
  strategyIncludeAccel,
  onSelect,
  onCopyCode,
  onContextStock,
  consumeLongPressClick,
  watched = false,
  onWatch,
}: {
  item: StockRow
  rule: HighlightRule
  active: boolean
  copied: boolean
  board: BoardKind
  dailyPctDays?: number | null
  recentUptrend?: boolean
  strategyId?: StrategyId | null
  strategyPullbackOnly?: boolean
  strategyIncludeAccel?: boolean
  onSelect: (code: string) => void
  onCopyCode: (code: string) => void
  onContextStock: (item: StockRow, x: number, y: number) => void
  consumeLongPressClick: (e: SyntheticEvent) => boolean
  watched?: boolean
  onWatch?: (item: StockRow) => void
}) {
  const days = Number(item["连涨天数"]) || 0
  const stratEval = strategyId
    ? evaluateStrategyRow(strategyId, item, {
        rule,
        uptrendWithPullback: strategyPullbackOnly,
        includeBreakoutAccel: strategyIncludeAccel,
      })
    : null
  const stratTel = strategyId ? getRowStrategyTelemetry(item) : null
  const uptrend = recentUptrend ? getRecentUptrend(item) : null
  const todayPct = getTodayPct(item)
  const openGainPct = getOpenGainPct(item)
  const bodyPct = getBodyPct(item)
  const pctValue = normalizeNumber(item["连续涨跌幅"])
  const heroPct =
    strategyId === "jjzt-open-red"
      ? (openGainPct ?? todayPct ?? 0)
      : strategyId === "zt-strong-first-board"
        ? (todayPct ?? 10)
        : stratTel
          ? (stratTel.profitRatio ?? 0)
          : uptrend
            ? uptrend.totalPct
            : board === "jjzt"
              ? (openGainPct ?? todayPct ?? 0)
              : days === 0 && board === "lxsz"
                ? (todayPct ?? pctValue)
                : pctValue
  const heroText =
    strategyId === "jjzt-open-red"
      ? item["今开涨幅"] || item["今日涨跌幅"] || "--"
      : strategyId === "zt-strong-first-board"
        ? item["首次封板"]
          ? item["首次封板"].slice(0, 5)
          : "首板"
        : stratTel
          ? stratTel.profitRatio != null
            ? `${stratTel.profitRatio.toFixed(1)}%`
            : item["近5日涨幅"] || "--"
          : uptrend
            ? `${uptrend.totalPct > 0 ? "+" : ""}${uptrend.totalPct.toFixed(2)}%`
            : board === "jjzt"
              ? item["今开涨幅"] || item["今日涨跌幅"] || "--"
              : days === 0 && board === "lxsz"
                ? item["今日涨跌幅"] || item["连续涨跌幅"] || "--"
                : item["连续涨跌幅"] || "--"
  const hl = shouldHighlight(item, rule)
  const retail = getRetailIndex(item)
  const retailColor = retail === null ? "flat" : retail > 0 ? "up" : "down"
  const code = item["股票代码"]
  const showRecentTrail = Boolean(dailyPctDays || recentUptrend)
  const recentPcts = showRecentTrail ? getRecentDailyPcts(item) : []
  const trailTake = uptrend
    ? uptrend.days
    : dailyPctDays && dailyPctDays >= 1
      ? Math.min(recentPcts.length, dailyPctDays)
      : Math.min(recentPcts.length, 5)
  const recentTitle =
    showRecentTrail && recentPcts.length >= 2
      ? (() => {
          const slice = recentPcts.slice(recentPcts.length - Math.min(recentPcts.length, trailTake))
          return `近${slice.length}日逐日涨幅（旧→新）：${slice.map((v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`).join(" / ")}`
        })()
      : undefined

  return (
    <tr
      tabIndex={0}
      data-stock-code={code}
      className={`table-row-modern ${active ? "active" : ""}`}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onSelect(code)
        } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          onContextStock(item, rect.left + 24, rect.bottom)
        }
      }}
      onClick={(e) => {
        if (consumeLongPressClick(e) || hasActiveTextSelection()) return
        onSelect(code)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onContextStock(item, e.clientX, e.clientY)
      }}
    >
      <td>
        <div className="table-stock-cell">
          <div className="table-stock-name-row">
            {hl ? <span className="hl-dot" title="满足精选规则" /> : null}
            <span className="table-stock-name" title={item["股票简称"]}>{item["股票简称"]}</span>
          </div>
          <span className="table-stock-sub">
            <button
              type="button"
              className={`code-copy-inline${copied ? " copied" : ""}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onCopyCode(code)
              }}
              title="点击复制股票代码"
            >
              {copied ? "已复制" : code}
            </button>
            {stratEval && stratTel?.conc70 != null ? (
              <span className="table-trend-tag" title={`${stratEval.stageLabel} · ${stratEval.summaryBadge}`}>
                集中{stratTel.conc70.toFixed(1)}%
              </span>
            ) : uptrend ? (
              <span className="table-trend-tag" title={formatUptrendSummary(uptrend)}>
                {uptrend.days}日{uptrend.downDays > 0 ? `${uptrend.upDays}阳${uptrend.downDays}阴` : `${uptrend.upDays}连阳`}
              </span>
            ) : null}
          </span>
        </div>
      </td>
      <td className="num">
        {stratEval ? (
          <>
            <span className="tier-number-highlight">{stratEval.score}</span>
            <span className="unit-label">分</span>
          </>
        ) : board === "lxsz" && days === 0 ? (
          <span className="muted">平/跌</span>
        ) : (
          <>
            <span className="tier-number-highlight">{item["连涨天数"] || "--"}</span>
            <span className="unit-label">{board === "lxsz" ? "天" : "板"}</span>
          </>
        )}
      </td>
      <td
        className={`num col-hero ${pctClass(heroPct)}`}
        title={uptrend ? formatUptrendSummary(uptrend) : undefined}
      >
        {heroText}
      </td>
      <td className="num price-cell">{item["现价"] || "--"}</td>
      <td className={`num col-semi ${pctClass(todayPct ?? 0)}`} title={recentTitle}>
        {item["今日涨跌幅"] || "--"}
      </td>
      <td className={`num col-semi ${pctClass(bodyPct ?? 0)}`}>
        {item["实体涨幅"] || "--"}
      </td>
      <td className={`num font-mono ${retailColor}`}>
        {item["散户指数"] || "--"}
      </td>
      <td className="num font-mono muted">{item["今日换手率"] || "--"}</td>
      <td className="num font-mono muted">{formatVolumeRatio(item)}</td>
      <td>
        <span className="muted">{item["所属行业"] || "--"}</span>
      </td>
      <td className="col-action">
        <div className="row-actions">
          {onWatch ? <WatchStar watched={watched} item={item} onWatch={onWatch} /> : null}
          <button
            type="button"
            className="row-ai-btn"
            title="更多操作与 AI 复盘"
            aria-label={`更多操作 ${item["股票简称"]}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              onContextStock(item, rect.left, rect.bottom + 4)
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <circle cx="12" cy="12" r="1" />
              <circle cx="19" cy="12" r="1" />
              <circle cx="5" cy="12" r="1" />
            </svg>
          </button>
        </div>
      </td>
    </tr>
  )
})

const StockCard = memo(function StockCard({
  item,
  rule,
  active,
  copied,
  isMobile,
  onSelect,
  onContextStock,
  onCopyCode,
  consumeLongPressClick,
  board = "lxsz",
  dailyPctDays = null,
  recentUptrend = false,
  strategyId = null,
  strategyPullbackOnly = false,
  strategyIncludeAccel = false,
  watched = false,
  onWatch,
}: {
  item: StockRow
  rule: HighlightRule
  active: boolean
  copied: boolean
  isMobile: boolean
  onSelect: (code: string) => void
  onContextStock: (item: StockRow, x: number, y: number) => void
  onCopyCode: (code: string) => void
  consumeLongPressClick: (e: SyntheticEvent) => boolean
  board?: BoardKind
  dailyPctDays?: number | null
  recentUptrend?: boolean
  strategyId?: StrategyId | null
  strategyPullbackOnly?: boolean
  strategyIncludeAccel?: boolean
  watched?: boolean
  onWatch?: (item: StockRow) => void
}) {
  const days = Number(item["连涨天数"]) || 0
  const stratEval = strategyId
    ? evaluateStrategyRow(strategyId, item, {
        rule,
        uptrendWithPullback: strategyPullbackOnly,
        includeBreakoutAccel: strategyIncludeAccel,
      })
    : null
  const stratTel = strategyId ? getRowStrategyTelemetry(item) : null
  const uptrend = recentUptrend || strategyId === "recent-uptrend-pullback" ? getRecentUptrend(item) : null
  const pctValue = normalizeNumber(item["连续涨跌幅"])
  const todayPct = getTodayPct(item)
  const openGainPct = getOpenGainPct(item)
  const retail = getRetailIndex(item)
  const hl = shouldHighlight(item, rule)
  const retailTone = retail === null ? "" : retail > 0 ? "up" : "down"
  const code = item["股票代码"]
  const trailDays =
    strategyId === "steady-small-yang"
      ? 3
      : uptrend
        ? uptrend.days
        : dailyPctDays
  const recentPcts = trailDays && trailDays >= 1 ? getRecentDailyPcts(item) : []
  const matchedTrail =
    trailDays && trailDays >= 1 && recentPcts.length >= trailDays
      ? recentPcts.slice(recentPcts.length - Math.min(trailDays, 6))
      : []

  const heroValue =
    strategyId === "jjzt-open-red"
      ? item["今开涨幅"] || item["今日涨跌幅"] || "--"
      : strategyId === "zt-strong-first-board"
        ? `${item["连板天数"] || item["连涨天数"] || "1"}板`
        : strategyId === "recent-uptrend-pullback" && uptrend
          ? `${uptrend.totalPct > 0 ? "+" : ""}${uptrend.totalPct.toFixed(2)}%`
          : stratEval && stratTel
            ? stratTel.ret5 != null
              ? `${stratTel.ret5 > 0 ? "+" : ""}${stratTel.ret5.toFixed(2)}%`
              : item["连续涨跌幅"] || item["今日涨跌幅"] || "--"
            : uptrend
              ? `${uptrend.totalPct > 0 ? "+" : ""}${uptrend.totalPct.toFixed(2)}%`
              : board === "zt"
                ? `${item["连涨天数"] || "--"}板`
                : board === "jjzt"
                  ? item["今开涨幅"] || item["今日涨跌幅"] || "--"
                  : days === 0
                    ? item["今日涨跌幅"] || item["连续涨跌幅"] || "--"
                    : item["连续涨跌幅"] || "--"

  const heroClass =
    strategyId === "jjzt-open-red"
      ? pctClass(openGainPct ?? todayPct ?? 0)
      : strategyId === "zt-strong-first-board"
        ? "up"
        : strategyId === "recent-uptrend-pullback" && uptrend
          ? pctClass(uptrend.totalPct)
          : stratEval && stratTel
            ? pctClass(stratTel.ret5 ?? todayPct ?? pctValue)
            : uptrend
              ? pctClass(uptrend.totalPct)
              : board === "lxsz"
                ? pctClass(days === 0 ? (todayPct ?? pctValue) : pctValue)
                : board === "jjzt"
                  ? pctClass(openGainPct ?? todayPct ?? 0)
                  : "up"

  const heroLabel =
    strategyId === "jjzt-open-red"
      ? "今开"
      : strategyId === "zt-strong-first-board"
        ? "连板"
        : strategyId === "recent-uptrend-pullback" && uptrend
          ? `${uptrend.days}日`
          : stratEval && stratTel
            ? stratTel.ret5 != null
              ? "5日"
              : "累计"
            : uptrend
              ? `${uptrend.days}日`
              : board === "zt"
                ? "连板"
                : board === "jjzt"
                  ? "今开"
                  : days === 0
                    ? "今日"
                    : "累计"

  const isHeroToday = !strategyId && !uptrend && board === "lxsz" && days === 0
  const bodyPct = getBodyPct(item)
  const hasStrategyBlock = Boolean(stratEval && stratTel)

  return (
    <article
      tabIndex={0}
      data-stock-code={code}
      aria-label={`${item["股票简称"] || ""} ${code || ""}`}
      className={`stock-card-modern ${hl ? "highlight" : ""} ${active ? "active" : ""}${hasStrategyBlock ? " is-strategy-card" : ""}`}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onSelect(code)
        } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          onContextStock(item, rect.left + 24, rect.top + 24)
        }
      }}
      onClick={(e) => {
        if (consumeLongPressClick(e) || hasActiveTextSelection()) return
        onSelect(code)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextStock(item, e.clientX, e.clientY)
      }}
    >
      {/* Row 1: 简称 + 精选点 + 代码 + 快捷操作 */}
      <div className="card-row-top">
        <div className="card-ident">
          {hl ? <span className="hl-dot" title="满足精选规则" /> : null}
          <span className="card-stock-name">{item["股票简称"]}</span>
          <button
            type="button"
            className={`code-copy-inline${copied ? " copied" : ""}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onCopyCode(code)
            }}
            title="点击复制股票代码"
          >
            {copied ? "已复制" : code}
          </button>
        </div>

        <div className="card-actions-quick">
          {onWatch ? <WatchStar watched={watched} item={item} onWatch={onWatch} /> : null}
          {isMobile ? <TonghuashunButton code={code} name={item["股票简称"]} /> : null}
          <button
            type="button"
            className="card-more-btn"
            title="AI 复盘与更多操作"
            aria-label={`更多操作 ${item["股票简称"]}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              onContextStock(item, rect.left, rect.bottom + 4)
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <circle cx="12" cy="12" r="1" />
              <circle cx="19" cy="12" r="1" />
              <circle cx="5" cy="12" r="1" />
            </svg>
          </button>
        </div>
      </div>

      {/* Row 2: 核心涨幅/板数 + 现价 & 今日涨跌 */}
      <div className="card-row-mid">
        <div className="card-hero-wrap">
          <span className="card-hero-label">{heroLabel}</span>
          <span className={`card-hero-val ${heroClass}`}>{heroValue}</span>
        </div>
        <div className="card-mid-right">
          <span className="card-price-num">{item["现价"] || "--"}</span>
          {isHeroToday ? (
            item["实体涨幅"] ? (
              <span className={`card-today-num ${pctClass(bodyPct ?? 0)}`} title="今日实体涨幅">
                实 {item["实体涨幅"]}
              </span>
            ) : null
          ) : (
            <span className={`card-today-num ${pctClass(todayPct ?? 0)}`}>
              {item["今日涨跌幅"] || "--"}
            </span>
          )}
        </div>
      </div>

      {/* 涨停专属封板信息行（有数据时显示） */}
      {board === "zt" && (item["首次封板"] || (item["炸板次数"] && item["炸板次数"] !== "0")) ? (
        <div className="card-seal-strip">
          {item["首次封板"] ? (
            <span className="card-seal-tag">
              首封 {item["首次封板"].length > 5 ? item["首次封板"].slice(0, 5) : item["首次封板"]}
            </span>
          ) : null}
          {item["炸板次数"] && item["炸板次数"] !== "0" ? (
            <span className="card-seal-tag is-warn">炸 {item["炸板次数"]}</span>
          ) : null}
        </div>
      ) : null}

      {/* 策略板块专属：阶段标签 + 契合评分 + 适配数据源的遥测微指标 */}
      {stratEval && stratTel ? (
        <div className="card-strategy-block">
          <div className="card-trend-strip">
            <span className={`card-strat-badge tone-${stratEval.stageTone}`}>
              {stratEval.stageLabel}
            </span>
            <span className="card-strat-score font-mono">契合 {stratEval.score}分</span>
          </div>
          {strategyId === "jjzt-open-red" ? (
            <div className="card-chip-telemetry font-mono">
              {item["昨日封板"] ? <span>昨封 {item["昨日封板"].slice(0, 5)}</span> : null}
              {item["实体涨幅"] ? <span>实体 {item["实体涨幅"]}</span> : null}
              {item["连涨天数"] ? <span>昨{item["连涨天数"]}板</span> : null}
            </div>
          ) : strategyId === "zt-strong-first-board" ? (
            <div className="card-chip-telemetry font-mono">
              {item["首次封板"] ? <span>首封 {item["首次封板"].slice(0, 5)}</span> : null}
              {item["封板资金"] ? <span>封单 {item["封板资金"]}</span> : null}
              <span>炸 {item["炸板次数"] || "0"}次</span>
            </div>
          ) : stratTel.profitRatio != null ? (
            <div className="card-chip-telemetry font-mono">
              <span className="up">获利 {stratTel.profitRatio.toFixed(0)}%</span>
              {stratTel.conc70 != null ? <span>集中 {stratTel.conc70.toFixed(1)}%</span> : null}
              {stratTel.biasMa5 != null ? (
                <span>M5乖 {stratTel.biasMa5 >= 0 ? "+" : ""}{stratTel.biasMa5.toFixed(1)}%</span>
              ) : null}
              {stratTel.fromHighPct != null ? (
                <span>距高 {stratTel.fromHighPct.toFixed(1)}%</span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : uptrend ? (
        <div className="card-trend-strip" title={formatUptrendSummary(uptrend)}>
          <span className={`card-trend-badge${uptrend.hasPullback ? " is-pullback" : ""}`}>
            {uptrend.days}日 {uptrend.downDays > 0 ? `${uptrend.upDays}阳${uptrend.downDays}阴` : `${uptrend.upDays}连阳`}
          </span>
          <span className={`card-trend-state${days === 0 ? " is-dip" : ""}`}>
            {days > 0 ? `连涨${days}天` : "今日回调"}
          </span>
        </div>
      ) : null}

      {/* 启用连续每日涨幅或近期趋势筛选时展示近 N 日逐日涨幅轨迹 */}
      {matchedTrail.length > 0 ? (
        <div
          className="card-daily-trail"
          title={`近${trailDays}日逐日涨幅（旧→新）`}
        >
          <span className="card-daily-label">近{trailDays}日</span>
          {trailDays && trailDays > matchedTrail.length ? <span className="card-daily-ellipsis">…</span> : null}
          {matchedTrail.map((pct, idx) => (
            <span key={idx} className={`card-daily-pill ${pctClass(pct)}`}>
              {pct > 0 ? "+" : ""}
              {pct.toFixed(1)}%
            </span>
          ))}
        </div>
      ) : null}

      {/* Row 3: 极细分割线下方遥测微指标 + 行业 */}
      <div className="card-row-foot">
        <div className="card-foot-metrics">
          <span>换 {item["今日换手率"] || "--"}</span>
          <span>量 {formatVolumeRatio(item).replace(/\s*倍$/, "")}</span>
          <span className={retailTone}>散 {item["散户指数"] || "--"}</span>
        </div>
        <span className="card-foot-ind" title={item["所属行业"] || ""}>
          {item["所属行业"] || "--"}
        </span>
      </div>
    </article>
  )
})

const WatchStar = memo(function WatchStar({
  watched,
  item,
  onWatch,
}: {
  watched: boolean
  item: StockRow
  onWatch: (item: StockRow) => void
}) {
  return (
    <button
      type="button"
      className={`watch-star${watched ? " is-on" : ""}`}
      aria-pressed={watched}
      aria-label={watched ? "编辑自选" : "加入自选"}
      title={watched ? "已在自选池，点击编辑" : "加入自选池"}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        onWatch(item)
      }}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill={watched ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    </button>
  )
})
