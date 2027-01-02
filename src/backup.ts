import {
  sanitizeAnalyzeRecord,
  sanitizePickRecord,
  type AiAnalyzeRecord,
  type AiPickRecord,
} from "./aiHistory"
import { sanitizeFilterPatch, sanitizeRule, type FilterPreset } from "./filterPresets"
import type { SettingsPatch, SettingsView } from "./types"
import {
  isValidDate,
  isWatchCode,
  localDateString,
  shanghaiDateString,
  WATCH_BATCH_MAX,
  WATCH_DATE_MIN,
  WATCH_GROUP_MAX,
  WATCH_NAME_MAX,
  WATCH_PRICE_MAX,
  WATCH_PRICE_MIN,
  WATCH_REASON_MAX,
  type WatchEntry,
  type WatchInput,
  type WatchSource,
} from "./watchlist"
export {
  detectNewWatchAlerts,
  formatAlertToastMessage,
  type TriggeredWatchAlert,
} from "./watchRow"

export const BACKUP_FORMAT = "gp-ladder-backup"
export const BACKUP_VERSION = 1

export type BackupPrompts = {
  analysisPrompt?: string
  scorePrompt?: string
  ztAnalysisPrompt?: string | null
  ztScorePrompt?: string | null
  jjztAnalysisPrompt?: string | null
  jjztScorePrompt?: string | null
  stockPickPrompt?: string
}

export type GpLadderBackup = {
  format: typeof BACKUP_FORMAT
  version: typeof BACKUP_VERSION
  exportedAt: string
  appVersion?: string
  watchlist: WatchInput[]
  customPresets: FilterPreset[]
  prompts: BackupPrompts
  aiAnalyzeHistory?: AiAnalyzeRecord[]
  aiPickHistory?: AiPickRecord[]
}

function normalizeWatchSource(raw: unknown): WatchSource {
  return raw === "lxsz" || raw === "zt" || raw === "jjzt" ? raw : "manual"
}

export function buildBackupPayload(input: {
  watchlist: WatchEntry[]
  customPresets: FilterPreset[]
  settings: SettingsView | null
  aiAnalyzeHistory?: AiAnalyzeRecord[]
  aiPickHistory?: AiPickRecord[]
  now?: Date
}): GpLadderBackup {
  const now = input.now ?? new Date()
  const watchlist: WatchInput[] = input.watchlist.map((item) => ({
    code: item.code,
    name: item.name,
    industry: item.industry,
    addedDate: item.addedDate,
    addedPrice: item.addedPrice,
    reason: item.reason,
    source: normalizeWatchSource(item.source),
    group: item.group || "",
    targetPrice: item.targetPrice ?? null,
    stopPrice: item.stopPrice ?? null,
  }))
  const prompts: BackupPrompts = input.settings
    ? {
        analysisPrompt: input.settings.analysisPrompt,
        scorePrompt: input.settings.scorePrompt,
        ztAnalysisPrompt: input.settings.ztAnalysisPrompt ?? null,
        ztScorePrompt: input.settings.ztScorePrompt ?? null,
        jjztAnalysisPrompt: input.settings.jjztAnalysisPrompt ?? null,
        jjztScorePrompt: input.settings.jjztScorePrompt ?? null,
        stockPickPrompt: input.settings.stockPickPrompt,
      }
    : {}
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    appVersion: input.settings?.version,
    watchlist,
    customPresets: input.customPresets.filter((p) => !p.builtin),
    prompts,
    aiAnalyzeHistory: input.aiAnalyzeHistory?.slice(0, 80),
    aiPickHistory: input.aiPickHistory?.slice(0, 30),
  }
}

export function backupFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  const y = now.getFullYear()
  const m = pad(now.getMonth() + 1)
  const d = pad(now.getDate())
  return `gp-ladder_backup_${y}${m}${d}.json`
}

function sanitizeOptionalPrice(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null
  if (raw < WATCH_PRICE_MIN || raw > WATCH_PRICE_MAX) return null
  return Math.round(raw * 10000) / 10000
}

function cleanSingleLine(raw: unknown, maxChars: number): string {
  if (typeof raw !== "string") return ""
  const stripped = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim()
  return [...stripped].slice(0, maxChars).join("")
}

function cleanMultiLine(raw: unknown, maxChars: number): string {
  if (typeof raw !== "string") return ""
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
  return [...normalized].slice(0, maxChars).join("")
}

function sanitizeWatchItem(raw: unknown, maxDate: string): WatchInput | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const code = typeof r.code === "string" ? r.code.trim() : ""
  if (!isWatchCode(code)) return null
  const addedPrice = sanitizeOptionalPrice(r.addedPrice)
  if (addedPrice == null) return null
  const rawDate = typeof r.addedDate === "string" ? r.addedDate.trim() : ""
  if (!isValidDate(rawDate) || rawDate < WATCH_DATE_MIN || rawDate > maxDate) return null
  const name = cleanSingleLine(r.name, WATCH_NAME_MAX)
  const industry = cleanSingleLine(r.industry, 40)
  const reason = cleanMultiLine(r.reason, WATCH_REASON_MAX) || "备份恢复"
  const group = cleanSingleLine(r.group, WATCH_GROUP_MAX)
  const targetPrice = sanitizeOptionalPrice(r.targetPrice)
  let stopPrice = sanitizeOptionalPrice(r.stopPrice)
  if (targetPrice != null && stopPrice != null && stopPrice >= targetPrice) {
    stopPrice = null
  }
  return {
    code,
    name: name || code,
    industry,
    addedDate: rawDate,
    addedPrice,
    reason,
    source: normalizeWatchSource(r.source),
    group,
    targetPrice,
    stopPrice,
  }
}

