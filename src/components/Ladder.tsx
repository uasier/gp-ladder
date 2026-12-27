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
  formatVolumeRatio,
  getBodyPct,
  getOpenGainPct,
  getRetailIndex,
  getTodayPct,
  groupByDays,
  normalizeNumber,
  normalizeStockCode,
  pctClass,
  shouldHighlight,
} from "../stock"
import type { BoardKind, HighlightRule, StockRow, ViewMode } from "../types"
import { TonghuashunButton } from "./TonghuashunButton"

const CARD_BATCH = 96
const LIST_BATCH = 120

type Props = {
  rows: StockRow[]
  filtered: StockRow[]
  viewMode: ViewMode
  rule: HighlightRule
  selectedCode: string | null
  refreshing: boolean
  onRefresh: () => void
  onReset: () => void
  onSelect: (code: string) => void
  onContextStock: (item: StockRow, x: number, y: number) => void
  board?: BoardKind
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
  refreshing,
  onRefresh,
  onReset,
  onSelect,
  onContextStock,
  board = "lxsz",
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
  useEffect(() => {
    if (!hasMore || typeof IntersectionObserver === "undefined") return
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadMore()
        }
      },
      { rootMargin: "600px 0px" },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, loadMore, visibleLimit])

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
    if (!ok || seq !== copySeqRef.current) return
    setCopiedCode(code)
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      if (seq === copySeqRef.current) {
        setCopiedCode((cur) => (cur === code ? null : cur))
      }
    }, 1400)
  }, [])

  const groups = useMemo(
    () => (viewMode === "cards" ? groupByDays(filtered) : []),
    [filtered, viewMode],
  )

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
    return row ? Number(row["连涨天数"]) || 0 : null
  }, [selectedCode, rowByCode])

  const copiedDay = useMemo(() => {
    if (!copiedCode) return null
    const row = rowByCode.get(copiedCode)
    return row ? Number(row["连涨天数"]) || 0 : null
  }, [copiedCode, rowByCode])

  const checkWatched = useCallback(
    (code: string) => {
      if (watchedCodes) return watchedCodes.has(normalizeStockCode(code))
      return Boolean(isWatched?.(code))
    },
    [watchedCodes, isWatched],
  )

  if (!rows.length) {
    return (
      <div className="empty-state-modern">
        <div className="empty-glow-orb" />
        <div className="empty-icon-wrap">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
          </svg>
        </div>
        <h3>暂无行情数据</h3>
        <p>系统尚未抓取到最新交易日天梯数据，点击下方一键开始同步</p>
        <button type="button" className="btn primary pulse-btn" onClick={onRefresh} disabled={refreshing}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
            <path d="M16 16h5v5" />
          </svg>
          {refreshing ? "正在极速抓取…" : "立即抓取行情"}
        </button>
      </div>
    )
  }

  if (!filtered.length) {
    return (
      <div className="empty-state-modern">
        <div className="empty-icon-wrap subtle">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </div>
        <h3>未找到符合条件的标的</h3>
        <p>当前高级筛选或搜索关键词过滤了所有股票，您可以一键重置筛选条件</p>
        <button type="button" className="btn" onClick={onReset}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
          重置筛选条件
        </button>
      </div>
    )
  }

  if (viewMode === "list") {
    return (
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
              <th>股票标的</th>
              <th className="num">{board === "lxsz" ? "连涨天数" : "连板身位"}</th>
              <th className="num">{board === "jjzt" ? "今开涨幅" : board === "zt" ? "连板累计" : "连涨累计"}</th>
              <th className="num">现价</th>
              <th className="num">今日涨跌</th>
              <th className="num">实体涨幅</th>
              <th className="num">散户指数</th>
              <th className="num">换手率</th>
              <th className="num">量比</th>
              <th>所属板块</th>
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
                  board={board}
                  isMobile={isMobile}
                  onSelect={onSelect}
                  onContextStock={onContextStock}
                  consumeLongPressClick={press.consumeClick}
                  watched={checkWatched(code)}
                  onWatch={onWatch}
                />
              )
            })}
          </tbody>
        </table>
        {hasMore ? (
          <div ref={sentinelRef} className="ladder-load-more">
            <button type="button" className="btn" onClick={loadMore}>
              继续加载（还有 {remainingCount} 只标的）
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      className="ladder-list"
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
          isMobile={isMobile}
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
            继续加载（还有 {remainingCount} 只标的）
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
  isMobile,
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
  isMobile: boolean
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
  const isTopTier = day >= 4
  return (
    <section className={`group ${isTopTier ? "top-stage" : ""}`}>
      <div className="group-h modern-stage-header">
        <div className="stage-left">
          <span className={`stage-badge ${isTopTier ? "top-badge" : ""}`}>
            {isTopTier ? <span className="stage-fire" aria-hidden="true">🔥</span> : null}
            {day}
          </span>
          <div className="stage-info">
            <span className="stage-title">
              {board === "lxsz"
                ? `${day} 天连续上涨`
                : board === "jjzt"
                  ? `昨日 ${day} 连板梯队`
                  : `${day} 连板空间板`}
            </span>
            <span className="stage-count">
              共 <b>{totalCount}</b> 只标的
            </span>
          </div>
        </div>
      </div>

      <div className="cards modern-cards-grid">
        {items.map((item) => {
          const code = item["股票代码"]
          const watched = watchedCodes
            ? watchedCodes.has(normalizeStockCode(code))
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
              watched={watched}
              onWatch={onWatch}
            />
          )
        })}
      </div>
    </section>
  )
})

