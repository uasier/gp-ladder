import { describe, expect, it } from "vitest"
import {
  buildBackupPayload,
  chunkWatchInputs,
  detectNewWatchAlerts,
  formatAlertToastMessage,
  parseBackupPayload,
  promptsToSettingsPatch,
} from "./backup"
import type { SettingsView } from "./types"
import type { WatchEntry, WatchQuote } from "./watchlist"

const sampleEntry: WatchEntry = {
  code: "600519",
  name: "贵州茅台",
  industry: "白酒",
  addedDate: "2026-12-01",
  addedPrice: 1500,
  reason: "核心龙头",
  source: "lxsz",
  group: "核心龙头",
  targetPrice: 1600,
  stopPrice: 1420,
  createdAt: "2026-12-01T09:30:00Z",
  updatedAt: "2026-12-01T09:30:00Z",
}

const sampleSettings: SettingsView = {
  found: true,
  builtin: true,
  maxPages: 0,
  cachePath: "/tmp/snap.json",
  version: "0.3.2",
  hasDeepseekKey: true,
  deepseekApiKey: "sk-SECRET-MUST-NOT-LEAK",
  deepseekApiKeyMasked: "sk-S***LEAK",
  deepseekBaseUrl: "https://api.deepseek.com",
  deepseekModel: "deepseek-chat",
  analysisPrompt: "自定义连涨提示词",
  scorePrompt: "自定义评分提示词",
  ztAnalysisPrompt: "自定义涨停提示词",
  ztScorePrompt: undefined,
  jjztAnalysisPrompt: undefined,
  jjztScorePrompt: undefined,
  stockPickPrompt: "自定义选股提示词",
}

describe("backup payload build & parse", () => {
  it("exports full config losslessly while NEVER containing API keys", () => {
    const payload = buildBackupPayload({
      watchlist: [sampleEntry],
      customPresets: [
        { id: "c1", name: "我的低吸", filters: { minDays: 2, excludeSt: true } },
        { id: "b1", name: "内置忽略", builtin: true, filters: {} },
      ],
      settings: sampleSettings,
    })
    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain("sk-SECRET")
    expect(serialized).not.toContain("deepseekApiKey")

    const restored = parseBackupPayload(serialized)
    expect(restored.watchlist).toHaveLength(1)
    expect(restored.watchlist[0]).toMatchObject({
      code: "600519",
      addedPrice: 1500,
      group: "核心龙头",
      targetPrice: 1600,
      stopPrice: 1420,
    })
    expect(restored.customPresets).toHaveLength(1)
    expect(restored.customPresets[0].name).toBe("我的低吸")
    const patch = promptsToSettingsPatch(restored.prompts)
    expect(patch?.analysisPrompt).toBe("自定义连涨提示词")
    expect(patch?.ztAnalysisPrompt).toBe("自定义涨停提示词")
    expect("deepseekApiKey" in (patch ?? {})).toBe(false)
  })

  it("rejects malformed or foreign JSON backups", () => {
    expect(() => parseBackupPayload("not json")).toThrow(/JSON/)
    expect(() => parseBackupPayload('{"format":"other","version":1}')).toThrow(/gp-ladder-backup/)
    expect(() => parseBackupPayload('{"format":"gp-ladder-backup","version":99}')).toThrow(/版本/)
  })

  it("sanitizes malformed customPresets and aiPickHistory to prevent runtime crashes", () => {
    const raw = JSON.stringify({
      format: "gp-ladder-backup",
      version: 1,
      exportedAt: "2026-12-29T00:00:00Z",
      watchlist: [],
      customPresets: [
        {
          id: "p1",
          name: "畸形方案",
          filters: { keyword: 123, todayPctMin: "bad", minDays: 3, excludeSt: true },
          rule: { retailMax: -2, todayTurnoverMax: "bad", avgPctMin: 2 },
        },
        {
          id: "p2",
          name: "畸形方案",
          filters: { minDays: 5 },
        },
      ],
      prompts: {},
      aiPickHistory: [
        {
          id: "bad-only-nulls",
          result: { scene: "lxsz", picks: [null, "oops"] },
        },
        {
          id: "mixed-valid",
          result: {
            scene: "zt",
            candidateCount: 10,
            picks: [null, { code: "000001.SZ", name: "平安银行", score: 88, reason: "强", risk: "高", watch: "量" }],
          },
        },
      ],
    })
    const parsed = parseBackupPayload(raw)
    expect(parsed.customPresets).toHaveLength(1)
    expect("keyword" in parsed.customPresets[0].filters).toBe(false)
    expect(parsed.customPresets[0].filters.minDays).toBe(3)
    expect(parsed.customPresets[0].filters.todayPctMin).toBeNull()
    expect(parsed.customPresets[0].rule).toBeUndefined()
    expect(parsed.aiPickHistory).toHaveLength(1)
    expect(parsed.aiPickHistory?.[0].id).toBe("mixed-valid")
    expect(parsed.aiPickHistory?.[0].result.picks).toHaveLength(1)
    expect(parsed.aiPickHistory?.[0].result.picks[0].code).toBe("000001")
  })

  it("normalizes empty watchlist reason and invalid stopPrice >= targetPrice", () => {
    const raw = JSON.stringify({
      format: "gp-ladder-backup",
      version: 1,
      exportedAt: "2026-12-29T00:00:00Z",
      watchlist: [
        {
          code: "600519",
          name: "贵州茅台",
          addedDate: "2026-12-01",
          addedPrice: 1500,
          reason: "   ",
          targetPrice: 1600,
          stopPrice: 1650,
        },
      ],
      customPresets: [],
      prompts: {},
    })
    const parsed = parseBackupPayload(raw)
    expect(parsed.watchlist).toHaveLength(1)
    expect(parsed.watchlist[0].reason).toBe("备份恢复")
    expect(parsed.watchlist[0].targetPrice).toBe(1600)
    expect(parsed.watchlist[0].stopPrice).toBeNull()
  })

  it("chunks large watchlists into batches of 50", () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      code: `60${String(i).padStart(4, "0")}`,
      name: `股${i}`,
      industry: "",
      addedDate: "2026-12-01",
      addedPrice: 10,
      reason: "",
      source: "manual" as const,
    }))
    const chunks = chunkWatchInputs(items)
    expect(chunks.map((c) => c.length)).toEqual([50, 50, 20])
  })

  it("does not emit empty patches for null optional zt/jjzt prompts and enforces date/industry bounds", () => {
    const emptyOptionalPatch = promptsToSettingsPatch({
      ztAnalysisPrompt: null,
      ztScorePrompt: null,
      jjztAnalysisPrompt: null,
      jjztScorePrompt: null,
    })
    expect(emptyOptionalPatch).toBeNull()

    const longInd = "A".repeat(38)
    const raw = JSON.stringify({
      format: "gp-ladder-backup",
      version: 1,
      exportedAt: "2026-12-29T00:00:00Z",
      watchlist: [
        {
          code: "600519",
          name: "贵州茅台",
          industry: longInd,
          addedDate: "2026-12-01",
          addedPrice: 1500,
          reason: "第一行\r\n第二行",
        },
        {
          code: "000001",
          name: "未来日期",
          addedDate: "2099-12-31",
          addedPrice: 10,
          reason: "非法",
        },
        {
          code: "000002",
          name: "过早日期",
          addedDate: "1985-01-01",
          addedPrice: 10,
          reason: "非法",
        },
      ],
      customPresets: [],
      prompts: {},
    })
    const parsed = parseBackupPayload(raw)
    expect(parsed.watchlist).toHaveLength(1)
    expect(parsed.watchlist[0].industry).toBe(longInd)
    expect(parsed.watchlist[0].reason).toBe("第一行\n第二行")
  })
})