export function parseBackupPayload(rawText: string): GpLadderBackup {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error("备份文件不是合法的 JSON 格式")
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("备份文件内容格式无效")
  }
  const obj = parsed as Record<string, unknown>
  if (obj.format !== BACKUP_FORMAT) {
    throw new Error("不是连涨天梯的备份文件（缺少 gp-ladder-backup 标识）")
  }
  if (obj.version !== BACKUP_VERSION) {
    throw new Error(`不支持的备份版本（v${String(obj.version ?? "?")}）`)
  }
  const maxDate = localDateString() >= shanghaiDateString() ? localDateString() : shanghaiDateString()
  const seenCodes = new Set<string>()
  const watchlist: WatchInput[] = []
  if (Array.isArray(obj.watchlist)) {
    for (const item of obj.watchlist) {
      const clean = sanitizeWatchItem(item, maxDate)
      if (clean && !seenCodes.has(clean.code)) {
        seenCodes.add(clean.code)
        watchlist.push(clean)
      }
    }
  }
  const customPresets: FilterPreset[] = []
  if (Array.isArray(obj.customPresets)) {
    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    for (const item of obj.customPresets) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue
      const p = item as Record<string, unknown>
      const id = typeof p.id === "string" ? p.id.trim() : ""
      const name = typeof p.name === "string" ? p.name.trim().slice(0, 24) : ""
      if (!id || !name || seenIds.has(id) || seenNames.has(name)) continue
      seenIds.add(id)
      seenNames.add(name)
      customPresets.push({
        id,
        name,
        description: typeof p.description === "string" ? p.description.slice(0, 80) : undefined,
        filters: sanitizeFilterPatch(p.filters),
        rule: sanitizeRule(p.rule),
      })
      if (customPresets.length >= 24) break
    }
  }
  const rawPrompts = obj.prompts && typeof obj.prompts === "object" ? (obj.prompts as Record<string, unknown>) : {}
  const strOrUndef = (v: unknown) => (typeof v === "string" ? v : undefined)
  const strOrNull = (v: unknown) => (typeof v === "string" ? v : v === null ? null : undefined)
  const prompts: BackupPrompts = {
    analysisPrompt: strOrUndef(rawPrompts.analysisPrompt),
    scorePrompt: strOrUndef(rawPrompts.scorePrompt),
    ztAnalysisPrompt: strOrNull(rawPrompts.ztAnalysisPrompt),
    ztScorePrompt: strOrNull(rawPrompts.ztScorePrompt),
    jjztAnalysisPrompt: strOrNull(rawPrompts.jjztAnalysisPrompt),
    jjztScorePrompt: strOrNull(rawPrompts.jjztScorePrompt),
    stockPickPrompt: strOrUndef(rawPrompts.stockPickPrompt),
  }

  const aiAnalyzeHistory = Array.isArray(obj.aiAnalyzeHistory)
    ? obj.aiAnalyzeHistory
        .slice(0, 80)
        .map(sanitizeAnalyzeRecord)
        .filter((x): x is AiAnalyzeRecord => x != null)
    : undefined
  const aiPickHistory = Array.isArray(obj.aiPickHistory)
    ? obj.aiPickHistory
        .slice(0, 30)
        .map(sanitizePickRecord)
        .filter((x): x is AiPickRecord => x != null)
    : undefined

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : "",
    appVersion: typeof obj.appVersion === "string" ? obj.appVersion : undefined,
    watchlist,
    customPresets,
    prompts,
    aiAnalyzeHistory,
    aiPickHistory,
  }
}

export function promptsToSettingsPatch(prompts: BackupPrompts): SettingsPatch | null {
  const patch: SettingsPatch = {}
  let hasAny = false
  if (prompts.analysisPrompt?.trim()) {
    patch.analysisPrompt = prompts.analysisPrompt
    hasAny = true
  }
  if (prompts.scorePrompt?.trim()) {
    patch.scorePrompt = prompts.scorePrompt
    hasAny = true
  }
  if (prompts.ztAnalysisPrompt?.trim()) {
    patch.ztAnalysisPrompt = prompts.ztAnalysisPrompt
    hasAny = true
  }
  if (prompts.ztScorePrompt?.trim()) {
    patch.ztScorePrompt = prompts.ztScorePrompt
    hasAny = true
  }
  if (prompts.jjztAnalysisPrompt?.trim()) {
    patch.jjztAnalysisPrompt = prompts.jjztAnalysisPrompt
    hasAny = true
  }
  if (prompts.jjztScorePrompt?.trim()) {
    patch.jjztScorePrompt = prompts.jjztScorePrompt
    hasAny = true
  }
  if (prompts.stockPickPrompt?.trim()) {
    patch.stockPickPrompt = prompts.stockPickPrompt
    hasAny = true
  }
  return hasAny ? patch : null
}

export function chunkWatchInputs(items: WatchInput[], chunkSize = WATCH_BATCH_MAX): WatchInput[][] {
  const size = Math.max(1, Math.min(WATCH_BATCH_MAX, Math.floor(chunkSize)))
  const out: WatchInput[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}
