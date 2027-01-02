// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AnalyzeFloat, stripStreamingScoreTail } from "./AnalyzeFloat"
import { FeatureErrorBoundary } from "./FeatureErrorBoundary"
import { HistoryBar } from "./HistoryBar"
import { MoreFilters } from "./MoreFilters"
import { SectorHeatModal } from "./SectorHeatModal"
import { SettingsModal } from "./SettingsModal"
import { StockChipCard } from "./StockChipCard"
import { StockDrawer } from "./StockDrawer"
import { StockKlineCard } from "./StockKlineCard"
import { StockPickModal } from "./StockPickModal"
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

  it("WatchlistPage card view renders P&L hero, target/stop gauge, KPI profit filter, and AI quick trigger", () => {
    const onOpen = vi.fn()
    const onAnalyze = vi.fn()
    const entries = [
      {
        code: "600519",
        name: "贵州茅台",
        industry: "白酒",
        addedDate: "2026-10-01",
        addedPrice: 100,
        reason: "趋势突破观察",
        source: "lxsz",
        group: "核心龙头",
        targetPrice: 120,
        stopPrice: 92,
        createdAt: "2026-10-01T09:30:00Z",
        updatedAt: "2026-10-01T09:30:00Z",
      },
      {
        code: "000001",
        name: "平安银行",
        industry: "银行",
        addedDate: "2026-10-02",
        addedPrice: 20,
        reason: "回调低吸",
        source: "lxsz",
        group: "低吸观察",
        createdAt: "2026-10-02T09:30:00Z",
        updatedAt: "2026-10-02T09:30:00Z",
      },
    ]
    const quotes = {
      "600519": {
        code: "600519",
        name: "贵州茅台",
        price: 112,
        changePct: 3.5,
        quoteAt: "15:00",
        riseDays: 3,
        turnover: 2.1,
        volumeRatio: 1.45,
      },
      "000001": {
        code: "000001",
        name: "平安银行",
        price: 18.5,
        changePct: -1.8,
        quoteAt: "15:00",
      },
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
        onOpen={onOpen}
        onAnalyze={onAnalyze}
        onRefresh={vi.fn()}
        onRetry={vi.fn()}
        onOpenPage={vi.fn()}
      />,
    )

    // 切到卡片视图
    fireEvent.click(screen.getByRole("button", { name: "卡片" }))
    expect(screen.getByLabelText("目标与止损价位置")).toBeTruthy()
    expect(screen.getByText("+12.00%")).toBeTruthy()
    expect(screen.getByText("3连涨")).toBeTruthy()

    // KPI「高于成本 1」一键筛选仅保留盈利股
    fireEvent.click(screen.getByRole("button", { name: /高于成本/ }))
    expect(screen.queryByText("平安银行")).toBeNull()
    expect(screen.getByText("贵州茅台")).toBeTruthy()

    // 卡片内一键发起 AI 复盘 & 点击简称打开详情
    fireEvent.click(screen.getByTitle(/DeepSeek 短线复盘/))
    expect(onAnalyze).toHaveBeenCalledWith(entries[0])
    fireEvent.click(screen.getByText("贵州茅台"))
    expect(onOpen).toHaveBeenCalledWith(entries[0])
  })

  it("SettingsModal guards capture-phase Escape even when focus falls on document.body", () => {
    const onClose = vi.fn()
    const outerEsc = vi.fn()
    window.addEventListener("keydown", outerEsc)
    try {
      const baseSettings: SettingsView = {
        found: true,
        builtin: true,
        maxPages: 0,
        cachePath: "/tmp/snap.json",
        version: "1.1.2",
        hasDeepseekKey: false,
        deepseekApiKey: "",
        deepseekApiKeyMasked: "",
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
          onSave={vi.fn().mockResolvedValue(undefined)}
          onCheckUpdate={vi.fn()}
          onOpenRelease={vi.fn()}
          onInstallUpdate={vi.fn()}
        />,
      )
      fireEvent.change(screen.getByPlaceholderText("https://api.deepseek.com"), {
        target: { value: "https://dirty.example.com" },
      })
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      fireEvent.keyDown(window, { key: "Escape" })
      expect(onClose).not.toHaveBeenCalled()
      expect(outerEsc).not.toHaveBeenCalled()
      expect(screen.getByText(/未保存的配置修改/)).toBeTruthy()
    } finally {
      window.removeEventListener("keydown", outerEsc)
    }
  })

  it("WatchlistPage renders load-error state instead of empty-filter placeholder and consumes one-shot alert filter", () => {
    const onRetry = vi.fn()
    const onConsumeAlertFilter = vi.fn()
    const { rerender } = render(
      <WatchlistPage
        items={[]}
        quotes={{}}
        loaded
        error="网络连接失败"
        refreshing={false}
        quoteError={null}
        onAdd={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
        onOpen={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={onRetry}
        onOpenPage={vi.fn()}
      />,
    )
    expect(screen.getByText(/自选池读取失败：网络连接失败/)).toBeTruthy()
    expect(screen.queryByText("没有符合筛选条件的自选")).toBeNull()
    expect(screen.queryByText("还没有自选股票")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <WatchlistPage
        items={[
          {
            code: "600519",
            name: "贵州茅台",
            industry: "白酒",
            addedDate: "2026-10-01",
            addedPrice: 100,
            reason: "测试",
            source: "lxsz",
            group: "",
            targetPrice: 110,
            stopPrice: null,
            createdAt: "2026-10-01T09:30:00Z",
            updatedAt: "2026-10-01T09:30:00Z",
          },
        ]}
        quotes={{ "600519": { code: "600519", name: "贵州茅台", price: 115, changePct: 2, quoteAt: "15:00" } }}
        loaded
        error={null}
        refreshing={false}
        quoteError={null}
        requestedAlertFilter={{ filter: "all", nonce: 1001 }}
        onConsumeAlertFilter={onConsumeAlertFilter}
        onAdd={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
        onOpen={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={onRetry}
        onOpenPage={vi.fn()}
      />,
    )
    expect(onConsumeAlertFilter).toHaveBeenCalledTimes(1)
  })

  it("MoreFilters clears stale inverted RangePair draft on reset", () => {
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
    fireEvent.change(screen.getByLabelText("自定义最高股价"), { target: { value: "20" } })
    expect(screen.getByText(/最低价不能高于最高价/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /重置高级筛选/ }))
    expect(screen.queryByText(/最低价不能高于最高价/)).toBeNull()
  })

  it("Ladder strategy table highlights only one active sort column and sorts profitRatio independently", () => {
    const onSortColumn = vi.fn()
    const row: StockRow = {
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
    }
    const { container } = render(
      <Ladder
        rows={[row]}
        filtered={[row]}
        viewMode="list"
        rule={DEFAULT_HIGHLIGHT}
        selectedCode={null}
        loading={false}
        refreshing={false}
        strategyId="chip-coiled-breakout"
        sortKey="strategyScore"
        sortDir="desc"
        onSortColumn={onSortColumn}
        onRefresh={vi.fn()}
        onReset={vi.fn()}
        onSelect={vi.fn()}
        onContextStock={vi.fn()}
      />,
    )
    const activeHeaders = container.querySelectorAll("th[aria-sort='descending']")
    expect(activeHeaders).toHaveLength(1)
    expect(activeHeaders[0].textContent).toContain("契合")
    fireEvent.click(screen.getByRole("button", { name: /获利盘/ }))
    expect(onSortColumn).toHaveBeenCalledWith("profitRatio")
  })

  it("WatchlistBatchModal deduplicates before slicing 50 and retains overflow codes after batch 1", async () => {
    const { refreshWatchlistQuotes } = await import("../api")
    vi.mocked(refreshWatchlistQuotes).mockImplementation(async (codes) =>
      (codes ?? []).map((code) => ({
        code,
        name: `标的${code}`,
        price: 12.5,
        changePct: 1.2,
        quoteAt: "15:00",
      })),
    )
    const onSubmitBatch = vi.fn().mockImplementation(async (inputs: Array<{ code: string }>) => ({
      added: inputs.length,
      skipped: [],
      view: { items: [], count: inputs.length },
    }))
    const existing = new Set(Array.from({ length: 50 }, (_, i) => `60${String(i).padStart(4, "0")}`))
    const extra5 = Array.from({ length: 5 }, (_, i) => `00${String(i + 1).padStart(4, "0")}`)

    const { rerender } = render(
      <WatchlistBatchModal
        open
        existingCodes={existing}
        onClose={vi.fn()}
        onSubmitBatch={onSubmitBatch}
      />,
    )
    // 前 50 只全已存在 + 后 5 只为新股：必须先去重再切分，不能死锁为 0 只
    fireEvent.change(screen.getByPlaceholderText(/600519/), {
      target: { value: [...existing, ...extra5].join("\n") },
    })
    expect(screen.getByRole("button", { name: "获取行情并导入 5 只" })).toBeTruthy()

    // 粘贴 55 只全为新股：导入首批 50 只后，剩余 5 只必须保留在输入框以便续传
    rerender(
      <WatchlistBatchModal
        open
        existingCodes={new Set()}
        onClose={vi.fn()}
        onSubmitBatch={onSubmitBatch}
      />,
    )
    const all55 = Array.from({ length: 55 }, (_, i) => `30${String(i + 1).padStart(4, "0")}`)
    fireEvent.change(screen.getByPlaceholderText(/600519/), {
      target: { value: all55.join("\n") },
    })
    fireEvent.click(screen.getByRole("button", { name: "获取行情并导入 50 只" }))
    await waitFor(() => {
      expect(onSubmitBatch).toHaveBeenCalledTimes(1)
    })
    expect((screen.getByPlaceholderText(/600519/) as HTMLTextAreaElement).value).toBe(all55.slice(50).join("\n"))
  })

  it("WorkspaceSidebar clears conflicting range bounds on quick chips and preserves custom dailyPctDays on clear/negative edit", () => {
    const onChangeFilters = vi.fn()
    render(
      <WorkspaceSidebar
        open
        board="lxsz"
        snapshot={{ rows: [], updatedAt: null, count: 0, maxDays: 0, quoteAt: null, industries: [] }}
        filters={{
          ...DEFAULT_FILTERS,
          todayPctMin: null,
          todayPctMax: -2,
          retailRange: "all",
          retailMin: 3,
          retailMax: null,
          dailyPctDays: 5,
          dailyPctMin: 2,
          dailyPctMax: null,
        }}
        rule={DEFAULT_HIGHLIGHT}
        customPresets={[]}
        days={[]}
        dayCounts={{}}
        dayTotal={0}
        industries={[]}
        activeMoreCount={0}
        hasActiveFilters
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
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "今日红盘" }))
    expect(onChangeFilters).toHaveBeenCalledWith({ todayPctMin: 0, todayPctMax: null })

    fireEvent.click(screen.getByRole("button", { name: "散户净流出" }))
    expect(onChangeFilters).toHaveBeenCalledWith({ retailRange: "out", retailMin: null, retailMax: null })

    // 清空每日涨幅下限不应抹掉已输入的连续 5 天，且支持负数输入
    const minInput = screen.getByLabelText("每日涨幅下限(%)")
    fireEvent.change(minInput, { target: { value: "" } })
    expect(onChangeFilters).toHaveBeenCalledWith({ dailyPctMin: null })
    fireEvent.change(minInput, { target: { value: "-1.5" } })
    expect(onChangeFilters).toHaveBeenCalledWith({ dailyPctDays: 5, dailyPctMin: -1.5 })
  })

  it("StockPickModal blocks inspect/analyze on mismatched code/name and resolves name-only picks via resolveStockPickWatch", () => {
    const onInspectStock = vi.fn()
    const onAnalyzeStock = vi.fn()
    const rows: StockRow[] = [
      { 股票代码: "000001", 股票简称: "平安银行", 连涨天数: "3", 现价: "12.00" },
      { 股票代码: "600519", 股票简称: "贵州茅台", 连涨天数: "2", 现价: "1520.00" },
    ]
    render(
      <StockPickModal
        open
        loading={false}
        error={null}
        source={{ rows, scene: "lxsz", quoteAt: "2026-12-30 15:00", updatedAt: "2026-12-30 15:00" }}
        result={{
          scene: "lxsz",
          candidateCount: 2,
          summary: "测试综述",
          model: "deepseek-chat",
          quoteAt: "2026-12-30 15:00",
          updatedAt: "2026-12-30 15:00",
          createdAt: "2026-12-30 15:05",
          picks: [
            {
              code: "000001",
              name: "贵州茅台",
              score: 90,
              reason: "错配代码测试",
              risk: "风险",
              watch: "观察",
            },
            {
              code: "",
              name: "贵州茅台",
              score: 86,
              reason: "仅名称命中测试",
              risk: "风险",
              watch: "观察",
            },
          ],
        }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        onSettings={vi.fn()}
        onAddWatch={vi.fn()}
        onInspectStock={onInspectStock}
        onAnalyzeStock={onAnalyzeStock}
      />,
    )
    // 只有第 2 条有效（名称唯一解析为 600519），第 1 条代码/名称错配被拦截，绝不能误分析 000001 平安银行
    const analyzeBtns = screen.getAllByRole("button", { name: "深度复盘" })
    expect(analyzeBtns).toHaveLength(1)
    fireEvent.click(analyzeBtns[0])
    expect(onAnalyzeStock).toHaveBeenCalledWith(expect.objectContaining({ 股票代码: "600519" }), "lxsz")

    const inspectBtns = screen.getAllByTitle("点击查看 K 线与标的详情")
    expect(inspectBtns).toHaveLength(1)
    fireEvent.click(inspectBtns[0])
    expect(onInspectStock).toHaveBeenCalledWith("600519", expect.objectContaining({ 股票代码: "600519" }), "lxsz")
  })

  it("SettingsModal avoids showing up-to-date message when updateError is set and auto-clears confirmDiscard on revert", () => {
    const baseSettings: SettingsView = {
      found: true,
      builtin: true,
      maxPages: 0,
      cachePath: "/tmp/snap.json",
      version: "1.1.2",
      hasDeepseekKey: false,
      deepseekApiKey: "",
      deepseekApiKeyMasked: "",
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
        initialTab="about"
        update={null}
        updateChecking={false}
        updateInstalling={false}
        updateError="网络超时"
        onClose={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCheckUpdate={vi.fn()}
        onOpenRelease={vi.fn()}
        onInstallUpdate={vi.fn()}
      />,
    )
    expect(screen.queryByText("当前已是最新稳定版本")).toBeNull()
    expect(screen.getByText("版本检测未完成")).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toContain("网络超时")

    // 切到 DeepSeek 改脏触发放弃提示，再改回原值应自动消掉放弃提示
    fireEvent.click(screen.getByRole("tab", { name: /DeepSeek/ }))
    const urlInput = screen.getByPlaceholderText("https://api.deepseek.com")
    fireEvent.change(urlInput, { target: { value: "https://temp.example.com" } })
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.getByText(/未保存的配置修改/)).toBeTruthy()
    fireEvent.change(urlInput, { target: { value: "https://api.deepseek.com" } })
    expect(screen.queryByText(/未保存的配置修改/)).toBeNull()
  })

  it("SectorHeatModal preserves true sector rank during search and matches leaderCode case-insensitively", () => {
    const rows: StockRow[] = [
      { 股票代码: "600001", 股票简称: "芯片甲", 所属行业: "半导体", 连涨天数: "5", 连续涨跌幅: "30%", 今日涨跌幅: "8%" },
      { 股票代码: "600002", 股票简称: "芯片乙", 所属行业: "半导体", 连涨天数: "4", 连续涨跌幅: "22%", 今日涨跌幅: "6%" },
      { 股票代码: "SH601398", 股票简称: "银行甲", 所属行业: "银行", 连涨天数: "2", 连续涨跌幅: "5%", 今日涨跌幅: "2%" },
    ]
    render(
      <SectorHeatModal
        open
        rows={rows}
        rule={DEFAULT_HIGHLIGHT}
        board="lxsz"
        activeIndustry="all"
        onSelectIndustry={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText("搜索板块或领涨龙头"), { target: { value: "sh601398" } })
    expect(screen.getByText("银行")).toBeTruthy()
    // 搜索命中第 2 名板块时，排名徽章仍保持真实的 02 而非重置成 01
    expect(screen.getByText("02")).toBeTruthy()
    expect(screen.queryByText("01")).toBeNull()
  })

  it("FeatureErrorBoundary recovers automatically when resetKey changes", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      function MaybeThrow({ bad }: { bad: boolean }) {
        if (bad) throw new Error("标的渲染崩溃")
        return <div>正常内容</div>
      }
      const { rerender } = render(
        <FeatureErrorBoundary label="标的详情" resetKey="000001">
          <MaybeThrow bad />
        </FeatureErrorBoundary>,
      )
      expect(screen.getByText("标的详情加载失败")).toBeTruthy()
      rerender(
        <FeatureErrorBoundary label="标的详情" resetKey="600519">
          <MaybeThrow bad={false} />
        </FeatureErrorBoundary>,
      )
      expect(screen.getByText("正常内容")).toBeTruthy()
    } finally {
      spy.mockRestore()
    }
  })

  it("StockDrawer supports mobile left/right stock switching, swipe-down close, and ignores K-line horizontal scrubbing", async () => {
    window.localStorage.removeItem("gp.kline.span")
    const origMatchMedia = window.matchMedia
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width: 720px"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })
    try {
      const onClose = vi.fn()
      const onPrev = vi.fn()
      const onNext = vi.fn()
      const row: StockRow = {
        股票代码: "600519",
        股票简称: "贵州茅台",
        连涨天数: "3",
        连续涨跌幅: "6.40%",
        今日涨跌幅: "+2.10%",
        现价: "1530.00",
        所属行业: "白酒",
      }
      render(
        <StockDrawer
          item={row}
          rule={DEFAULT_HIGHLIGHT}
          inline={false}
          onClose={onClose}
          onPrev={onPrev}
          onNext={onNext}
          onAnalyze={vi.fn()}
        />,
      )
      await waitFor(() => {
        expect(screen.getByText(/近 45 日 K 线走势/)).toBeTruthy()
      })
      const drawer = screen.getByRole("dialog", { name: "贵州茅台 标的详情" })

      // 1. 在 K 线区域内横滑不得误触发切股
      const klineWrap = screen.getByLabelText(/交互式 K 线图/)
      fireEvent.touchStart(klineWrap, { touches: [{ clientX: 240, clientY: 200 }] })
      fireEvent.touchMove(klineWrap, { touches: [{ clientX: 110, clientY: 202 }] })
      fireEvent.touchEnd(klineWrap, { changedTouches: [{ clientX: 110, clientY: 202 }] })
      expect(onNext).not.toHaveBeenCalled()

      // 2. 在抽屉标题区左滑切换下一只、右滑切换上一只
      fireEvent.touchStart(drawer, { touches: [{ clientX: 260, clientY: 120 }] })
      fireEvent.touchMove(drawer, { touches: [{ clientX: 150, clientY: 122 }] })
      fireEvent.touchEnd(drawer, { changedTouches: [{ clientX: 150, clientY: 122 }] })
      expect(onNext).toHaveBeenCalledTimes(1)

      fireEvent.touchStart(drawer, { touches: [{ clientX: 100, clientY: 120 }] })
      fireEvent.touchMove(drawer, { touches: [{ clientX: 210, clientY: 122 }] })
      fireEvent.touchEnd(drawer, { changedTouches: [{ clientX: 210, clientY: 122 }] })
      expect(onPrev).toHaveBeenCalledTimes(1)

      // 3. 在 K 线图上双指张开放大（45日 -> 20日）
      const pinchStart = new Event("touchstart", { bubbles: true, cancelable: true })
      Object.defineProperty(pinchStart, "touches", {
        value: [
          { clientX: 100, clientY: 180 },
          { clientX: 160, clientY: 180 },
        ],
      })
      const pinchSpread = new Event("touchmove", { bubbles: true, cancelable: true })
      Object.defineProperty(pinchSpread, "touches", {
        value: [
          { clientX: 60, clientY: 180 },
          { clientX: 200, clientY: 180 },
        ],
      })
      const pinchEnd = new Event("touchend", { bubbles: true, cancelable: true })
      Object.defineProperty(pinchEnd, "touches", { value: [] })
      klineWrap.dispatchEvent(pinchStart)
      klineWrap.dispatchEvent(pinchSpread)
      klineWrap.dispatchEvent(pinchEnd)
      await waitFor(() => {
        expect(screen.getByText(/近 20 日 K 线走势/)).toBeTruthy()
      })

      // 4. 从顶部向下滑关闭抽屉
      fireEvent.touchStart(drawer, { touches: [{ clientX: 160, clientY: 60 }] })
      fireEvent.touchMove(drawer, { touches: [{ clientX: 162, clientY: 200 }] })
      fireEvent.touchEnd(drawer, { changedTouches: [{ clientX: 162, clientY: 200 }] })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, "matchMedia", { configurable: true, value: origMatchMedia })
    }
  })

  it("Ladder supports collapsible tier headers and auto-expands when selectedCode jumps into a collapsed tier", () => {
    const row3: StockRow = {
      股票代码: "600519",
      股票简称: "贵州茅台",
      连涨天数: "3",
      连续涨跌幅: "+8.20%",
      今日涨跌幅: "+2.40%",
      现价: "1520.00",
      所属行业: "白酒",
    }
    const row1: StockRow = {
      股票代码: "000001",
      股票简称: "平安银行",
      连涨天数: "1",
      连续涨跌幅: "+1.50%",
      今日涨跌幅: "+1.50%",
      现价: "11.20",
      所属行业: "银行",
    }

    const { rerender } = render(
      <Ladder
        rows={[row3, row1]}
        filtered={[row3, row1]}
        viewMode="cards"
        rule={DEFAULT_HIGHLIGHT}
        selectedCode={null}
        refreshing={false}
        onRefresh={vi.fn()}
        onReset={vi.fn()}
        onSelect={vi.fn()}
        onContextStock={vi.fn()}
      />,
    )

    const toggle3 = screen.getByRole("button", { name: /3 天/ })
    expect(toggle3.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByText("贵州茅台")).toBeTruthy()

    // 折叠 3 天梯队后卡片隐藏，但 1 天梯队仍可见
    fireEvent.click(toggle3)
    expect(toggle3.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByText("贵州茅台")).toBeNull()
    expect(screen.getByText("平安银行")).toBeTruthy()

    // 外部跳转选中已折叠梯队内的 600519 时自动展开
    rerender(
      <Ladder
        rows={[row3, row1]}
        filtered={[row3, row1]}
        viewMode="cards"
        rule={DEFAULT_HIGHLIGHT}
        selectedCode="600519"
        refreshing={false}
        onRefresh={vi.fn()}
        onReset={vi.fn()}
        onSelect={vi.fn()}
        onContextStock={vi.fn()}
      />,
    )
    expect(screen.getByText("贵州茅台")).toBeTruthy()
  })

  it("WatchlistPage supports card-view select-all and clickable quote refresh fallback", () => {
    window.localStorage.setItem(
      "gp.watch.prefs.v1",
      JSON.stringify({ view: "cards", order: ["code", "name"], hidden: [] }),
    )
    try {
      const onRefresh = vi.fn()
      render(
        <WatchlistPage
          items={[
            {
              code: "600519",
              name: "贵州茅台",
              industry: "白酒",
              addedDate: "2026-10-01",
              addedPrice: 100,
              reason: "观察",
              source: "lxsz",
              createdAt: "2026-10-01",
              updatedAt: "2026-10-01",
            },
          ]}
          quotes={{}}
          loaded
          error={null}
          refreshing={false}
          quoteError={null}
          onAdd={vi.fn()}
          onEdit={vi.fn()}
          onRemove={vi.fn()}
          onBatchRemove={vi.fn().mockResolvedValue(undefined)}
          onBatchGroup={vi.fn().mockResolvedValue(undefined)}
          onOpen={vi.fn()}
          onRefresh={onRefresh}
          onRetry={vi.fn()}
          onOpenPage={vi.fn()}
        />,
      )

      // 卡片模式下可直接全选当前并弹出悬浮批量条
      fireEvent.click(screen.getByRole("button", { name: "全选当前" }))
      expect(screen.getByText("当前已选 1 只")).toBeTruthy()

      // 无行情时的提示文案可直接点击触发刷新
      fireEvent.click(screen.getByRole("button", { name: "点击刷新行情同步实时现价与量比" }))
      expect(onRefresh).toHaveBeenCalledTimes(1)
    } finally {
      window.localStorage.removeItem("gp.watch.prefs.v1")
    }
  })

  it("AnalyzeFloat toggles wide-reading mode on desktop and StockDrawer exposes quick-jump nav", async () => {
    const row: StockRow = {
      股票代码: "600519",
      股票简称: "贵州茅台",
      连涨天数: "3",
      连续涨跌幅: "+6.40%",
      今日涨跌幅: "+2.10%",
      现价: "1530.00",
      所属行业: "白酒",
    }
    render(
      <>
        <StockDrawer item={row} rule={DEFAULT_HIGHLIGHT} inline onClose={vi.fn()} />
        <AnalyzeFloat
          open
          loading={false}
          error={null}
          result={{ code: "600519", name: "贵州茅台", analysis: "## 结论\n短线走强", score: 82, scoreLabel: "强势", scoreReason: "量价配合", model: "deepseek-chat" }}
          title="贵州茅台 600519"
          board="lxsz"
          onClose={vi.fn()}
          onRetry={vi.fn()}
        />
      </>,
    )

    expect(screen.getByRole("navigation", { name: "详情分区跳转" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "图表筹码" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "股东股性" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "动能资金" })).toBeTruthy()

    const wideBtn = screen.getByRole("button", { name: "宽屏" })
    fireEvent.click(wideBtn)
    expect(screen.getByRole("button", { name: "标准" }).getAttribute("aria-pressed")).toBe("true")
  })
})
