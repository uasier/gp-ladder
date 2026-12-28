import { readStorage, writeStorage } from "./storage"
import type { AnalyzeResult, BoardKind, StockPickResult } from "./types"

export const AI_ANALYZE_HISTORY_KEY = "gp_ai_analyze_history_v1"
export const AI_PICK_HISTORY_KEY = "gp_ai_pick_history_v1"
export const AI_ANALYZE_HISTORY_MAX = 80
export const AI_PICK_HISTORY_MAX = 30

export type AiAnalyzeRecord = {
  id: string
  code: string
  name: string
  scene: BoardKind
  score: number | null
  scoreLabel: string
  scoreReason: string
  analysis: string
  model: string
  createdAt: string
}

export type AiPickRecord = {
  id: string
  createdAt: string
  result: StockPickResult
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function normalizeScene(raw: unknown): BoardKind {
  return raw === "zt" || raw === "jjzt" || raw === "lxsz" ? raw : "lxsz"
}

export function loadAnalyzeHistory(): AiAnalyzeRecord[] {
  const raw = readStorage(AI_ANALYZE_HISTORY_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const rows: AiAnalyzeRecord[] = []
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue
      const rec = item as Partial<AiAnalyzeRecord>
      if (typeof rec.id !== "string" || typeof rec.code !== "string" || typeof rec.analysis !== "string") continue
      rows.push({
        id: rec.id,
        code: rec.code,
        name: typeof rec.name === "string" ? rec.name : rec.code,
        scene: normalizeScene(rec.scene),
        score: typeof rec.score === "number" && Number.isFinite(rec.score) ? rec.score : null,
        scoreLabel: typeof rec.scoreLabel === "string" ? rec.scoreLabel : "",
        scoreReason: typeof rec.scoreReason === "string" ? rec.scoreReason : "",
        analysis: rec.analysis,
        model: typeof rec.model === "string" ? rec.model : "",
        createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
      })
      if (rows.length >= AI_ANALYZE_HISTORY_MAX) break
    }
    return rows
  } catch {
    return []
  }
}

function persistAnalyzeHistory(records: AiAnalyzeRecord[]): AiAnalyzeRecord[] {
  const trimmed = records.slice(0, AI_ANALYZE_HISTORY_MAX)
  writeStorage(AI_ANALYZE_HISTORY_KEY, JSON.stringify(trimmed))
  return trimmed
}

export function appendAnalyzeHistory(input: {
  code: string
  name: string
  scene: BoardKind
  result: AnalyzeResult
  createdAt?: string
}): AiAnalyzeRecord[] {
  const current = loadAnalyzeHistory()
  const record: AiAnalyzeRecord = {
    id: makeId("ai"),
    code: input.code.trim(),
    name: input.name.trim() || input.code.trim(),
    scene: input.scene,
    score:
      typeof input.result.score === "number" && Number.isFinite(input.result.score)
        ? input.result.score
        : null,
    scoreLabel: (input.result.scoreLabel || "").trim(),
    scoreReason: (input.result.scoreReason || "").trim(),
    analysis: input.result.analysis || "",
    model: input.result.model || "",
    createdAt: input.createdAt || new Date().toISOString(),
  }
  return persistAnalyzeHistory([record, ...current])
}

export function deleteAnalyzeHistory(id: string): AiAnalyzeRecord[] {
  return persistAnalyzeHistory(loadAnalyzeHistory().filter((r) => r.id !== id))
}

export function clearAnalyzeHistory(): AiAnalyzeRecord[] {
  writeStorage(AI_ANALYZE_HISTORY_KEY, "[]")
  return []
}

