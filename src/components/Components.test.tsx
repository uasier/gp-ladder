// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AnalyzeFloat, stripStreamingScoreTail } from "./AnalyzeFloat"
import { HistoryBar } from "./HistoryBar"
import { MoreFilters } from "./MoreFilters"
import { SettingsModal } from "./SettingsModal"
import { StockChipCard } from "./StockChipCard"
import { StockKlineCard } from "./StockKlineCard"
import { StrategyBar } from "./StrategyBar"
import { Toolbar } from "./Toolbar"
import { WatchlistBatchModal } from "./WatchlistBatchModal"
import { WatchlistPage } from "./WatchlistPage"
import { WorkspaceSidebar } from "./WorkspaceSidebar"
import { Ladder } from "./Ladder"
import { DEFAULT_FILTERS, DEFAULT_HIGHLIGHT, type StockRow } from "../types"
import type { HistoryDiff } from "../historyDiff"
import type { SettingsView, StockKlineView } from "../types"

vi.mock("../api", () => ({
  isDeepseekConfigured: (s: SettingsView | null | undefined) => Boolean(s?.hasDeepseekKey),
  listReleaseHistory: vi.fn().mockResolvedValue([]),
  testDeepseek: vi.fn().mockResolvedValue("ok"),
  refreshWatchlistQuotes: vi.fn().mockResolvedValue([]),
  getStockKline: vi.fn(),
}))

vi.mock("../kline", async () => {
  const actual = await vi.importActual<typeof import("../kline")>("../kline")
  const sampleBars = Array.from({ length: 50 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 7, 1 + i))
    return {
      date: d.toISOString().slice(0, 10),
      open: 10 + i * 0.1,
      high: 10.6 + i * 0.1,
      low: 9.8 + i * 0.1,
      close: 10.3 + i * 0.1,
      volume: 10000 + i * 100,
      changePct: 1.5,
      turnover: 2.3,
    }
  })
  const sampleView: StockKlineView = {
    code: "600519",
    name: "贵州茅台",
    source: "东方财富前复权日K",
    bars: sampleBars,
  }
  return {
    ...actual,
    loadStockKline: vi.fn().mockResolvedValue(sampleView),
    clearStockKline: vi.fn(),
  }
})

afterEach(() => {
  cleanup()
})

describe("StockKlineCard integration", () => {
  it("renders 20/45/90D switcher, MA20 legend, and Watchlist reference lines", async () => {
    render(
      <StockKlineCard
        code="600519"
        watchEntry={{
          code: "600519",
          name: "贵州茅台",
          industry: "白酒",
          addedDate: "2026-10-01",
          addedPrice: 12.0,
          reason: "观察",
          source: "lxsz",
          targetPrice: 14.5,
          stopPrice: 10.5,
          createdAt: "2026-10-01",
          updatedAt: "2026-10-01",
        }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText(/近 45 日 K 线走势/)).toBeTruthy()
    })
    expect(screen.getByText(/MA20/)).toBeTruthy()
    expect(screen.getByText(/成本 12\.00/)).toBeTruthy()
    expect(screen.getByText(/目标 14\.50/)).toBeTruthy()
    expect(screen.getByText(/止损 10\.50/)).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "20日" }))
    expect(screen.getByText(/近 20 日 K 线走势/)).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "90日" }))
    expect(screen.getByText(/近 50 日 K 线走势/)).toBeTruthy()
  })
})

