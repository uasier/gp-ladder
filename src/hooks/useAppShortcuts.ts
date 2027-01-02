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
  /** 与当前视图实际渲染顺序一致的股票代码列表（支持连涨/策略/近期趋势/表格/自选池）。 */
  orderedCodes?: string[]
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
  onSelectWatchCode?: (code: string) => void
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
      // 中文输入法选词/取消组词期间绝不拦截 Escape 或字母快捷键
      if (e.isComposing || e.keyCode === 229) return
      const s = ref.current
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const typing =
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        Boolean(target?.isContentEditable)
      if (e.key === "Escape") {
        // 如果焦点在搜索框且框内仍有文字，留给输入框自身的 Escape 处理器先清空/失焦
        if (target && target === s.keywordRef.current) return
        // 严格按视觉 z-index 栈顶优先级逐层关闭：WatchlistEditor(120) -> StockPickModal(100) -> ContextMenu(91) -> 常规弹窗(80) -> AnalyzeFloat(75) -> StockDrawer(60) -> 窄屏侧栏(55)
        if (s.watchEditorOpen) {
          if (!s.watchSaving) s.onCloseWatchEditor()
        } else if (s.pickOpen) {
          s.onClosePick()
        } else if (s.menuOpen) {
          s.onCloseMenu()
        } else if (s.sectorHeatOpen) {
          s.onCloseSectorHeat()
        } else if (s.aiHistoryOpen) {
          s.onCloseAiHistory()
        } else if (s.moreFiltersOpen) {
          s.onCloseMoreFilters()
        } else if (s.settingsOpen) {
          if (!s.settingsSaving) s.onCloseSettings()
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
      const blockingDomModal =
        typeof document !== "undefined" &&
        Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
          (el) => el.getAttribute("data-stock-drawer") !== "true",
        )
      const hasBlockingModal =
        s.menuOpen ||
        s.analyzeOpen ||
        s.settingsOpen ||
        s.moreFiltersOpen ||
        s.sectorHeatOpen ||
        s.aiHistoryOpen ||
        s.pickOpen ||
        s.watchEditorOpen ||
        blockingDomModal
      if (hasBlockingModal) return

      const isStepKey = e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k"
      if (isStepKey) {
        const codes =
          s.orderedCodes ??
          (s.page === "watch"
            ? []
            : (s.viewMode === "cards"
                ? groupByDays(s.filtered).flatMap((g) => g.items)
                : s.filtered
              ).map((row) => row["股票代码"]))
        if (codes.length === 0) return
        e.preventDefault()
        const step = e.key === "ArrowDown" || e.key === "j" ? 1 : -1
        const currentCode = s.page === "watch" ? s.watchSelectedCode : s.selectedCode
        const idx = currentCode ? codes.indexOf(currentCode) : -1
        // 尚无选中项时无论按 ↓ 还是 ↑ 都从第 1 只起步，避免全市场 5500 只时按 ↑ 瞬间展开全部 DOM 节点造成卡顿
        const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(codes.length - 1, idx + step))
        const nextCode = codes[nextIdx]
        if (nextCode) {
          if (s.page === "watch") {
            s.onSelectWatchCode?.(nextCode)
          } else {
            s.onSelectCode(nextCode)
          }
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              document
                .querySelector<HTMLElement>(`[data-stock-code="${nextCode}"]`)
                ?.scrollIntoView({ block: "nearest" })
            })
          })
        }
        return
      }

      // 除方向键切股外，若底部浮层式详情抽屉处于打开状态则屏蔽全局单键，避免误触 R/T/S/1/2
      const hasAnyModal =
        typeof document !== "undefined" && Boolean(document.querySelector('[aria-modal="true"]'))
      if (hasAnyModal) return

      if (e.key === "/") {
        e.preventDefault()
        s.keywordRef.current?.focus()
        s.keywordRef.current?.select()
      } else if (s.page !== "watch" && e.key === "[") {
        e.preventDefault()
        s.onToggleSidebar()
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
