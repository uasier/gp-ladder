// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react"
import { useRef } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useDialogFocus } from "./useDialogFocus"
import { useAppShortcuts } from "./useAppShortcuts"
import { useHistoryReplay } from "./useHistoryReplay"
import { useAiWorkbench } from "./useAiWorkbench"
import { usePullToRefresh, useSheetSwipeClose, useWorkspaceSwipe } from "./useMobileGestures"
import { useWatchlistState } from "./useWatchlistState"
import * as api from "../api"
import type { AppPage, BoardKind, Snapshot } from "../types"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

function StackedDialogsHarness({
  firstOpen = true,
  secondOpen,
}: {
  firstOpen?: boolean
  secondOpen: boolean
}) {
  const firstRef = useRef<HTMLDivElement>(null)
  const secondRef = useRef<HTMLDivElement>(null)
  useDialogFocus(firstOpen, firstRef)
  useDialogFocus(secondOpen, secondRef)
  return (
    <div>
      <button type="button">背景触发按钮</button>
      {firstOpen ? (
        <div ref={firstRef} data-testid="first-dialog" tabIndex={-1}>
          <button type="button">底层按钮1</button>
          <button type="button">底层按钮2</button>
        </div>
      ) : null}
      {secondOpen ? (
        <div ref={secondRef} data-testid="second-dialog" tabIndex={-1}>
          <button type="button">顶层按钮1</button>
          <button type="button">顶层按钮2</button>
        </div>
      ) : null}
    </div>
  )
}

describe("useDialogFocus", () => {
  it("only traps Tab in the topmost dialog and prevents background unmount from stealing focus", async () => {
    const { rerender } = render(<StackedDialogsHarness firstOpen={true} secondOpen={true} />)
    await act(async () => {
      await new Promise((r) => window.requestAnimationFrame(() => r(undefined)))
    })
    const buttons = screen.getAllByRole("button")
    for (const btn of buttons) {
      Object.defineProperty(btn, "offsetParent", { value: document.body, configurable: true })
    }
    const topBtn1 = screen.getByText("顶层按钮1")
    const topBtn2 = screen.getByText("顶层按钮2")

    // 焦点停在顶层按钮2时按 Tab 应回到顶层按钮1，而不是被底层弹窗拦截锁死
    topBtn2.focus()
    fireEvent.keyDown(document, { key: "Tab" })
    expect(document.activeElement).toBe(topBtn1)

    // 焦点在顶层按钮1时按 Shift+Tab 应回到顶层按钮2
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true })
    expect(document.activeElement).toBe(topBtn2)

    // 焦点在弹窗容器本身时按 Shift+Tab 也应留在弹窗末尾按钮，不得逃逸到背景
    const secondDialog = screen.getByTestId("second-dialog")
    secondDialog.focus()
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true })
    expect(document.activeElement).toBe(topBtn2)

    // 后台底层弹窗卸载时绝不抢夺顶层弹窗焦点
    topBtn1.focus()
    rerender(<StackedDialogsHarness firstOpen={false} secondOpen={true} />)
    await act(async () => {
      await new Promise((r) => window.requestAnimationFrame(() => r(undefined)))
    })
    expect(document.activeElement).toBe(topBtn1)
  })
})

function makeSnap(date: string, code: string): Snapshot {
  return {
    rows: [{ 股票代码: code, 股票简称: `测试${code}`, 连涨天数: "3", 所属行业: "半导体" }],
    updatedAt: date,
    count: 1,
    maxDays: 3,
    quoteAt: date,
    industries: ["半导体"],
  }
}