describe("detectNewWatchAlerts", () => {
  it("ignores non-positive target/stop prices instead of firing false alerts", () => {
    const zeroAlertEntry: WatchEntry = {
      ...sampleEntry,
      targetPrice: 0,
      stopPrice: 0,
    }
    const notified = new Set<string>()
    const q: Record<string, WatchQuote> = {
      "600519": { code: "600519", name: "贵州茅台", price: 1500, changePct: 1, quoteAt: "2026-12-28 10:00:00" },
    }
    expect(detectNewWatchAlerts([zeroAlertEntry], q, notified)).toHaveLength(0)
  })
  it("alerts once on first breach, deduplicates repeats, and resets when price pulls back", () => {
    const notified = new Set<string>()
    const hitQuote: Record<string, WatchQuote> = {
      "600519": { code: "600519", name: "贵州茅台", price: 1612.5, changePct: 3.2, quoteAt: "2026-12-28 10:00:00" },
    }
    const first = detectNewWatchAlerts([sampleEntry], hitQuote, notified)
    expect(first).toHaveLength(1)
    expect(first[0].status).toBe("hit-target")
    expect(formatAlertToastMessage(first)).toContain("目标价 ¥1600.00")

    // Second poll while still above target should NOT re-alert
    expect(detectNewWatchAlerts([sampleEntry], hitQuote, notified)).toHaveLength(0)

    // Pull back inside normal range clears state
    const normalQuote: Record<string, WatchQuote> = {
      "600519": { code: "600519", name: "贵州茅台", price: 1520, changePct: 0.5, quoteAt: "2026-12-28 10:05:00" },
    }
    expect(detectNewWatchAlerts([sampleEntry], normalQuote, notified)).toHaveLength(0)

    // Dropping below stop triggers stop alert
    const stopQuote: Record<string, WatchQuote> = {
      "600519": { code: "600519", name: "贵州茅台", price: 1410, changePct: -5.1, quoteAt: "2026-12-28 10:15:00" },
    }
    const stopAlerts = detectNewWatchAlerts([sampleEntry], stopQuote, notified)
    expect(stopAlerts).toHaveLength(1)
    expect(stopAlerts[0].status).toBe("hit-stop")
    expect(formatAlertToastMessage(stopAlerts)).toContain("止损价 ¥1420.00")
  })
})