describe("AnalyzeFloat streaming & cancel integration", () => {
  it("streams markdown live while stripping partial GP_SCORE tail and triggers cancel", () => {
    const onCancel = vi.fn()
    render(
      <AnalyzeFloat
        open
        loading
        streamText={"## 短线结论\n量价齐升。\n<!--GP_SCORE:{\"score\":80"}
        error={null}
        result={null}
        title="贵州茅台 600519"
        board="lxsz"
        onClose={vi.fn()}
        onCancel={onCancel}
        onRetry={vi.fn()}
      />,
    )

    expect(screen.getByText(/实时生成中/)).toBeTruthy()
    expect(screen.getByText("量价齐升。")).toBeTruthy()
    expect(screen.queryByText(/GP_SCORE/)).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "停止生成" }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it("strips incomplete HTML comment prefix during streaming", () => {
    expect(stripStreamingScoreTail("正文内容\n<!--GP_")).toBe("正文内容")
    expect(stripStreamingScoreTail("正文内容\n<!--GP_SCORE:{\"score\":90}-->")).toBe("正文内容")
    expect(stripStreamingScoreTail("正文内容")).toBe("正文内容")
  })
})

describe("HistoryBar diff integration", () => {
  it("steps dates, toggles diff, and expands dropped stocks", () => {
    const onChangeDate = vi.fn()
    const onToggleDiff = vi.fn()
    const onSelectStock = vi.fn()
    const diff: HistoryDiff = {
      currentDate: "2026-12-28",
      prevDate: "2026-12-25",
      prevTotal: 10,
      currTotal: 12,
      promoted: [
        { code: "000001", name: "龙头甲", industry: "算力", prevDays: 2, currDays: 3, changePct: 10, price: "12.00" },
      ],
      entrants: [
        { code: "000002", name: "新进乙", industry: "算力", prevDays: 0, currDays: 1, changePct: 9.9, price: "8.00" },
      ],
      dropped: [
        { code: "000003", name: "断板丙", industry: "半导体", prevDays: 2, currDays: 0, changePct: -4, price: "9.00" },
      ],
      promotionRate: 10,
      risingSectors: [{ industry: "算力", prevCount: 1, currCount: 2, delta: 1 }],
      coolingSectors: [{ industry: "半导体", prevCount: 2, currCount: 1, delta: -1 }],
    }

    render(
      <HistoryBar
        dates={["2026-12-28", "2026-12-25", "2026-12-24"]}
        selectedDate="2026-12-28"
        loading={false}
        diffOpen
        diff={diff}
        onChangeDate={onChangeDate}
        onToggleDiff={onToggleDiff}
        onSelectStock={onSelectStock}
        onExit={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "← 前一日" }))
    expect(onChangeDate).toHaveBeenCalledWith("2026-12-25")

    fireEvent.click(screen.getByRole("button", { name: "收起对比" }))
    expect(onToggleDiff).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: /龙头甲/ }))
    expect(onSelectStock).toHaveBeenCalledWith("000001")

    expect(screen.queryByText(/断板丙/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /断板\/退出/ }))
    expect(screen.getByText(/断板丙/)).toBeTruthy()
  })
})

describe("SettingsModal masked API key & backup integration", () => {
  const baseSettings: SettingsView = {
    found: true,
    builtin: true,
    maxPages: 0,
    cachePath: "/tmp/snap.json",
    version: "0.3.2",
    hasDeepseekKey: true,
    deepseekApiKey: "",
    deepseekApiKeyMasked: "sk-a***7890",
    deepseekBaseUrl: "https://api.deepseek.com",
    deepseekModel: "deepseek-chat",
    analysisPrompt: "分析提示词",
    scorePrompt: "评分提示词",
    stockPickPrompt: "选股提示词",
  }

  it("keeps masked key untouched unless cleared, and exposes backup export", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const onExportBackup = vi.fn().mockResolvedValue("已导出备份")

    render(
      <SettingsModal
        open
        settings={baseSettings}
        saving={false}
        initialTab="crawl"
        update={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        onClose={vi.fn()}
        onSave={onSave}
        onCheckUpdate={vi.fn()}
        onOpenRelease={vi.fn()}
        onInstallUpdate={vi.fn()}
        onExportBackup={onExportBackup}
        onImportBackup={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "导出完整备份 (.json)" }))
    await waitFor(() => {
      expect(screen.getByText("已导出备份")).toBeTruthy()
    })

    // Save without touching API key -> deepseekApiKey omitted from patch
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect("deepseekApiKey" in onSave.mock.calls[0][0]).toBe(false)

    // Switch to DeepSeek tab, verify masked key hint and explicit clear
    fireEvent.click(screen.getByRole("tab", { name: /DeepSeek/ }))
    expect(screen.getByText(/sk-a\*\*\*7890/)).toBeTruthy()
    const clearBtn = screen.getByTitle(/清除已保存的 API Key/)
    expect(clearBtn.textContent).toBe("清除")
    fireEvent.click(clearBtn)
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }))
    expect(onSave.mock.calls[1][0].deepseekApiKey).toBe("")
  })
})

