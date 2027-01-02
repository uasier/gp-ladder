import { readStorage, writeStorage } from "./storage"
import { normalizeStockCode } from "./stock"
import { parseTimestamp } from "./time"
import type { AnalyzeResult, BoardKind, StockPick, StockPickResult } from "./types"

function compareRecordTimeDesc(a: string | undefined, b: string | undefined): number {
  const ta = parseTimestamp(a)
  const tb = parseTimestamp(b)
  if (ta != null && tb != null && ta !== tb) return tb - ta
  if (ta != null && tb == null) return -1
  if (ta == null && tb != null) return 1
  return (b || "").localeCompare(a || "")
}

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

function canonicalCode(raw: string): string {
  const trimmed = raw.trim()
  return normalizeStockCode(trimmed) || trimmed
}

export function sanitizeAnalyzeRecord(raw: unknown): AiAnalyzeRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const rec = raw as Partial<AiAnalyzeRecord>
  if (typeof rec.id !== "string" || !rec.id.trim() || typeof rec.code !== "string" || !rec.code.trim()) {
    return null
  }
  if (typeof rec.analysis !== "string") return null
  const code = canonicalCode(rec.code)
  return {
    id: rec.id.trim().slice(0, 64),
    code,
    name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim().slice(0, 32) : code,
    scene: normalizeScene(rec.scene),
    score: typeof rec.score === "number" && Number.isFinite(rec.score) ? rec.score : null,
    scoreLabel: typeof rec.scoreLabel === "string" ? rec.scoreLabel.slice(0, 32) : "",
    scoreReason: typeof rec.scoreReason === "string" ? rec.scoreReason.slice(0, 240) : "",
    analysis: rec.analysis,
    model: typeof rec.model === "string" ? rec.model.slice(0, 80) : "",
    createdAt: typeof rec.createdAt === "string" ? rec.createdAt.slice(0, 40) : "",
  }
}

export function sanitizePickRecord(raw: unknown): AiPickRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === "string" ? rec.id.trim().slice(0, 64) : ""
  if (!id || !rec.result || typeof rec.result !== "object" || Array.isArray(rec.result)) return null
  const res = rec.result as Record<string, unknown>
  if (!Array.isArray(res.picks)) return null
  const picks: StockPick[] = []
  for (const rawPick of res.picks) {
    if (!rawPick || typeof rawPick !== "object" || Array.isArray(rawPick)) continue
    const p = rawPick as Record<string, unknown>
    const code = typeof p.code === "string" ? canonicalCode(p.code) : ""
    if (!code) continue
    const score = typeof p.score === "number" && Number.isFinite(p.score) ? Math.max(0, Math.min(100, Math.round(p.score))) : 0
    picks.push({
      code,
      name: typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 32) : code,
      score,
      reason: typeof p.reason === "string" ? p.reason.slice(0, 400) : "",
      risk: typeof p.risk === "string" ? p.risk.slice(0, 400) : "",
      watch: typeof p.watch === "string" ? p.watch.slice(0, 400) : "",
    })
    if (picks.length >= 12) break
  }
  if (picks.length === 0) return null
  const createdAt =
    typeof rec.createdAt === "string" && rec.createdAt.trim()
      ? rec.createdAt.trim().slice(0, 40)
      : typeof res.createdAt === "string"
        ? res.createdAt.trim().slice(0, 40)
        : ""
  const candidateCount =
    typeof res.candidateCount === "number" && Number.isFinite(res.candidateCount) && res.candidateCount >= 0
      ? Math.trunc(res.candidateCount)
      : picks.length
  return {
    id,
    createdAt,
    result: {
      scene: normalizeScene(res.scene),
      candidateCount,
      summary: typeof res.summary === "string" ? res.summary.slice(0, 800) : "",
      picks,
      model: typeof res.model === "string" ? res.model.slice(0, 80) : "",
      createdAt: typeof res.createdAt === "string" ? res.createdAt.slice(0, 40) : createdAt,
      quoteAt: typeof res.quoteAt === "string" ? res.quoteAt.slice(0, 40) : null,
      updatedAt: typeof res.updatedAt === "string" ? res.updatedAt.slice(0, 40) : null,
    },
  }
}

export function loadAnalyzeHistory(): AiAnalyzeRecord[] {
  const raw = readStorage(AI_ANALYZE_HISTORY_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const rows: AiAnalyzeRecord[] = []
    for (const item of parsed) {
      const clean = sanitizeAnalyzeRecord(item)
      if (!clean) continue
      rows.push(clean)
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
  const code = canonicalCode(input.code)
  const record: AiAnalyzeRecord = {
    id: makeId("ai"),
    code,
    name: input.name.trim() || code,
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
    const clean = sanitizeAnalyzeRecord(item)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    merged.push(clean)
  }
  merged.sort((a, b) => compareRecordTimeDesc(a.createdAt, b.createdAt))
  return persistAnalyzeHistory(merged)
}

export function latestAnalyzeByCode(records: AiAnalyzeRecord[]): Map<string, AiAnalyzeRecord> {
  const map = new Map<string, AiAnalyzeRecord>()
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]
    const key = canonicalCode(rec.code)
    if (!map.has(key)) map.set(key, rec)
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
  const targetCode = canonicalCode(target.code)
  for (let i = idx + 1; i < records.length; i += 1) {
    const older = records[i]
    if (canonicalCode(older.code) === targetCode && older.score != null) {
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
      const clean = sanitizePickRecord(item)
      if (!clean) continue
      rows.push(clean)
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
    const clean = sanitizePickRecord(item)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    merged.push(clean)
  }
  merged.sort((a, b) => compareRecordTimeDesc(a.createdAt, b.createdAt))
  return persistPickHistory(merged)
}