describe("useHistoryReplay", () => {
  it("isolates cross-board snapshots and never produces a self-diff when stepping dates", async () => {
    let resolvePrev!: (s: Snapshot) => void
    vi.spyOn(api, "getHistoryDates").mockResolvedValue(["2026-12-28", "2026-12-27", "2026-12-26"])
    vi.spyOn(api, "getHistorySnapshot").mockImplementation((board, date) => {
      if (board === "lxsz" && date === "2026-12-27") return Promise.resolve(makeSnap(date, "600519"))
      if (board === "lxsz" && date === "2026-12-26") {
        return new Promise<Snapshot>((resolve) => {
          resolvePrev = resolve
        })
      }
      if (board === "zt") return Promise.reject(new Error("当日无涨停数据"))
      return Promise.resolve(makeSnap(date, "000001"))
    })

    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const showBanner = vi.fn()
    const onSelectionClear = vi.fn()

    const { result } = renderHook(() =>
      useHistoryReplay({ boardRef, unmountedRef, showBanner, onSelectionClear }),
    )

    await act(async () => {
      result.current.handleToggleHistory()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.historyDate).toBe("2026-12-27")
    expect(result.current.historySnapshotBoard).toBe("lxsz")

    // 开启对比后前一日加载中，绝不能出现当日对比当日的自对比
    await act(async () => {
      result.current.handleToggleHistoryDiff()
      await Promise.resolve()
    })
    expect(result.current.historyDiff).toBeNull()

    await act(async () => {
      resolvePrev(makeSnap("2026-12-26", "000001"))
      await Promise.resolve()
    })
    expect(result.current.historyDiff?.currentDate).toBe("2026-12-27")
    expect(result.current.historyDiff?.prevDate).toBe("2026-12-26")

    // 切换到 zt 且加载失败时，不得保留旧 lxsz 快照冒充 zt
    boardRef.current = "zt"
    await act(async () => {
      await result.current.loadHistoryDate("zt", "2026-12-27")
    })
    expect(result.current.historySnapshot).toBeNull()
    expect(result.current.historySnapshotBoard).toBeNull()
    expect(showBanner).toHaveBeenCalled()
  })

  it("clears historyLoading when switching boards while getHistoryDates is still in flight", async () => {
    let resolveDates!: (dates: string[]) => void
    vi.spyOn(api, "getHistoryDates").mockImplementation(
      () => new Promise<string[]>((resolve) => { resolveDates = resolve }),
    )
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const { result } = renderHook(() =>
      useHistoryReplay({
        boardRef,
        unmountedRef,
        showBanner: vi.fn(),
        onSelectionClear: vi.fn(),
      }),
    )

    act(() => {
      result.current.handleToggleHistory()
    })
    expect(result.current.historyLoading).toBe(true)

    // 日期列表尚未返回就切换板块，应立即解除 loading，且迟到返回不再卡死状态
    boardRef.current = "zt"
    act(() => {
      result.current.handleBoardChange("zt")
    })
    expect(result.current.historyLoading).toBe(false)

    await act(async () => {
      resolveDates(["2026-12-28", "2026-12-27"])
      await Promise.resolve()
    })
    expect(result.current.historyLoading).toBe(false)
    expect(result.current.historyDate).toBeNull()
  })

  it("resets historyDiffOpen to false when loading the previous-day snapshot fails", async () => {
    vi.spyOn(api, "getHistoryDates").mockResolvedValue(["2026-12-28", "2026-12-27", "2026-12-26"])
    vi.spyOn(api, "getHistorySnapshot").mockImplementation((_board, date) => {
      if (date === "2026-12-27") return Promise.resolve(makeSnap(date, "600519"))
      return Promise.reject(new Error("前一日快照损坏"))
    })
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const showBanner = vi.fn()
    const { result } = renderHook(() =>
      useHistoryReplay({
        boardRef,
        unmountedRef,
        showBanner,
        onSelectionClear: vi.fn(),
      }),
    )

    await act(async () => {
      result.current.handleToggleHistory()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      result.current.handleToggleHistoryDiff()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.historyDiffOpen).toBe(false)
    expect(showBanner).toHaveBeenCalledWith(expect.stringContaining("前一日快照损坏"), "error")
  })

  it("clears historyDateRef synchronously on handleExitHistory so same-tick board switch does not re-enter history", async () => {
    const snapSpy = vi.spyOn(api, "getHistorySnapshot").mockImplementation((_board, date) =>
      Promise.resolve(makeSnap(date, "600519")),
    )
    vi.spyOn(api, "getHistoryDates").mockResolvedValue(["2026-12-28", "2026-12-27"])
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const { result } = renderHook(() =>
      useHistoryReplay({
        boardRef,
        unmountedRef,
        showBanner: vi.fn(),
        onSelectionClear: vi.fn(),
      }),
    )

    await act(async () => {
      result.current.handleToggleHistory()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.historyDate).toBe("2026-12-27")
    const callsBefore = snapSpy.mock.calls.length

    act(() => {
      result.current.handleExitHistory()
      boardRef.current = "zt"
      result.current.handleBoardChange("zt")
    })
    expect(snapSpy.mock.calls.length).toBe(callsBefore)
    expect(result.current.historyDate).toBeNull()
  })
})

describe("useWatchlistState", () => {
  it("falls back to full quote refresh when more than 50 alerted stocks are missing quotes", async () => {
    const items = Array.from({ length: 55 }, (_, idx) => ({
      code: `60${String(idx).padStart(4, "0")}`,
      name: `测试${idx}`,
      industry: "银行",
      addedDate: "2026-12-01",
      addedPrice: 10,
      reason: "测试",
      source: "manual" as const,
      group: "",
      targetPrice: 12,
      stopPrice: 9,
      createdAt: "2026-12-01T09:30:00Z",
      updatedAt: "2026-12-01T09:30:00Z",
    }))
    vi.spyOn(api, "getWatchlist").mockResolvedValue({ items, count: items.length })
    const refreshSpy = vi.spyOn(api, "refreshWatchlistQuotes").mockResolvedValue([])

    const pageRef = { current: "lxsz" as AppPage }
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const showBanner = vi.fn()
    const safeLog = vi.fn()
    const onCloseMenu = vi.fn()

    const { result } = renderHook(() =>
      useWatchlistState({
        page: "lxsz",
        pageRef,
        boardRef,
        unmountedRef,
        showBanner,
        safeLog,
        onCloseMenu,
      }),
    )

    await act(async () => {
      await result.current.loadWatchlist()
      await Promise.resolve()
    })
    expect(refreshSpy).toHaveBeenCalledTimes(1)
    // 超过 50 只时应传 undefined 走全量刷新，绝不触发后端 50 只上限错误
    expect(refreshSpy).toHaveBeenCalledWith(undefined)
  })

  it("restores snapshotted quotes and chunks >50 entries when undoing batch removal", async () => {
    const items = Array.from({ length: 55 }, (_, idx) => ({
      code: `60${String(idx).padStart(4, "0")}`,
      name: `测试${idx}`,
      industry: "银行",
      addedDate: "2026-12-01",
      addedPrice: 10,
      reason: "测试",
      source: "manual" as const,
      group: "",
      targetPrice: null,
      stopPrice: null,
      createdAt: "2026-12-01T09:30:00Z",
      updatedAt: "2026-12-01T09:30:00Z",
    }))
    const initialQuotes = items.map((it) => ({
      code: it.code,
      name: it.name,
      price: 11.5,
      changePct: 2.1,
      quoteAt: "15:00",
    }))
    vi.spyOn(api, "getWatchlist").mockResolvedValue({ items, count: items.length })
    vi.spyOn(api, "refreshWatchlistQuotes").mockResolvedValue(initialQuotes)
    vi.spyOn(api, "batchRemoveWatchlist").mockResolvedValue({ items: [], count: 0 })
    const batchAddSpy = vi.spyOn(api, "batchAddWatchlist").mockImplementation(async (batch) => ({
      added: batch.length,
      skipped: [],
      view: { items, count: items.length },
    }))

    const pageRef = { current: "watch" as AppPage }
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const showBanner = vi.fn()

    const { result } = renderHook(() =>
      useWatchlistState({
        page: "watch",
        pageRef,
        boardRef,
        unmountedRef,
        showBanner,
        safeLog: vi.fn(),
        onCloseMenu: vi.fn(),
      }),
    )

    await act(async () => {
      await result.current.loadWatchlist()
      await result.current.refreshWatchQuotes(true)
    })
    expect(result.current.watchQuotes["600000"]?.price).toBe(11.5)

    await act(async () => {
      await result.current.handleBatchRemoveWatch(items.map((it) => it.code))
    })
    expect(result.current.watchQuotes["600000"]).toBeUndefined()

    // 触发撤回动作：应按 50 只分批调用 batchAddWatchlist，并立即还原已缓存的实时报价
    const undoMeta = showBanner.mock.calls.at(-1)?.[2] as { label: string; onClick: () => void } | undefined
    expect(undoMeta?.label).toBe("撤销")
    await act(async () => {
      undoMeta!.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(batchAddSpy).toHaveBeenCalledTimes(2)
    expect(batchAddSpy.mock.calls[0][0]).toHaveLength(50)
    expect(batchAddSpy.mock.calls[1][0]).toHaveLength(5)
    expect(result.current.watchQuotes["600000"]?.price).toBe(11.5)
  })
})

describe("useAiWorkbench", () => {
  it("cancels an in-flight analyze stream when reopening an archived record", async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveStream!: (v: Awaited<ReturnType<typeof api.analyzeStockStream>>) => void
    vi.spyOn(api, "analyzeStockStream").mockImplementation((_req, opts) => {
      capturedSignal = opts?.signal
      return new Promise((resolve) => {
        resolveStream = resolve
      })
    })

    const pageRef = { current: "lxsz" as const }
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const activeSnapshot = makeSnap("2026-12-28", "600519")

    const { result } = renderHook(() =>
      useAiWorkbench({
        board: "lxsz",
        snapshotBoard: "lxsz",
        activeSnapshot,
        filtered: activeSnapshot.rows,
        hasDeepseekKey: true,
        drawerWatch: null,
        pageRef,
        boardRef,
        unmountedRef,
        showBanner: vi.fn(),
        safeLog: vi.fn(),
        onCloseMenu: vi.fn(),
        onOpenDeepseekSettingsFor: vi.fn(),
      }),
    )

    act(() => {
      void result.current.handleAnalyze(activeSnapshot.rows[0], "lxsz")
    })
    expect(result.current.analyzeLoading).toBe(true)
    expect(capturedSignal?.aborted).toBe(false)

    // 重开历史档案应立即中止在途流式分析，且滞后响应不得覆盖历史档案内容
    act(() => {
      result.current.handleReopenAnalyzeRecord({
        id: "arch-1",
        code: "000001",
        name: "平安银行",
        scene: "lxsz",
        score: 79,
        scoreLabel: "观察",
        scoreReason: "量能温和",
        analysis: "历史归档结论",
        model: "deepseek-chat",
        createdAt: "2026-12-27T10:00:00Z",
      })
    })
    expect(capturedSignal?.aborted).toBe(true)
    expect(result.current.analyzeResult?.analysis).toBe("历史归档结论")

    await act(async () => {
      resolveStream({
        code: "600519",
        name: "贵州茅台",
        analysis: "滞后旧响应",
        score: 50,
        scoreLabel: "弱",
        scoreReason: "滞后",
        model: "deepseek-chat",
      })
      await Promise.resolve()
    })
    expect(result.current.analyzeResult?.analysis).toBe("历史归档结论")
  })

  it("preserves streamed partial text when user clicks stop during streaming", async () => {
    vi.spyOn(api, "analyzeStockStream").mockImplementation((_req, opts) => {
      opts?.onDelta?.("## 短线结论\n量价齐升，蓄势充分。\n<!--GP_SCORE:{\"score\":85")
      return new Promise(() => {
        // stay pending until cancelled
      })
    })

    const pageRef = { current: "lxsz" as const }
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const activeSnapshot = makeSnap("2026-12-28", "600519")

    const { result } = renderHook(() =>
      useAiWorkbench({
        board: "lxsz",
        snapshotBoard: "lxsz",
        activeSnapshot,
        filtered: activeSnapshot.rows,
        hasDeepseekKey: true,
        drawerWatch: null,
        pageRef,
        boardRef,
        unmountedRef,
        showBanner: vi.fn(),
        safeLog: vi.fn(),
        onCloseMenu: vi.fn(),
        onOpenDeepseekSettingsFor: vi.fn(),
      }),
    )

    act(() => {
      void result.current.handleAnalyze(activeSnapshot.rows[0], "lxsz")
    })
    act(() => {
      result.current.handleCancelAnalyze()
    })

    expect(result.current.analyzeLoading).toBe(false)
    expect(result.current.analyzeError).toBeNull()
    expect(result.current.analyzeResult?.scoreLabel).toBe("已手动停止（部分结果）")
    expect(result.current.analyzeResult?.analysis).toContain("量价齐升，蓄势充分。")
    expect(result.current.analyzeResult?.analysis).not.toContain("GP_SCORE")
  })

  it("notifies with reopen action when background AI pick finishes after modal is collapsed and preserves quoteAt on reopen", async () => {
    let resolvePick!: (v: Awaited<ReturnType<typeof api.pickStocks>>) => void
    vi.spyOn(api, "pickStocks").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePick = resolve
        }),
    )
    const showBanner = vi.fn()
    const pageRef = { current: "lxsz" as const }
    const boardRef = { current: "lxsz" as BoardKind }
    const unmountedRef = { current: false }
    const activeSnapshot = makeSnap("2026-12-28", "600519")

    const { result } = renderHook(() =>
      useAiWorkbench({
        board: "lxsz",
        snapshotBoard: "lxsz",
        activeSnapshot,
        filtered: activeSnapshot.rows,
        hasDeepseekKey: true,
        drawerWatch: null,
        pageRef,
        boardRef,
        unmountedRef,
        showBanner,
        safeLog: vi.fn(),
        onCloseMenu: vi.fn(),
        onOpenDeepseekSettingsFor: vi.fn(),
      }),
    )

    act(() => {
      void result.current.handleStockPick()
    })
    expect(result.current.pickOpen).toBe(true)
    expect(result.current.pickStartedAt).not.toBeNull()

    // 收起弹窗后在后台完成选股，应弹出带「查看结果」动作的横幅通知
    act(() => {
      result.current.setPickOpen(false)
    })
    await act(async () => {
      resolvePick({
        scene: "lxsz",
        candidateCount: 1,
        summary: "精选结论",
        model: "deepseek-chat",
        quoteAt: "2026-12-20 15:00",
        updatedAt: "2026-12-20 15:01",
        createdAt: "2026-12-28 21:00",
        picks: [{ code: "600519", name: "贵州茅台", score: 88, reason: "强", risk: "高", watch: "5日线" }],
      })
      await Promise.resolve()
    })
    const bannerCall = showBanner.mock.calls.at(-1)
    expect(bannerCall?.[0]).toContain("AI 选股已完成")
    expect((bannerCall?.[2] as { label?: string })?.label).toBe("查看结果")

    // 重开历史档案应保留原始行情时间 quoteAt，而非覆盖为 createdAt
    act(() => {
      result.current.handleReopenPickRecord({
        id: "pick-1",
        createdAt: "2026-12-28 21:00",
        result: {
          scene: "lxsz",
          candidateCount: 1,
          summary: "精选结论",
          model: "deepseek-chat",
          quoteAt: "2026-12-20 15:00",
          updatedAt: "2026-12-20 15:01",
          createdAt: "2026-12-28 21:00",
          picks: [{ code: "600519", name: "贵州茅台", score: 88, reason: "强", risk: "高", watch: "5日线" }],
        },
      })
    })
    expect(result.current.pickSource?.quoteAt).toBe("2026-12-20 15:00")
  })
})

describe("useAppShortcuts UX guards", () => {
  it("ignores IME composing events, starts ArrowUp at index 0, and allows stepping when StockDrawer overlay is open", () => {
    const onSelectCode = vi.fn()
    const onCloseSettings = vi.fn()
    const onRefresh = vi.fn()
    const keywordRef = { current: null }

    const drawer = document.createElement("aside")
    drawer.setAttribute("aria-modal", "true")
    drawer.setAttribute("data-stock-drawer", "true")
    document.body.appendChild(drawer)

    try {
      renderHook(() =>
        useAppShortcuts({
          page: "lxsz",
          viewMode: "list",
          menuOpen: false,
          watchEditorOpen: false,
          watchSaving: false,
          moreFiltersOpen: false,
          sectorHeatOpen: false,
          aiHistoryOpen: false,
          settingsOpen: false,
          settingsSaving: false,
          pickOpen: false,
          analyzeOpen: false,
          sidebarOpen: false,
          selectedCode: null,
          watchSelectedCode: null,
          filtered: [],
          orderedCodes: ["600519", "000001", "300750"],
          keywordRef,
          onCloseMenu: vi.fn(),
          onCloseWatchEditor: vi.fn(),
          onCloseSectorHeat: vi.fn(),
          onCloseAiHistory: vi.fn(),
          onCloseMoreFilters: vi.fn(),
          onCloseSettings,
          onClosePick: vi.fn(),
          onCloseAnalyze: vi.fn(),
          onClearSelection: vi.fn(),
          onCloseSidebar: vi.fn(),
          onToggleSidebar: vi.fn(),
          onSelectCode,
          onChangeViewMode: vi.fn(),
          onRefresh,
          onToggleTheme: vi.fn(),
          onOpenSettings: vi.fn(),
        }),
      )

      // IME 组词中按 ArrowDown / r 绝不触发
      const imeEvent = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      Object.defineProperty(imeEvent, "isComposing", { value: true })
      window.dispatchEvent(imeEvent)
      expect(onSelectCode).not.toHaveBeenCalled()

      // 无选中时按 ArrowUp 也应从首只起步，不跳到队尾
      fireEvent.keyDown(window, { key: "ArrowUp" })
      expect(onSelectCode).toHaveBeenCalledWith("600519")

      // 浮层详情抽屉打开时屏蔽单键刷新 r，但允许方向键切股
      fireEvent.keyDown(window, { key: "r" })
      expect(onRefresh).not.toHaveBeenCalled()
    } finally {
      drawer.remove()
    }
  })

  it("dismisses Escape layers in visual z-index order (WatchlistEditor > StockPickModal > ContextMenu > Modals)", () => {
    const onCloseWatchEditor = vi.fn()
    const onClosePick = vi.fn()
    const onCloseMenu = vi.fn()
    const onCloseSettings = vi.fn()
    const keywordRef = { current: null }

    const baseProps = {
      page: "lxsz" as AppPage,
      viewMode: "cards" as const,
      menuOpen: true,
      watchEditorOpen: true,
      watchSaving: false,
      moreFiltersOpen: false,
      sectorHeatOpen: false,
      aiHistoryOpen: false,
      settingsOpen: true,
      settingsSaving: false,
      pickOpen: true,
      analyzeOpen: false,
      sidebarOpen: false,
      selectedCode: null,
      watchSelectedCode: null,
      filtered: [],
      orderedCodes: [],
      keywordRef,
      onCloseMenu,
      onCloseWatchEditor,
      onCloseSectorHeat: vi.fn(),
      onCloseAiHistory: vi.fn(),
      onCloseMoreFilters: vi.fn(),
      onCloseSettings,
      onClosePick,
      onCloseAnalyze: vi.fn(),
      onClearSelection: vi.fn(),
      onCloseSidebar: vi.fn(),
      onToggleSidebar: vi.fn(),
      onSelectCode: vi.fn(),
      onChangeViewMode: vi.fn(),
      onRefresh: vi.fn(),
      onToggleTheme: vi.fn(),
      onOpenSettings: vi.fn(),
    }

    const { rerender } = renderHook((props) => useAppShortcuts(props), { initialProps: baseProps })

    // 1. WatchlistEditor (z-index 120) 必须在 StockPickModal (100) 之前关闭
    fireEvent.keyDown(window, { key: "Escape" })
    expect(onCloseWatchEditor).toHaveBeenCalledTimes(1)
    expect(onClosePick).not.toHaveBeenCalled()

    // 2. 接着关 StockPickModal (100)，优先于右键菜单 (91)
    rerender({ ...baseProps, watchEditorOpen: false })
    fireEvent.keyDown(window, { key: "Escape" })
    expect(onClosePick).toHaveBeenCalledTimes(1)
    expect(onCloseMenu).not.toHaveBeenCalled()

    // 3. 再关 ContextMenu (91)，优先于普通弹窗 (80)
    rerender({ ...baseProps, watchEditorOpen: false, pickOpen: false })
    fireEvent.keyDown(window, { key: "Escape" })
    expect(onCloseMenu).toHaveBeenCalledTimes(1)
    expect(onCloseSettings).not.toHaveBeenCalled()
  })
})

function dispatchTouch(
  target: EventTarget,
  type: "touchstart" | "touchmove" | "touchend",
  points: Array<{ clientX: number; clientY: number }>,
) {
  const ev = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : points })
  Object.defineProperty(ev, "changedTouches", { value: points })
  target.dispatchEvent(ev)
}