describe("WatchlistBatchModal Escape isolation", () => {
  it("closes cleanly on Escape without bubbling to outer listeners", () => {
    const onClose = vi.fn()
    const outerKey = vi.fn()
    window.addEventListener("keydown", outerKey)
    try {
      render(
        <WatchlistBatchModal
          open
          existingCodes={new Set()}
          onClose={onClose}
          onSubmitBatch={vi.fn()}
        />,
      )
      const dialog = screen.getByRole("dialog", { name: "批量导入自选代码" })
      fireEvent.keyDown(dialog, { key: "Escape" })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(outerKey).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener("keydown", outerKey)
    }
  })
})

describe("Consecutive daily gain quick filter UI integration", () => {
  it("applies 1-click daily gain preset, allows custom inputs, and renders trailing daily gains on cards", () => {
    const onChangeFilters = vi.fn()
    const sampleRow: StockRow = {
      股票代码: "600519",
      股票简称: "贵州茅台",
      连涨天数: "3",
      连续涨跌幅: "8.40%",
      今日涨跌幅: "+3.20%",
      现价: "1528.00",
      今日换手率: "1.80%",
      散户指数: "-6.10%",
      所属行业: "白酒",
      近日涨幅: "1.80,3.20,3.20",
    }

    render(
      <>
        <WorkspaceSidebar
          open
          board="lxsz"
          snapshot={{ rows: [sampleRow], updatedAt: "2026-12-29 15:00:00", count: 1, maxDays: 3, quoteAt: "2026-12-29 15:00:00", industries: ["白酒"] }}
          filters={{ ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: null, dailyPctMin: null, dailyPctMax: null }}
          rule={DEFAULT_HIGHLIGHT}
          customPresets={[]}
          days={[3]}
          dayCounts={{ 3: 1 }}
          dayTotal={1}
          industries={[{ name: "白酒", count: 1 }]}
          activeMoreCount={0}
          hasActiveFilters={false}
          autoRefreshSec={0}
          autoRefreshAnytime={false}
          autoRefreshStatus="已关闭"
          showLogBar={false}
          onChangeFilters={onChangeFilters}
          onResetFilters={vi.fn()}
          onApplyPreset={vi.fn()}
          onSavePreset={vi.fn()}
          onDeletePreset={vi.fn()}
          onOpenMoreFilters={vi.fn()}
          onOpenSectorHeat={vi.fn()}
          onChangeAutoRefreshSec={vi.fn()}
          onToggleAutoRefreshAnytime={vi.fn()}
          onExport={vi.fn()}
          onToggleLogBar={vi.fn()}
          onCloseMobile={vi.fn()}
        />
        <Ladder
          rows={[sampleRow]}
          filtered={[sampleRow]}
          viewMode="cards"
          rule={DEFAULT_HIGHLIGHT}
          selectedCode={null}
          refreshing={false}
          dailyPctDays={3}
          onRefresh={vi.fn()}
          onReset={vi.fn()}
          onSelect={vi.fn()}
          onContextStock={vi.fn()}
        />
      </>,
    )

    fireEvent.click(screen.getByRole("button", { name: "3天 1~5%" }))
    expect(onChangeFilters).toHaveBeenCalledWith({ dailyPctDays: 3, dailyPctMin: 1, dailyPctMax: 5 })

    // 输入每日下限时若尚未填写天数，自动补齐默认 3 天
    fireEvent.change(screen.getByLabelText("每日涨幅下限(%)"), { target: { value: "2" } })
    expect(onChangeFilters).toHaveBeenCalledWith({ dailyPctDays: 3, dailyPctMin: 2 })

    // 卡片上直接显示近 3 日逐日涨幅轨迹
    expect(screen.getByText("近3日")).toBeTruthy()
    expect(screen.getByText("+1.8%")).toBeTruthy()
    expect(screen.getAllByText("+3.2%")).toHaveLength(2)
  })
})