export function mergeAnalyzeHistory(incoming: AiAnalyzeRecord[]): AiAnalyzeRecord[] {
  const existing = loadAnalyzeHistory()
  const seen = new Set(existing.map((r) => r.id))
  const merged = [...existing]
  for (const item of incoming) {
    if (!item || typeof item.id !== "string" || typeof item.code !== "string" || seen.has(item.id)) continue
    seen.add(item.id)
    merged.push({
      id: item.id,
      code: item.code,
      name: typeof item.name === "string" ? item.name : item.code,
      scene: normalizeScene(item.scene),
      score: typeof item.score === "number" && Number.isFinite(item.score) ? item.score : null,
      scoreLabel: typeof item.scoreLabel === "string" ? item.scoreLabel : "",
      scoreReason: typeof item.scoreReason === "string" ? item.scoreReason : "",
      analysis: typeof item.analysis === "string" ? item.analysis : "",
      model: typeof item.model === "string" ? item.model : "",
      createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
    })
  }
  merged.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
  return persistAnalyzeHistory(merged)
}

export function latestAnalyzeByCode(records: AiAnalyzeRecord[]): Map<string, AiAnalyzeRecord> {
  const map = new Map<string, AiAnalyzeRecord>()
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]
    if (!map.has(rec.code)) map.set(rec.code, rec)
  }
  return map
}

export function scoreDeltaForRecord(
  records: AiAnalyzeRecord[],
  target: AiAnalyzeRecord,
): number | null {
  if (target.score == null) return null
  const idx = records.findIndex((r) => r.id === target.id)
  if (idx < 0) return null
  for (let i = idx + 1; i < records.length; i += 1) {
    const older = records[i]
    if (older.code === target.code && older.score != null) {
      return target.score - older.score
    }
  }
  return null
}

export function extractAnalysisExcerpt(analysis: string, maxChars = 110): string {
  const lines = analysis
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*|^[-*]\s*|\*\*|`/g, "").trim())
    .filter((line) => line.length >= 6)
  const text = lines.slice(0, 2).join(" · ") || analysis.trim()
  const chars = [...text]
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}…` : text
}

export function sceneLabel(scene: BoardKind): string {
  if (scene === "zt") return "涨停连板"
  if (scene === "jjzt") return "昨涨今红"
  return "连涨天梯"
}

export function loadPickHistory(): AiPickRecord[] {
  const raw = readStorage(AI_PICK_HISTORY_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const rows: AiPickRecord[] = []
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue
      const rec = item as Partial<AiPickRecord>
      if (typeof rec.id !== "string" || !rec.result || typeof rec.result !== "object") continue
      if (!Array.isArray(rec.result.picks)) continue
      rows.push({
        id: rec.id,
        createdAt: typeof rec.createdAt === "string" ? rec.createdAt : rec.result.createdAt || "",
        result: rec.result,
      })
      if (rows.length >= AI_PICK_HISTORY_MAX) break
    }
    return rows
  } catch {
    return []
  }
}

function persistPickHistory(records: AiPickRecord[]): AiPickRecord[] {
  const trimmed = records.slice(0, AI_PICK_HISTORY_MAX)
  writeStorage(AI_PICK_HISTORY_KEY, JSON.stringify(trimmed))
  return trimmed
}

export function appendPickHistory(result: StockPickResult): AiPickRecord[] {
  const current = loadPickHistory()
  const record: AiPickRecord = {
    id: makeId("pick"),
    createdAt: result.createdAt || new Date().toISOString(),
    result,
  }
  return persistPickHistory([record, ...current])
}

export function deletePickHistory(id: string): AiPickRecord[] {
  return persistPickHistory(loadPickHistory().filter((r) => r.id !== id))
}

export function clearPickHistory(): AiPickRecord[] {
  writeStorage(AI_PICK_HISTORY_KEY, "[]")
  return []
}

export function mergePickHistory(incoming: AiPickRecord[]): AiPickRecord[] {
  const existing = loadPickHistory()
  const seen = new Set(existing.map((r) => r.id))
  const merged = [...existing]
  for (const item of incoming) {
    if (!item || typeof item.id !== "string" || !item.result || !Array.isArray(item.result.picks) || seen.has(item.id)) {
      continue
    }
    seen.add(item.id)
    merged.push(item)
  }
  merged.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
  return persistPickHistory(merged)
}