describe("useMobileGestures", () => {
  it("usePullToRefresh triggers refresh only when pulling downward from top", () => {
    const onRefresh = vi.fn()
    const el = document.createElement("div")
    document.body.appendChild(el)
    try {
      const ref = { current: el }
      renderHook(() =>
        usePullToRefresh({ enabled: true, containerRef: ref, refreshing: false, onRefresh }),
      )

      // 已向下滚动时下拉不得误触发刷新
      el.scrollTop = 40
      act(() => {
        dispatchTouch(el, "touchstart", [{ clientX: 120, clientY: 100 }])
        dispatchTouch(el, "touchmove", [{ clientX: 120, clientY: 260 }])
        dispatchTouch(el, "touchend", [{ clientX: 120, clientY: 260 }])
      })
      expect(onRefresh).not.toHaveBeenCalled()

      // 处于顶部且明显向下拉超过阈值时触发刷新
      el.scrollTop = 0
      act(() => {
        dispatchTouch(el, "touchstart", [{ clientX: 120, clientY: 100 }])
        dispatchTouch(el, "touchmove", [{ clientX: 122, clientY: 280 }])
        dispatchTouch(el, "touchend", [{ clientX: 122, clientY: 280 }])
      })
      expect(onRefresh).toHaveBeenCalledTimes(1)
    } finally {
      el.remove()
    }
  })

  it("useWorkspaceSwipe opens sidebar from left edge, switches page horizontally, and ignores horizontal-locked regions", () => {
    const onOpenSidebar = vi.fn()
    const onChangePage = vi.fn()
    const el = document.createElement("div")
    const locked = document.createElement("div")
    locked.dataset.gestureIgnore = "horizontal"
    el.appendChild(locked)
    document.body.appendChild(el)
    try {
      const ref = { current: el }
      renderHook(() =>
        useWorkspaceSwipe({
          enabled: true,
          containerRef: ref,
          page: "lxsz",
          canOpenSidebar: true,
          onOpenSidebar,
          onChangePage,
        }),
      )

      // 1. 左边缘右滑呼出筛选侧栏
      act(() => {
        dispatchTouch(el, "touchstart", [{ clientX: 14, clientY: 200 }])
        dispatchTouch(el, "touchmove", [{ clientX: 90, clientY: 204 }])
        dispatchTouch(el, "touchend", [{ clientX: 90, clientY: 204 }])
      })
      expect(onOpenSidebar).toHaveBeenCalledTimes(1)
      expect(onChangePage).not.toHaveBeenCalled()

      // 2. 主区中段向左轻滑切换到下一板块（lxsz -> zt）
      act(() => {
        dispatchTouch(el, "touchstart", [{ clientX: 240, clientY: 200 }])
        dispatchTouch(el, "touchmove", [{ clientX: 120, clientY: 206 }])
        dispatchTouch(el, "touchend", [{ clientX: 120, clientY: 206 }])
      })
      expect(onChangePage).toHaveBeenCalledWith("zt")

      // 3. 在禁用横向手势的子区域内滑动不得切页
      onChangePage.mockClear()
      act(() => {
        dispatchTouch(locked, "touchstart", [{ clientX: 240, clientY: 200 }])
        dispatchTouch(locked, "touchmove", [{ clientX: 110, clientY: 202 }])
        dispatchTouch(locked, "touchend", [{ clientX: 110, clientY: 202 }])
      })
      expect(onChangePage).not.toHaveBeenCalled()
    } finally {
      el.remove()
    }
  })

  it("useSheetSwipeClose dismisses when allowed, notifies onBlocked when locked, and ignores button touches", () => {
    const onDismiss = vi.fn()
    const onBlocked = vi.fn()
    function SheetHarness({ canDismiss }: { canDismiss: boolean }) {
      const swipe = useSheetSwipeClose({ enabled: true, canDismiss, onDismiss, onBlocked })
      return (
        <div data-testid="sheet-head" {...swipe.handleTouchProps}>
          <button type="button">内部按钮</button>
        </div>
      )
    }
    const { rerender } = render(<SheetHarness canDismiss />)
    const head = screen.getByTestId("sheet-head")
    const btn = screen.getByRole("button", { name: "内部按钮" })

    // 触摸起点在按钮上不触发下滑关闭
    fireEvent.touchStart(btn, { touches: [{ clientX: 100, clientY: 40 }] })
    fireEvent.touchMove(btn, { touches: [{ clientX: 100, clientY: 180 }] })
    fireEvent.touchEnd(btn, { changedTouches: [{ clientX: 100, clientY: 180 }] })
    expect(onDismiss).not.toHaveBeenCalled()

    // 正常下滑超过阈值关闭
    fireEvent.touchStart(head, { touches: [{ clientX: 100, clientY: 40 }] })
    fireEvent.touchMove(head, { touches: [{ clientX: 102, clientY: 160 }] })
    fireEvent.touchEnd(head, { changedTouches: [{ clientX: 102, clientY: 160 }] })
    expect(onDismiss).toHaveBeenCalledTimes(1)

    // 锁定状态下下滑改为调用 onBlocked，不关闭
    rerender(<SheetHarness canDismiss={false} />)
    fireEvent.touchStart(head, { touches: [{ clientX: 100, clientY: 40 }] })
    fireEvent.touchMove(head, { touches: [{ clientX: 102, clientY: 160 }] })
    fireEvent.touchEnd(head, { changedTouches: [{ clientX: 102, clientY: 160 }] })
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onBlocked).toHaveBeenCalledTimes(1)
  })
})