describe("Full-market UI & streamlined 4-tab navigation integration", () => {
  it("renders streamlined 4 top tabs, full-market KPI, zero-day tier, and recent-uptrend cards", () => {
    const onPageChange = vi.fn()
    const pullbackRow: StockRow = {
      股票代码: "300750",
      股票简称: "宁德时代",
      连涨天数: "0",
      连续涨跌幅: "-1.10%",
      今日涨跌幅: "-1.10%",
      现价: "248.50",
      今日换手率: "1.40%",
      散户指数: "-4.20%",
      所属行业: "电池",
      近日涨幅: "2.80,2.10,-0.80,3.40,-1.10",
    }
    const risingRow: StockRow = {
      股票代码: "600519",
      股票简称: "贵州茅台",
      连涨天数: "3",
      连续涨跌幅: "6.40%",
      今日涨跌幅: "+2.10%",
      现价: "1530.00",
      今日换手率: "0.90%",
      散户指数: "-6.00%",
      所属行业: "白酒",
      近日涨幅: "1.80,2.40,2.10",
    }

    render(
      <>
        <Toolbar
          settings={null}
          page="lxsz"
          strategyCount={7}
          watchCount={0}
          onPageChange={onPageChange}
          updatedAt="2026-12-30 15:00:00"
          refreshing={false}
          onRefresh={vi.fn()}
          onCancel={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenAbout={vi.fn()}
          theme="dark"
          onToggleTheme={vi.fn()}
          update={null}
        />
        <WorkspaceSidebar
          open
          board="lxsz"
          snapshot={{
            rows: [risingRow, pullbackRow],
            updatedAt: "2026-12-30 15:00:00",
            count: 2,
            maxDays: 3,
            quoteAt: "2026-12-30 15:00:00",
            industries: ["白酒", "电池"],
          }}
          filters={{ ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: null, dailyPctMin: null, dailyPctMax: null }}
          rule={DEFAULT_HIGHLIGHT}
          customPresets={[]}
          days={[3, 0]}
          dayCounts={{ 3: 1, 0: 1 }}
          dayTotal={2}
          industries={[{ name: "电池", count: 1 }, { name: "白酒", count: 1 }]}
          activeMoreCount={0}
          hasActiveFilters
          autoRefreshSec={0}
          autoRefreshAnytime={false}
          autoRefreshStatus="已关闭"
          showLogBar={false}
          onChangeFilters={vi.fn()}
          onResetFilters={vi.fn()}
          onApplyPreset={vi.fn()}
          onSavePreset={vi.fn()}
          onDeletePreset={vi.fn()}
          onOpenMoreFilters={vi.fn()}
          onOpenSectorHeat={vi.fn()}
          onChangeAutoRefreshSec={vi.fn()}
          onToggleAutoRefreshAnytime={vi.fn()}
          onExport={vi.fn()}
          onToggleLogBar={vi.fn()}
          onCloseMobile={vi.fn()}
        />
        <Ladder
          rows={[risingRow, pullbackRow]}
          filtered={[pullbackRow, risingRow]}
          viewMode="cards"
          rule={DEFAULT_HIGHLIGHT}
          selectedCode={null}
          refreshing={false}
          recentUptrend
          onRefresh={vi.fn()}
          onReset={vi.fn()}
          onSelect={vi.fn()}
          onContextStock={vi.fn()}
        />
      </>,
    )

    // 顶栏精简为 4 个一级板块：连涨 / 涨停 / 策略 / 自选池（昨涨今红已融入策略）
    expect(screen.queryByRole("button", { name: "昨涨今红" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /策略/ }))
    expect(onPageChange).toHaveBeenCalledWith("strategy")

    // 侧栏显示「自定义模板」、全市场 KPI 与「今日平/跌」梯队
    expect(screen.getByText("自定义模板")).toBeTruthy()
    expect(screen.getByText("全市场")).toBeTruthy()
    expect(screen.getByText("今日平/跌")).toBeTruthy()

    // 卡片按 5日趋势 / 3日趋势分组，当日回调但5日趋势向上的标的展示 5日 3阳2阴 与「今日回调」
    expect(screen.getByText("5 日趋势")).toBeTruthy()
    expect(screen.getByText("3 日趋势")).toBeTruthy()
    expect(screen.getByText("5日 3阳2阴")).toBeTruthy()
    expect(screen.getByText("今日回调")).toBeTruthy()
  })
})

describe("Strategy board switcher & StockChipCard integration", () => {
  it("switches grouped multi-source strategies in StrategyBar, renders chip telemetry on Ladder cards, and displays CYQ diagnosis card in detail", async () => {
    const onSelectStrategy = vi.fn()
    const onTogglePullback = vi.fn()
    const onToggleAccel = vi.fn()
    const onRefresh = vi.fn()
    const coiledRow: StockRow = {
      股票代码: "000555",
      股票简称: "神州信息",
      连涨天数: "1",
      连续涨跌幅: "6.99%",
      今日涨跌幅: "6.99%",
      现价: "15.00",
      今日换手率: "17.79%",
      散户指数: "-3.88%",
      所属行业: "IT服务Ⅱ",
      筹码样本日: "65",
      筹码获利盘: "97.0%",
      筹码集中度: "6.3%",
      筹码成本: "13.80",
      筹码主峰: "14.43",
      距高点: "-8.48%",
      MA5乖离: "6.01%",
      MA20乖离: "8.74%",
      均线多头: "2",
      阳阴量比: "1.36",
      近5日涨幅: "9.65%",
      近5日均换手: "19.39%",
    }

    render(
      <>
        <StrategyBar
          activeId="chip-coiled-breakout"
          counts={{
            "chip-coiled-breakout": 12,
            "vacuum-steady-climb": 5,
            "recent-uptrend-pullback": 48,
            "steady-small-yang": 9,
            "jjzt-open-red": 18,
            "zt-strong-first-board": 14,
            "low-buy-accumulation": 22,
          }}
          sourceTotals={{ lxsz: 5300, zt: 64, jjzt: 18 }}
          hasChipMetrics
          maxSampleDays={65}
          uptrendWithPullback={false}
          includeBreakoutAccel={false}
          refreshing={false}
          onSelect={onSelectStrategy}
          onTogglePullback={onTogglePullback}
          onToggleAccel={onToggleAccel}
          onRefresh={onRefresh}
        />
        <Ladder
          rows={[coiledRow]}
          filtered={[coiledRow]}
          viewMode="cards"
          rule={DEFAULT_HIGHLIGHT}
          selectedCode={null}
          refreshing={false}
          strategyId="chip-coiled-breakout"
          onRefresh={vi.fn()}
          onReset={vi.fn()}
          onSelect={vi.fn()}
          onContextStock={vi.fn()}
        />
        <StockChipCard code="600519" item={{ 散户指数: "-3.50%" }} />
      </>,
    )

    // 分组策略切换：默认折叠详细规则不挤占移动端视口，点击「规则」按需展开
    expect(screen.getByText("筹码与趋势")).toBeTruthy()
    expect(screen.getByText("短线接力")).toBeTruthy()
    expect(screen.getByText("资金低吸")).toBeTruthy()
    expect(screen.queryByLabelText("当前策略规则明细")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /规则 \(5\)/ }))
    expect(screen.getByLabelText("当前策略规则明细")).toBeTruthy()
    expect(screen.getByText(/获利盘 ≥ 85%/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /规则 \(5\)/ }))
    expect(screen.queryByLabelText("当前策略规则明细")).toBeNull()

    expect(screen.getByRole("tab", { name: /筹码轻·蓄势突破/ })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /\+ 含已加速/ }))
    expect(onToggleAccel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("tab", { name: /昨涨今红·竞价接力/ }))
    expect(onSelectStrategy).toHaveBeenCalledWith("jjzt-open-red")

    // 策略模式卡片展示高契合分组、阶段标签与筹码微指标
    expect(screen.getByText("高契合")).toBeTruthy()
    expect(screen.getByText("箱体上沿·临界蓄势")).toBeTruthy()
    expect(screen.getByText("获利 97%")).toBeTruthy()
    expect(screen.getByText("集中 6.3%")).toBeTruthy()

    // 详情页融合的筹码结构与蓄势诊断卡
    await waitFor(() => {
      expect(screen.getByText("筹码结构与蓄势诊断")).toBeTruthy()
      expect(screen.getByText(/^获利盘\s+\d+\.\d+%$/)).toBeTruthy()
    })
    const overheadBtn = screen.getByRole("button", { name: /上方无套牢/ })
    expect(overheadBtn).toBeTruthy()
    // 点击四维体检胶囊可在移动端直接展开详细数值
    fireEvent.click(overheadBtn)
    expect(screen.getByRole("note").textContent).toContain("获利盘")
    expect(screen.getByText("单峰锁定")).toBeTruthy()
    expect(screen.getByText("上方阻力")).toBeTruthy()
    expect(screen.getByText("下方防守")).toBeTruthy()
  })
})

