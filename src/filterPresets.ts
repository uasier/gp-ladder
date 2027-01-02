import { readStorage, writeStorage } from "./storage"
import {
  CLEAR_FILTERS,
  DEFAULT_HIGHLIGHT,
  type FilterState,
  type HighlightRule,
} from "./types"

export const FILTER_PRESETS_KEY = "gp_filter_presets_v1"
const MAX_CUSTOM_PRESETS = 24
const PRESET_NAME_MAX = 24

export type FilterPreset = {
  id: string
  name: string
  description?: string
  builtin?: boolean
  filters: Partial<FilterState>
  rule?: HighlightRule
}

export const BUILTIN_FILTER_PRESETS: FilterPreset[] = [
  {
    id: "builtin-accumulate",
    name: "低吸吸筹",
    description: "非ST · 仅精选 · 散户净流出 · 换手可控",
    builtin: true,
    filters: {
      excludeSt: true,
      onlyHighlight: true,
      retailRange: "out",
      turnoverRange: "0-5",
      todayPctMin: null,
      todayPctMax: null,
      dailyPctDays: null,
      dailyPctMin: null,
      dailyPctMax: null,
      recentUptrend: false,
      uptrendWithPullback: false,
      nearDayHigh: false,
      minDays: 0,
      exactDay: null,
    },
    rule: { ...DEFAULT_HIGHLIGHT },
  },
  {
    id: "builtin-momentum",
    name: "强势主升",
    description: "非ST · 今日红盘 · 日均涨幅≥5% · 量比≥1.5",
    builtin: true,
    filters: {
      excludeSt: true,
      onlyHighlight: false,
      todayPctMin: 0,
      todayPctMax: null,
      dailyPctDays: null,
      dailyPctMin: null,
      dailyPctMax: null,
      recentUptrend: false,
      uptrendWithPullback: false,
      pctRange: "5-10",
      volumeRatioMin: 1.5,
      volumeRatioMax: null,
      retailRange: "all",
      nearDayHigh: false,
      minDays: 0,
      exactDay: null,
    },
  },
  {
    id: "builtin-high-tier",
    name: "高标强势",
    description: "非ST · 连涨/连板≥3天 · 现价近最高",
    builtin: true,
    filters: {
      excludeSt: true,
      onlyHighlight: false,
      minDays: 3,
      exactDay: null,
      nearDayHigh: true,
      todayPctMin: 0,
      todayPctMax: null,
      dailyPctDays: null,
      dailyPctMin: null,
      dailyPctMax: null,
      recentUptrend: false,
      uptrendWithPullback: false,
    },
  },
  {
    id: "builtin-low-price",
    name: "低价活跃",
    description: "非ST · 10元以下 · 今日红盘 · 散户净流出",
    builtin: true,
    filters: {
      excludeSt: true,
      onlyHighlight: false,
      priceRange: "0-10",
      priceMin: null,
      priceMax: null,
      todayPctMin: 0,
      todayPctMax: null,
      dailyPctDays: null,
      dailyPctMin: null,
      dailyPctMax: null,
      recentUptrend: false,
      uptrendWithPullback: false,
      retailRange: "out",
      nearDayHigh: false,
      minDays: 0,
      exactDay: null,
    },
  },
]

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

export function sanitizeRule(raw: unknown): HighlightRule | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, unknown>
  const retailMax = finiteOrNull(r.retailMax)
  const todayTurnoverMax = finiteOrNull(r.todayTurnoverMax)
  const avgPctMin = finiteOrNull(r.avgPctMin)
  if (retailMax == null || todayTurnoverMax == null || avgPctMin == null) return undefined
  return { retailMax, todayTurnoverMax, avgPctMin }
}

