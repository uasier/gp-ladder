import { beforeEach, describe, expect, it } from "vitest"
import {
  BUILTIN_FILTER_PRESETS,
  FILTER_PRESETS_KEY,
  applyPresetToFilters,
  buildPresetFromState,
  loadCustomPresets,
  matchesPreset,
  saveCustomPresets,
} from "./filterPresets"
import { DEFAULT_FILTERS, DEFAULT_HIGHLIGHT, ZT_FILTERS } from "./types"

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

describe("filterPresets", () => {
  beforeEach(() => {
    installMemoryStorage()
  })

  it("applies built-in presets while preserving keyword, sort and viewMode", () => {
    const preset = BUILTIN_FILTER_PRESETS[0]
    const current = { ...DEFAULT_FILTERS, keyword: "芯片", sort: "todayPct" as const, viewMode: "list" as const }
    const applied = applyPresetToFilters(preset, current, ZT_FILTERS)
    expect(applied.keyword).toBe("芯片")
    expect(applied.sort).toBe("todayPct")
    expect(applied.viewMode).toBe("list")
    expect(applied.onlyHighlight).toBe(true)
    expect(applied.retailRange).toBe("out")
    expect(matchesPreset(preset, applied, DEFAULT_HIGHLIGHT)).toBe(true)
    // 在预设基础上再叠加上额外行业条件时，预设芯片应自动取消高亮
    expect(matchesPreset(preset, { ...applied, industry: "银行" }, DEFAULT_HIGHLIGHT)).toBe(false)
  })

  it("saves, reloads and sanitizes custom presets", () => {
    const custom = buildPresetFromState(
      "  我的打板策略  ",
      {
        ...DEFAULT_FILTERS,
        minDays: 3,
        nearDayHigh: true,
        dailyPctDays: 3,
        dailyPctMin: 1,
        dailyPctMax: 5,
        keyword: "ignored",
      },
      { retailMax: -1, todayTurnoverMax: 10, avgPctMin: 5 },
      "custom-1",
    )
    expect(custom.name).toBe("我的打板策略")
    expect("keyword" in custom.filters).toBe(false)

    saveCustomPresets([custom, ...BUILTIN_FILTER_PRESETS])
    const loaded = loadCustomPresets()
    expect(loaded).toHaveLength(1)
    expect(loaded[0].id).toBe("custom-1")
    expect(loaded[0].filters.minDays).toBe(3)
    expect(loaded[0].filters.dailyPctDays).toBe(3)
    expect(loaded[0].filters.dailyPctMin).toBe(1)
    expect(loaded[0].filters.dailyPctMax).toBe(5)
    expect(loaded[0].rule?.avgPctMin).toBe(5)

    localStorage.setItem(FILTER_PRESETS_KEY, "{bad json")
    expect(loadCustomPresets()).toEqual([])
  })

  it("uses CLEAR_FILTERS baseline for partial presets and returns truncated max-24 array on save", () => {
    const partial = { id: "legacy-1", name: "老模板", filters: { minDays: 2 } }
    const applied = applyPresetToFilters(partial, { ...DEFAULT_FILTERS, keyword: "算力" })
    expect(applied.minDays).toBe(2)
    expect(applied.onlyHighlight).toBe(false)
    expect(applied.dailyPctDays).toBeNull()
    expect(applied.keyword).toBe("算力")

    const many = Array.from({ length: 30 }, (_, i) => ({
      id: `p-${i}`,
      name: `方案${i}`,
      filters: { minDays: 1 },
    }))
    const saved = saveCustomPresets(many)
    expect(saved).toHaveLength(24)
    expect(loadCustomPresets()).toHaveLength(24)
  })
})
