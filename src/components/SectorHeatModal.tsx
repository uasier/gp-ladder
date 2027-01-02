import { useMemo, useRef, useState } from "react"
import "./SectorHeatModal.css"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { computeSectorHeat, type SectorSortKey } from "../sectorHeat"
import { pctClass } from "../stock"
import type { BoardKind, HighlightRule, StockRow } from "../types"

type Props = {
  open: boolean
  rows: StockRow[]
  rule: HighlightRule
  board: BoardKind
  activeIndustry: string
  onSelectIndustry: (industry: string) => void
  onSelectStock?: (code: string) => void
  onClose: () => void
}

const SORT_TABS: Array<{ key: SectorSortKey; label: string }> = [
  { key: "heat", label: "综合热度" },
  { key: "count", label: "标的数量" },
  { key: "maxDays", label: "最高梯队" },
  { key: "avgTodayPct", label: "今日均涨" },
  { key: "highlightCount", label: "精选数" },
  { key: "retailOutRatio", label: "散户净流出" },
]

export function SectorHeatModal({
  open,
  rows,
  rule,
  board,
  activeIndustry,
  onSelectIndustry,
  onSelectStock,
  onClose,
}: Props) {
  const [sortBy, setSortBy] = useState<SectorSortKey>("heat")
  const [search, setSearch] = useState("")
  const panelRef = useRef<HTMLDivElement>(null)
  const backdropDownRef = useRef(false)
  const unit = board === "lxsz" ? "天" : "板"

  useDialogFocus(open, panelRef)

  const sectors = useMemo(() => computeSectorHeat(rows, rule, sortBy), [rows, rule, sortBy])
  const aggregatedCount = useMemo(
    () => sectors.reduce((sum, row) => sum + row.count, 0),
    [sectors],
  )
  const maxHeat = useMemo(
    () => sectors.reduce((best, row) => Math.max(best, row.heatScore), 1),
    [sectors],
  )
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return sectors
    return sectors.filter(
      (row) =>
        row.name.toLowerCase().includes(q) ||
        row.leaderName.toLowerCase().includes(q) ||
        row.leaderCode.includes(q),
    )
  }, [sectors, search])

  if (!open) return null

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) onClose()
        backdropDownRef.current = false
      }}
      role="presentation"
    >
      <div
        ref={panelRef}
        className="modal sector-heat-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sector-heat-title"
        tabIndex={-1}
      >
        <header>
          <div>
            <h2 id="sector-heat-title">板块热度与梯队透视</h2>
            <p className="sector-heat-sub">
              {aggregatedCount > 0 && aggregatedCount < rows.length
                ? `基于全市场 ${rows.length} 只中的 ${aggregatedCount} 只连涨标的聚合 ${sectors.length} 个行业板块 · 点击行业一键联动筛选`
                : `基于当前榜单 ${rows.length} 只标的聚合 ${sectors.length} 个行业板块 · 点击行业一键联动筛选`}
            </p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        <div className="sector-heat-controls">
          <input
            type="search"
            className="sector-heat-search"
            placeholder="搜索板块或领涨龙头…"
            aria-label="搜索板块或领涨龙头"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="sector-heat-sorts" role="group" aria-label="板块排序方式">
            {SORT_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={sortBy === tab.key ? "on" : ""}
                onClick={() => setSortBy(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sector-heat-body">
          {filtered.length === 0 ? (
            <div className="empty-inline sector-heat-empty">
              <span>暂无匹配的行业板块数据</span>
              {search.trim() ? (
                <button type="button" className="btn" onClick={() => setSearch("")}>
                  清空搜索
                </button>
              ) : null}
            </div>
          ) : (
            <table className="sector-heat-table">
              <thead>
                <tr>
                  <th>行业板块</th>
                  <th className="num">标的数</th>
                  <th className="num">最高梯队</th>
                  <th className="num">今日均涨</th>
                  <th className="num sector-hide-sm">精选</th>
                  <th className="num sector-hide-sm">散户净流出</th>
                  <th>领涨龙头</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row, idx) => {
                  const pctWidth = Math.max(6, Math.round((row.heatScore / maxHeat) * 100))
                  const isActive = activeIndustry === row.name
                  return (
                    <tr
                      key={row.name}
                      tabIndex={0}
                      className={`sector-heat-row${isActive ? " active" : ""}`}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          onSelectIndustry(isActive ? "all" : row.name)
                          onClose()
                        }
                      }}
                      onClick={() => {
                        onSelectIndustry(isActive ? "all" : row.name)
                        onClose()
                      }}
                    >
                      <td>
                        <div className="sector-name-cell">
                          <div className="sector-name-row">
                            <span className={`sector-rank${idx < 3 ? " top" : ""}`}>
                              {String(idx + 1).padStart(2, "0")}
                            </span>
                            <strong>{row.name}</strong>
                            {isActive ? <span className="badge">已筛选</span> : null}
                          </div>
                          <div className="sector-heat-bar-track" aria-hidden="true">
                            <div className="sector-heat-bar-fill" style={{ width: `${pctWidth}%` }} />
                          </div>
                        </div>
                      </td>
                      <td className="num font-mono">
                        <strong>{row.count}</strong>
                      </td>
                      <td className="num font-mono">
                        <span className="tier-number-highlight">{row.maxDays}</span>
                        <span className="muted"> {unit}</span>
                      </td>
                      <td className={`num font-mono ${pctClass(row.avgTodayPct)}`}>
                        {row.avgTodayPct == null
                          ? "--"
                          : `${row.avgTodayPct > 0 ? "+" : ""}${row.avgTodayPct.toFixed(2)}%`}
                      </td>
                      <td className="num font-mono sector-hide-sm">
                        {row.highlightCount}
                        <span className="muted"> ({Math.round(row.highlightRatio * 100)}%)</span>
                      </td>
                      <td className="num font-mono sector-hide-sm">
                        {row.retailValidCount > 0 ? `${Math.round(row.retailOutRatio * 100)}%` : "--"}
                      </td>
                      <td>
                        {row.leaderName ? (
                          <button
                            type="button"
                            className="sector-leader-btn"
                            title={`查看龙头 ${row.leaderName} ${row.leaderCode} 详情`}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") e.stopPropagation()
                            }}
                            onClick={(e) => {
                              e.stopPropagation()
                              if (onSelectStock && row.leaderCode) {
                                onSelectStock(row.leaderCode)
                                onClose()
                              }
                            }}
                          >
                            <span>{row.leaderName}</span>
                            <span className="sector-leader-tier">
                              {row.leaderDays}
                              {unit}
                            </span>
                          </button>
                        ) : (
                          "--"
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        <footer>
          <span className="muted" style={{ fontSize: 12 }}>
            热度综合标的数量、最高连涨/连板、精选占比、今日均涨与散户净流出比例
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            {activeIndustry !== "all" ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onSelectIndustry("all")
                  onClose()
                }}
              >
                清除行业筛选
              </button>
            ) : null}
            <button type="button" className="btn primary" onClick={onClose}>
              完成
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