export function sanitizeFilterPatch(raw: unknown): Partial<FilterState> {
  if (!raw || typeof raw !== "object") return {}
  const f = raw as Record<string, unknown>
  const out: Partial<FilterState> = {}
  if (typeof f.industry === "string") out.industry = f.industry
  if (typeof f.pctRange === "string") out.pctRange = f.pctRange
  if (typeof f.turnoverRange === "string") out.turnoverRange = f.turnoverRange
  if ("volumeRatioMin" in f) out.volumeRatioMin = finiteOrNull(f.volumeRatioMin)
  if ("volumeRatioMax" in f) out.volumeRatioMax = finiteOrNull(f.volumeRatioMax)
  if ("pctTotalMin" in f) out.pctTotalMin = finiteOrNull(f.pctTotalMin)
  if ("pctTotalMax" in f) out.pctTotalMax = finiteOrNull(f.pctTotalMax)
  if ("todayPctMin" in f) out.todayPctMin = finiteOrNull(f.todayPctMin)
  if ("todayPctMax" in f) out.todayPctMax = finiteOrNull(f.todayPctMax)
  if ("dailyPctDays" in f) {
    const rawDays = finiteOrNull(f.dailyPctDays)
    out.dailyPctDays = rawDays != null && rawDays >= 1 ? Math.min(15, Math.trunc(rawDays)) : null
  }
  if ("dailyPctMin" in f) out.dailyPctMin = finiteOrNull(f.dailyPctMin)
  if ("dailyPctMax" in f) out.dailyPctMax = finiteOrNull(f.dailyPctMax)
  if (typeof f.recentUptrend === "boolean") out.recentUptrend = f.recentUptrend
  if (typeof f.uptrendWithPullback === "boolean") out.uptrendWithPullback = f.uptrendWithPullback
  if (typeof f.priceRange === "string") out.priceRange = f.priceRange
  if ("priceMin" in f) out.priceMin = finiteOrNull(f.priceMin)
  if ("priceMax" in f) out.priceMax = finiteOrNull(f.priceMax)
  if ("turnTotalMin" in f) out.turnTotalMin = finiteOrNull(f.turnTotalMin)
  if ("turnTotalMax" in f) out.turnTotalMax = finiteOrNull(f.turnTotalMax)
  if (typeof f.retailRange === "string") out.retailRange = f.retailRange
  if ("retailMin" in f) out.retailMin = finiteOrNull(f.retailMin)
  if ("retailMax" in f) out.retailMax = finiteOrNull(f.retailMax)
  if (typeof f.minDays === "number" && Number.isFinite(f.minDays) && f.minDays >= 0) {
    out.minDays = Math.trunc(f.minDays)
  }
  if ("exactDay" in f) {
    out.exactDay = typeof f.exactDay === "number" && Number.isFinite(f.exactDay) ? Math.trunc(f.exactDay) : null
  }
  if (typeof f.excludeSt === "boolean") out.excludeSt = f.excludeSt
  if (typeof f.onlyHighlight === "boolean") out.onlyHighlight = f.onlyHighlight
  if (typeof f.nearDayHigh === "boolean") out.nearDayHigh = f.nearDayHigh
  return out
}

export function loadCustomPresets(): FilterPreset[] {
  const raw = readStorage(FILTER_PRESETS_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: FilterPreset[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (out.length >= MAX_CUSTOM_PRESETS) break
      if (!item || typeof item !== "object") continue
      const row = item as Record<string, unknown>
      const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : ""
      const name = typeof row.name === "string" ? row.name.trim().slice(0, PRESET_NAME_MAX) : ""
      if (!id || !name || seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        name,
        description: typeof row.description === "string" ? row.description.slice(0, 80) : undefined,
        filters: sanitizeFilterPatch(row.filters),
        rule: sanitizeRule(row.rule),
      })
    }
    return out
  } catch {
    return []
  }
}

export function saveCustomPresets(presets: FilterPreset[]): FilterPreset[] {
  const clean = presets
    .filter((item) => !item.builtin && item.id && item.name.trim())
    .slice(0, MAX_CUSTOM_PRESETS)
  writeStorage(FILTER_PRESETS_KEY, JSON.stringify(clean))
  return clean
}

export function buildPresetFromState(
  name: string,
  filters: FilterState,
  rule: HighlightRule,
  existingId?: string,
): FilterPreset {
  const trimmed = name.trim().slice(0, PRESET_NAME_MAX)
  const { keyword: _k, sort: _s, viewMode: _v, ...rest } = filters
  return {
    id: existingId || `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    filters: { ...rest },
    rule: { ...rule },
  }
}

export function applyPresetToFilters(
  preset: FilterPreset,
  current: FilterState,
  boardDefaults: FilterState = CLEAR_FILTERS,
): FilterState {
  return {
    ...boardDefaults,
    keyword: current.keyword,
    sort: current.sort,
    viewMode: current.viewMode,
    ...preset.filters,
  }
}

export function matchesPreset(preset: FilterPreset, filters: FilterState, rule: HighlightRule): boolean {
  const keys = Object.keys(preset.filters)
  if (keys.length === 0) return false
  const expected = applyPresetToFilters(preset, filters, CLEAR_FILTERS)
  for (const key of Object.keys(CLEAR_FILTERS) as Array<keyof FilterState>) {
    if (key === "keyword" || key === "sort" || key === "viewMode") continue
    if (filters[key] !== expected[key]) return false
  }
  if (preset.rule) {
    if (
      rule.retailMax !== preset.rule.retailMax ||
      rule.todayTurnoverMax !== preset.rule.todayTurnoverMax ||
      rule.avgPctMin !== preset.rule.avgPctMin
    ) {
      return false
    }
  }
  return true
}
