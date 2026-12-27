import { Suspense, lazy, memo, useCallback, useEffect, useState, type RefObject } from "react"
import type { AutoRefreshInterval } from "../tradingClock"
import type { AppPage, FilterState, SettingsView, UpdateCheck } from "../types"

const FloatingToolboxPanel = lazy(() =>
  import("./FloatingToolboxPanel").then((m) => ({ default: m.FloatingToolboxPanel })),
)

type Props = {
  page: AppPage
  showAllFilters: boolean
  onToggleAllFilters: () => void
  showKpi: boolean
  onToggleKpi: () => void
  showLogBar: boolean
  onToggleLogBar: () => void
  filters: FilterState
  onChangeFilters: (patch: Partial<FilterState>) => void
  industries: string[]
  onResetFilters: () => void
  hasActiveFilters: boolean
  onOpenMoreFilters: () => void
  activeMoreCount: number
  onOpenSectorHeat: () => void
  canHistory: boolean
  historyDate: string | null
  onToggleHistory: () => void
  aiHistoryCount: number
  onOpenAiHistory: () => void
  autoRefreshSec: AutoRefreshInterval
  autoRefreshAnytime: boolean
  autoRefreshStatus: string
  onChangeAutoRefreshSec: (sec: AutoRefreshInterval) => void
  onToggleAutoRefreshAnytime: () => void
  pickCandidateCount: number
  pickLoading: boolean
  onPickStocks: () => void
  hasPickHistory: boolean
  onViewPick: () => void
  onExport: (format: "html" | "csv" | "json") => void
  onOpenSettings: () => void
  update: UpdateCheck | null
  onOpenAbout: () => void
  settings: SettingsView | null
  theme: "dark" | "light"
  onToggleTheme: () => void
  scrollContainerRef: RefObject<HTMLDivElement | null>
}

export const FloatingToolbox = memo(function FloatingToolbox({
  page,
  showAllFilters,
  onToggleAllFilters,
  showKpi,
  onToggleKpi,
  showLogBar,
  onToggleLogBar,
  filters,
  onChangeFilters,
  industries,
  onResetFilters,
  hasActiveFilters,
  onOpenMoreFilters,
  activeMoreCount,
  onOpenSectorHeat,
  canHistory,
  historyDate,
  onToggleHistory,
  aiHistoryCount,
  onOpenAiHistory,
  autoRefreshSec,
  autoRefreshAnytime,
  autoRefreshStatus,
  onChangeAutoRefreshSec,
  onToggleAutoRefreshAnytime,
  pickCandidateCount,
  pickLoading,
  onPickStocks,
  hasPickHistory,
  onViewPick,
  onExport,
  onOpenSettings,
  update,
  onOpenAbout,
  settings,
  theme,
  onToggleTheme,
  scrollContainerRef,
}: Props) {
  const [open, setOpen] = useState(false)
  const [showBackTop, setShowBackTop] = useState(false)
  const isWatch = page === "watch"
  const close = useCallback(() => setOpen(false), [])

  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const sync = () => {
      const next = el.scrollTop > 280
      setShowBackTop((prev) => (prev === next ? prev : next))
    }
    sync()
    el.addEventListener("scroll", sync, { passive: true })
    return () => el.removeEventListener("scroll", sync)
  }, [scrollContainerRef])

  const totalBadges =
    (update?.available ? 1 : 0) +
    (!isWatch && activeMoreCount > 0 ? 1 : 0) +
    (!isWatch && hasActiveFilters ? 1 : 0) +
    (autoRefreshSec > 0 ? 1 : 0)

  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation()
        setOpen(false)
      }
    }
    window.addEventListener("keydown", handleKey, true)
    return () => window.removeEventListener("keydown", handleKey, true)
  }, [open])

  return (
    <>
      {open ? <div className="toolbox-mask" onClick={close} /> : null}
      <aside className="floating-toolbox-anchor" aria-label="悬浮辅助工具箱">
        {showBackTop ? (
          <button
            type="button"
            className="toolbox-back-top"
            onClick={() => scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
            title="回到顶部"
            aria-label="回到顶部"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="18 15 12 9 6 15" />
            </svg>
          </button>
        ) : null}

        {open ? (
          <Suspense fallback={null}>
            <FloatingToolboxPanel
              isWatch={isWatch}
              showAllFilters={showAllFilters}
              onToggleAllFilters={onToggleAllFilters}
              showKpi={showKpi}
              onToggleKpi={onToggleKpi}
              showLogBar={showLogBar}
              onToggleLogBar={onToggleLogBar}
              filters={filters}
              onChangeFilters={onChangeFilters}
              industries={industries}
              onResetFilters={onResetFilters}
              hasActiveFilters={hasActiveFilters}
              onOpenMoreFilters={onOpenMoreFilters}
              activeMoreCount={activeMoreCount}
              onOpenSectorHeat={onOpenSectorHeat}
              canHistory={canHistory}
              historyDate={historyDate}
              onToggleHistory={onToggleHistory}
              aiHistoryCount={aiHistoryCount}
              onOpenAiHistory={onOpenAiHistory}
              autoRefreshSec={autoRefreshSec}
              autoRefreshAnytime={autoRefreshAnytime}
              autoRefreshStatus={autoRefreshStatus}
              onChangeAutoRefreshSec={onChangeAutoRefreshSec}
              onToggleAutoRefreshAnytime={onToggleAutoRefreshAnytime}
              pickCandidateCount={pickCandidateCount}
              pickLoading={pickLoading}
              onPickStocks={onPickStocks}
              hasPickHistory={hasPickHistory}
              onViewPick={onViewPick}
              onExport={onExport}
              onOpenSettings={onOpenSettings}
              update={update}
              onOpenAbout={onOpenAbout}
              settings={settings}
              theme={theme}
              onToggleTheme={onToggleTheme}
              onClose={close}
            />
          </Suspense>
        ) : null}

        <button
          type="button"
          className={`toolbox-fab ${open ? "is-active" : ""}`}
          onClick={() => setOpen((v) => !v)}
          title="打开短线工具箱"
          aria-label="打开短线工具箱"
          aria-expanded={open}
        >
          <span className="toolbox-fab-icon-wrap">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
              <rect x="2" y="7" width="20" height="14" rx="2" ry="2" />
              <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
              <line x1="12" y1="12" x2="12.01" y2="12" />
            </svg>
          </span>
          <span className="toolbox-fab-text">工具箱</span>
          {totalBadges > 0 ? <span className="toolbox-badge-dot" /> : null}
        </button>
      </aside>
    </>
  )
})