const StockTableRow = memo(function StockTableRow({
  item,
  rule,
  active,
  board,
  isMobile,
  onSelect,
  onContextStock,
  consumeLongPressClick,
  watched = false,
  onWatch,
}: {
  item: StockRow
  rule: HighlightRule
  active: boolean
  board: BoardKind
  isMobile: boolean
  onSelect: (code: string) => void
  onContextStock: (item: StockRow, x: number, y: number) => void
  consumeLongPressClick: (e: SyntheticEvent) => boolean
  watched?: boolean
  onWatch?: (item: StockRow) => void
}) {
  const todayPct = getTodayPct(item)
  const openGainPct = getOpenGainPct(item)
  const bodyPct = getBodyPct(item)
  const pctValue = normalizeNumber(item["连续涨跌幅"])
  const heroPct = board === "jjzt" ? (openGainPct ?? todayPct ?? 0) : pctValue
  const hl = shouldHighlight(item, rule)
  const retail = getRetailIndex(item)
  const retailColor = retail === null ? "flat" : retail > 0 ? "up" : "down"
  const code = item["股票代码"]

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
        if (consumeLongPressClick(e)) return
        onSelect(code)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onContextStock(item, e.clientX, e.clientY)
      }}
    >
      <td>
        <div className="table-stock-name">
          <span className="name-text">{item["股票简称"]}</span>
          {hl ? <span className="highlight-star" title="满足精选规则">⭐️</span> : null}
          {isMobile ? <TonghuashunButton code={code} name={item["股票简称"]} /> : null}
        </div>
        <span className="table-stock-code">{code}</span>
      </td>
      <td className="num">
        <span className="tier-number-highlight">{item["连涨天数"] || "--"}</span>
        <span className="unit-label">{board === "lxsz" ? "天" : "板"}</span>
      </td>
      <td className={`num col-hero ${pctClass(heroPct)}`}>
        {board === "jjzt"
          ? item["今开涨幅"] || item["今日涨跌幅"] || "--"
          : item["连续涨跌幅"] || "--"}
      </td>
      <td className="num price-cell">{item["现价"] || "--"}</td>
      <td className={`num col-semi ${pctClass(todayPct ?? 0)}`}>
        {item["今日涨跌幅"] || "--"}
      </td>
      <td className={`num col-semi ${pctClass(bodyPct ?? 0)}`}>
        {item["实体涨幅"] || "--"}
      </td>
      <td className={`num ${retailColor}`}>
        {item["散户指数"] ? `${item["散户指数"]}` : "--"}
      </td>
      <td className="num">{item["今日换手率"] || "--"}</td>
      <td className="num font-mono">{formatVolumeRatio(item)}</td>
      <td>
        <span className="modern-tag industry">
          {item["所属行业"] || "其他"}
        </span>
      </td>
      <td className="col-action">
        <div className="row-actions">
          {onWatch ? <WatchStar watched={watched} item={item} onWatch={onWatch} /> : null}
          <button
            type="button"
            className="row-ai-btn"
            title="更多操作与 AI 分析"
            aria-label={`更多操作 ${item["股票简称"]}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              onContextStock(item, rect.left, rect.bottom + 4)
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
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
  watched?: boolean
  onWatch?: (item: StockRow) => void
}) {
  const pctValue = normalizeNumber(item["连续涨跌幅"])
  const todayPct = getTodayPct(item)
  const openGainPct = getOpenGainPct(item)
  const bodyPct = getBodyPct(item)
  const retail = getRetailIndex(item)
  const hl = shouldHighlight(item, rule)
  const retailClass = retail === null ? "flat" : retail > 0 ? "in" : "out"
  const retailIcon = retail === null ? "" : retail > 0 ? "▲" : "▼"
  const code = item["股票代码"]

  return (
    <article
      tabIndex={0}
      data-stock-code={code}
      aria-label={`${item["股票简称"] || ""} ${code || ""}`}
      className={`stock-card-modern ${hl ? "highlight" : ""} ${active ? "active" : ""}`}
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
        if (consumeLongPressClick(e)) return
        onSelect(code)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextStock(item, e.clientX, e.clientY)
      }}
    >
      <div className="card-header-modern">
        <div className="card-brand">
          <div className="card-name-row">
            <span className="card-stock-name">{item["股票简称"]}</span>
            {hl ? <span className="gold-pill-star" title="满足精选规则">⭐️ 精选</span> : null}
          </div>
          <button
            type="button"
            className="code-capsule-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onCopyCode(code)
            }}
            title="点击复制股票代码"
          >
            <span>{code}</span>
            {copied ? (
              <span className="copied-text">已复制</span>
            ) : (
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
        </div>

        <div className="card-actions-quick">
          {onWatch ? <WatchStar watched={watched} item={item} onWatch={onWatch} /> : null}
          {isMobile ? <TonghuashunButton code={code} name={item["股票简称"]} /> : null}
          <button
            type="button"
            className="card-quick-ai-btn"
            title="更多操作与 AI 分析"
            aria-label={`更多操作 ${item["股票简称"]}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              onContextStock(item, rect.left, rect.bottom + 4)
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
            <span>AI</span>
          </button>
        </div>
      </div>

      <div className="card-hero-metric">
        <div className="hero-metric-content">
          <span className="hero-metric-label">
            {board === "jjzt" ? "今开涨幅" : board === "zt" ? "连板高度" : "连涨累计"}
          </span>
          <span
            className={`hero-metric-val ${
              board === "lxsz"
                ? pctClass(pctValue)
                : board === "jjzt"
                  ? pctClass(openGainPct ?? todayPct ?? 0)
                  : "up"
            }`}
          >
            {board === "zt"
              ? `${item["连涨天数"] || "--"} 板`
              : board === "jjzt"
                ? item["今开涨幅"] || item["今日涨跌幅"] || "--"
                : item["连续涨跌幅"] || "--"}
          </span>
        </div>

        <div className="hero-sub-stats">
          <div className={`sub-stat-pill ${pctClass(todayPct ?? 0)}`}>
            <span className="sub-stat-tag">今日</span>
            <span>{item["今日涨跌幅"] || "--"}</span>
          </div>
          <div className={`sub-stat-pill ${pctClass(bodyPct ?? 0)}`}>
            <span className="sub-stat-tag">实体</span>
            <span>{item["实体涨幅"] || "--"}</span>
          </div>
        </div>
      </div>

      <div className="card-metrics-grid">
        <div className="metric-cell">
          <span className="m-label">现价</span>
          <span className="m-val price font-mono">{item["现价"] || "--"}</span>
        </div>
        <div className="metric-cell">
          <span className="m-label">换手</span>
          <span className="m-val font-mono">{item["今日换手率"] || "--"}</span>
        </div>
        <div className="metric-cell">
          <span className="m-label">量比</span>
          <span className="m-val font-mono highlight-vol">{formatVolumeRatio(item)}</span>
        </div>
      </div>

      <div className="card-tags-cloud">
        <span className="modern-tag industry">{item["所属行业"] || "板块未知"}</span>

        <span className={`modern-tag retail ${retailClass}`}>
          散户 {retailIcon} {item["散户指数"] || "--"}
        </span>

        {board === "zt" && item["首次封板"] ? (
          <span className="modern-tag seal-time" title={`首次封板时刻: ${item["首次封板"]}`}>
            首封 {item["首次封板"].length > 5 ? item["首次封板"].slice(0, 5) : item["首次封板"]}
          </span>
        ) : null}

        {board === "zt" && item["炸板次数"] && item["炸板次数"] !== "0" ? (
          <span className="modern-tag broken-times" title={`盘中炸板 ${item["炸板次数"]} 次`}>
            炸 {item["炸板次数"]} 次
          </span>
        ) : null}

        {board === "jjzt" && item["今开涨幅"] ? (
          <span className="modern-tag open-gain">
            开盘 {item["今开涨幅"]}
          </span>
        ) : null}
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
      <svg width="14" height="14" viewBox="0 0 24 24" fill={watched ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    </button>
  )
})
