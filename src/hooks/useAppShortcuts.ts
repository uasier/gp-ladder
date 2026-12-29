import { useEffect, useRef } from "react"
import { groupByDays } from "../stock"
import type { AppPage, FilterState, StockRow, ViewMode } from "../types"

export type ShortcutState = {
  page: AppPage
  viewMode?: ViewMode
  menuOpen: boolean
  watchEditorOpen: boolean
  watchSaving: boolean
  moreFiltersOpen: boolean
  sectorHeatOpen: boolean
  aiHistoryOpen: boolean
  settingsOpen: boolean
  settingsSaving: boolean
  pickOpen: boolean
  analyzeOpen: boolean
  sidebarOpen: boolean
  selectedCode: string | null
  watchSelectedCode: string | null
  filtered: StockRow[]
  keywordRef: React.RefObject<HTMLInputElement | null>
  onCloseMenu: () => void
  onCloseWatchEditor: () => void
  onCloseSectorHeat: () => void
  onCloseAiHistory: () => void
  onCloseMoreFilters: () => void
  onCloseSettings: () => void
  onClosePick: () => void
  onCloseAnalyze: () => void
  onClearSelection: () => void
  onCloseSidebar: () => void
  onToggleSidebar: () => void
  onSelectCode: (code: string) => void
  onChangeViewMode: (mode: FilterState["viewMode"]) => void
  onRefresh: () => void
  onToggleTheme: () => void
  onOpenSettings: () => void
}

export function useAppShortcuts(state: ShortcutState) {
  const ref = useRef(state)
  ref.current = state

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = ref.current
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const typing =
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        Boolean(target?.isContentEditable)
      if (e.key === "Escape") {
        // 按栈顶优先级逐层关闭，避免误关底层抽屉/浮窗
        if (s.menuOpen) {
          s.onCloseMenu()
        } else if (s.watchEditorOpen) {
          if (!s.watchSaving) s.onCloseWatchEditor()
        } else if (s.sectorHeatOpen) {
          s.onCloseSectorHeat()
        } else if (s.aiHistoryOpen) {
          s.onCloseAiHistory()
        } else if (s.moreFiltersOpen) {
          s.onCloseMoreFilters()
        } else if (s.settingsOpen) {
          if (!s.settingsSaving) s.onCloseSettings()
        } else if (s.pickOpen) {
          s.onClosePick()
        } else if (s.analyzeOpen) {
          s.onCloseAnalyze()
        } else if (s.selectedCode || s.watchSelectedCode) {
          s.onClearSelection()
        } else if (s.sidebarOpen && typeof window !== "undefined" && window.innerWidth <= 960) {
          s.onCloseSidebar()
        }
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return
      const hasDomModal =
        typeof document !== "undefined" && Boolean(document.querySelector('[aria-modal="true"]'))
      const hasModal =
        s.menuOpen ||
        s.analyzeOpen ||
        s.settingsOpen ||
        s.moreFiltersOpen ||
        s.sectorHeatOpen ||
        s.aiHistoryOpen ||
        s.pickOpen ||
        s.watchEditorOpen ||
        hasDomModal
      if (hasModal) return
      if (e.key === "/") {
        e.preventDefault()
        s.keywordRef.current?.focus()
        s.keywordRef.current?.select()
      } else if (s.page !== "watch" && e.key === "[") {
        e.preventDefault()
        s.onToggleSidebar()
      } else if (
        s.page !== "watch" &&
        (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k") &&
        s.filtered.length > 0
      ) {
        e.preventDefault()
        const ordered =
          s.viewMode === "cards"
            ? groupByDays(s.filtered).flatMap((g) => g.items)
            : s.filtered
        if (ordered.length === 0) return
        const step = e.key === "ArrowDown" || e.key === "j" ? 1 : -1
        const idx = s.selectedCode
          ? ordered.findIndex((row) => row["股票代码"] === s.selectedCode)
          : -1
        const nextIdx =
          idx < 0
            ? step > 0
              ? 0
              : ordered.length - 1
            : Math.max(0, Math.min(ordered.length - 1, idx + step))
        const nextCode = ordered[nextIdx]?.["股票代码"]
        if (nextCode) {
          s.onSelectCode(nextCode)
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              document
                .querySelector<HTMLElement>(`[data-stock-code="${nextCode}"]`)
                ?.scrollIntoView({ block: "nearest" })
            })
          })
        }
      } else if (s.page !== "watch" && e.key === "1") {
        s.onChangeViewMode("cards")
      } else if (s.page !== "watch" && e.key === "2") {
        s.onChangeViewMode("list")
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault()
        s.onRefresh()
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault()
        s.onToggleTheme()
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault()
        s.onOpenSettings()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}
