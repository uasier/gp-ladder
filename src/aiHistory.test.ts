import { beforeEach, describe, expect, it } from "vitest"
import {
  appendAnalyzeHistory,
  appendPickHistory,
  clearAnalyzeHistory,
  clearPickHistory,
  deleteAnalyzeHistory,
  deletePickHistory,
  extractAnalysisExcerpt,
  latestAnalyzeByCode,
  loadAnalyzeHistory,
  loadPickHistory,
  scoreDeltaForRecord,
} from "./aiHistory"

function installMemoryStorage() {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, val: string) => {
      map.set(key, val)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
}

describe("aiHistory", () => {
  beforeEach(() => {
    installMemoryStorage()
  })

  it("stores analyze records, computes per-stock score deltas and deletes/clears cleanly", () => {
    appendAnalyzeHistory({
      code: "600519",
      name: "贵州茅台",
      scene: "lxsz",
      createdAt: "2026-10-18T10:00:00Z",
      result: {
        code: "600519",
        name: "贵州茅台",
        analysis: "## 总结\n趋势稳健向上，量能配合良好。",
        score: 72,
        scoreLabel: "偏强",
        scoreReason: "缩量上行",
        model: "deepseek-chat",
      },
    })
    const records = appendAnalyzeHistory({
      code: "600519",
      name: "贵州茅台",
      scene: "lxsz",
      createdAt: "2026-10-19T10:00:00Z",
      result: {
        code: "600519",
        name: "贵州茅台",
        analysis: "放量突破前高",
        score: 80,
        scoreLabel: "强势",
        scoreReason: "放量突破",
        model: "deepseek-chat",
      },
    })

    expect(records).toHaveLength(2)
    expect(scoreDeltaForRecord(records, records[0])).toBe(8)
    expect(scoreDeltaForRecord(records, records[1])).toBeNull()

    const latest = latestAnalyzeByCode(records)
    expect(latest.get("600519")?.score).toBe(80)
    expect(extractAnalysisExcerpt("## 结论\n- **主力吸筹明显**，回踩不破均线。")).toContain("主力吸筹明显")

    const afterDel = deleteAnalyzeHistory(records[0].id)
    expect(afterDel).toHaveLength(1)
    expect(loadAnalyzeHistory()).toHaveLength(1)

    expect(clearAnalyzeHistory()).toEqual([])
    expect(loadAnalyzeHistory()).toEqual([])
  })

  it("stores and removes stock pick archives", () => {
    const added = appendPickHistory({
      scene: "zt",
      candidateCount: 20,
      model: "deepseek-chat",
      quoteAt: "2026-10-19 14:30:00",
      updatedAt: "2026-10-19 14:30:00",
      createdAt: "2026-10-19T14:30:00Z",
      summary: "聚焦算力核心龙头",
      picks: [{ code: "300750", name: "宁德时代", score: 86, reason: "放量领涨", risk: "高位分歧", watch: "观察分时承接" }],
    })
    expect(added).toHaveLength(1)
    expect(loadPickHistory()[0].result.picks[0].code).toBe("300750")

    expect(deletePickHistory(added[0].id)).toEqual([])
    appendPickHistory(added[0].result)
    expect(clearPickHistory()).toEqual([])
  })

  it("sorts merged history by numeric timestamp across ISO-Z and bare Shanghai strings", async () => {
    const { mergeAnalyzeHistory, mergePickHistory } = await import("./aiHistory")
    const mergedAnalyze = mergeAnalyzeHistory([
      {
        id: "old-iso",
        code: "000001",
        name: "旧ISO",
        scene: "lxsz",
        score: 70,
        scoreLabel: "良",
        scoreReason: "",
        analysis: "old",
        model: "m",
        createdAt: "2026-10-19T01:00:00.000Z", // 09:00 CST
      },
      {
        id: "new-bare",
        code: "000002",
        name: "新上海时间",
        scene: "lxsz",
        score: 80,
        scoreLabel: "优",
        scoreReason: "",
        analysis: "new",
        model: "m",
        createdAt: "2026-10-19 10:00:00", // 10:00 CST (newer despite ' ' < 'T')
      },
    ])
    expect(mergedAnalyze.map((r) => r.id)).toEqual(["new-bare", "old-iso"])

    const mergedPick = mergePickHistory([
      {
        id: "pick-old",
        createdAt: "2026-10-19T01:00:00.000Z",
        result: {
          scene: "zt",
          candidateCount: 5,
          model: "m",
          quoteAt: null,
          updatedAt: null,
          createdAt: "2026-10-19T01:00:00.000Z",
          summary: "old",
          picks: [{ code: "000001", name: "甲", score: 70, reason: "a", risk: "b", watch: "c" }],
        },
      },
      {
        id: "pick-new",
        createdAt: "2026-10-19 10:00:00",
        result: {
          scene: "zt",
          candidateCount: 5,
          model: "m",
          quoteAt: null,
          updatedAt: null,
          createdAt: "2026-10-19 10:00:00",
          summary: "new",
          picks: [{ code: "000002", name: "乙", score: 80, reason: "a", risk: "b", watch: "c" }],
        },
      },
    ])
    expect(mergedPick.map((r) => r.id)).toEqual(["pick-new", "pick-old"])
  })
})