describe("Frontend UX regression guards", () => {
  it("SettingsModal preserves saved API key when switching Ollama -> DeepSeek preset and prompts before discarding dirty changes", () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    const baseSettings: SettingsView = {
      found: true,
      builtin: true,
      maxPages: 0,
      cachePath: "/tmp/snap.json",
      version: "1.1.2",
      hasDeepseekKey: true,
      deepseekApiKey: "",
      deepseekApiKeyMasked: "sk-a***7890",
      deepseekBaseUrl: "https://api.deepseek.com",
      deepseekModel: "deepseek-chat",
      analysisPrompt: "分析提示词",
      scorePrompt: "评分提示词",
      stockPickPrompt: "选股提示词",
    }

    render(
      <SettingsModal
        open
        settings={baseSettings}
        saving={false}
        initialTab="deepseek"
        update={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        onClose={onClose}
        onSave={onSave}
        onCheckUpdate={vi.fn()}
        onOpenRelease={vi.fn()}
        onInstallUpdate={vi.fn()}
      />,
    )

    // 先点本机 Ollama 再切回 deepseek-chat，不得静默清空已保存的 API Key
    fireEvent.click(screen.getByRole("button", { name: "本机 Ollama" }))
    expect(screen.getByRole("button", { name: "撤销清除" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "deepseek-chat" }))
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect("deepseekApiKey" in onSave.mock.calls[0][0]).toBe(false)

    // 修改配置后点关闭应触发未保存拦截，而不是直接丢失
    fireEvent.change(screen.getByPlaceholderText("https://api.deepseek.com"), {
      target: { value: "https://api.example.com" },
    })
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText(/未保存的配置修改/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "放弃并关闭" }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("Ladder supports clickable table column sorting and clean loading state without empty flash", () => {
    const onSortColumn = vi.fn()
    const row: StockRow = {
      股票代码: "600519",
      股票简称: "贵州茅台",
      连涨天数: "3",
      连续涨跌幅: "6.40%",
      今日涨跌幅: "+2.10%",
      现价: "1530.00",
      今日换手率: "0.90%",
      散户指数: "-6.00%",
      所属行业: "白酒",
    }

    const { rerender } = render(
      <Ladder
        rows={[]}
        filtered={[]}
        viewMode="list"
        rule={DEFAULT_HIGHLIGHT}
        selectedCode={null}
        loading
        refreshing
        onRefresh={vi.fn()}
        onReset={vi.fn()}
        onSelect={vi.fn()}
        onContextStock={vi.fn()}
      />,
    )
    expect(screen.getByText("正在同步最新行情…")).toBeTruthy()
    expect(screen.queryByText("当前榜单暂无数据")).toBeNull()

    rerender(
      <Ladder
        rows={[row]}
        filtered={[row]}
        viewMode="list"
        rule={DEFAULT_HIGHLIGHT}
        selectedCode={null}
        loading={false}
        refreshing={false}
        sortKey="days"
        sortDir="desc"
        onSortColumn={onSortColumn}
        onRefresh={vi.fn()}
        onReset={vi.fn()}
        onSelect={vi.fn()}
        onContextStock={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: /现价/ }))
    expect(onSortColumn).toHaveBeenCalledWith("price")
  })

  it("WatchlistPage scopes batch removal strictly to visible rows and filters target vs stop alerts independently", async () => {
    const onBatchRemove = vi.fn().mockResolvedValue(undefined)
    const entries = [
      {
        code: "600519",
        name: "贵州茅台",
        industry: "白酒",
        addedDate: "2026-10-01",
        addedPrice: 100,
        reason: "达目标测试",
        source: "lxsz",
        group: "核心",
        targetPrice: 110,
        stopPrice: 90,
        createdAt: "2026-10-01T09:30:00Z",
        updatedAt: "2026-10-01T09:30:00Z",
      },
      {
        code: "000001",
        name: "平安银行",
        industry: "银行",
        addedDate: "2026-10-01",
        addedPrice: 20,
        reason: "触止损测试",
        source: "lxsz",
        group: "观察",
        targetPrice: 25,
        stopPrice: 18,
        createdAt: "2026-10-01T09:30:00Z",
        updatedAt: "2026-10-01T09:30:00Z",
      },
    ]
    const quotes = {
      "600519": { code: "600519", name: "贵州茅台", price: 115, changePct: 3.2, quoteAt: "15:00" },
      "000001": { code: "000001", name: "平安银行", price: 17, changePct: -2.1, quoteAt: "15:00" },
    }

    render(
      <WatchlistPage
        items={entries}
        quotes={quotes}
        loaded
        error={null}
        refreshing={false}
        quoteError={null}
        onAdd={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
        onBatchRemove={onBatchRemove}
        onBatchGroup={vi.fn().mockResolvedValue(undefined)}
        onOpen={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={vi.fn()}
        onOpenPage={vi.fn()}
      />,
    )

    // 先全选 2 只，再切到「达目标」仅显示 600519
    fireEvent.click(screen.getByLabelText("选择 贵州茅台 600519"))
    fireEvent.click(screen.getByLabelText("选择 平安银行 000001"))
    fireEvent.click(screen.getByRole("button", { name: "达目标 1" }))
    expect(screen.getByText(/另有 1 只在当前筛选外/)).toBeTruthy()
    expect(screen.queryByText("平安银行")).toBeNull()

    // 批量移除必须只删除当前可见的 600519，绝不能误删筛选外的 000001
    fireEvent.click(screen.getByRole("button", { name: "批量移除" }))
    fireEvent.click(screen.getByRole("button", { name: "确认移除 1 只" }))
    await waitFor(() => {
      expect(onBatchRemove).toHaveBeenCalledWith(["600519"])
    })
  })

  it("MoreFilters avoids applying inverted min > max range and offers 1-click swap", () => {
    const onChange = vi.fn()
    render(
      <MoreFilters
        open
        onClose={vi.fn()}
        filters={{ ...DEFAULT_FILTERS, priceMin: 50, priceMax: null }}
        rule={DEFAULT_HIGHLIGHT}
        matchCount={12}
        totalCount={100}
        onChange={onChange}
        onRuleChange={vi.fn()}
      />,
    )

    expect(screen.getByRole("button", { name: "查看 12 / 100 只结果" })).toBeTruthy()
    fireEvent.change(screen.getByLabelText("自定义最高股价"), { target: { value: "20" } })
    // 50 > 20 倒挂时不得直接提交导致闪空，并展示「互换」按钮
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText(/最低价不能高于最高价/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "互换" }))
    expect(onChange).toHaveBeenCalledWith({ priceRange: "all", priceMin: 20, priceMax: 50 })
  })
})
