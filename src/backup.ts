import type { AiAnalyzeRecord, AiPickRecord } from "./aiHistory"
import type { FilterPreset } from "./filterPresets"
import type { SettingsPatch, SettingsView } from "./types"
import {
  isValidDate,
  isWatchCode,
  WATCH_BATCH_MAX,
  WATCH_GROUP_MAX,
  WATCH_NAME_MAX,
  WATCH_PRICE_MAX,
  WATCH_PRICE_MIN,
  WATCH_REASON_MAX,
  type WatchEntry,
  type WatchInput,
  type WatchQuote,
  type WatchSource,
} from "./watchlist"
import { watchAlertStatus } from "./watchRow"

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

function sanitizeWatchItem(raw: unknown): WatchInput | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const code = typeof r.code === "string" ? r.code.trim() : ""
  if (!isWatchCode(code)) return null
  const addedPrice = sanitizeOptionalPrice(r.addedPrice)
  if (addedPrice == null) return null
  const addedDate = typeof r.addedDate === "string" && isValidDate(r.addedDate.trim()) ? r.addedDate.trim() : ""
  if (!addedDate) return null
  const name = typeof r.name === "string" ? r.name.trim().slice(0, WATCH_NAME_MAX) : ""
  const industry = typeof r.industry === "string" ? r.industry.trim().slice(0, 32) : ""
  const reason = typeof r.reason === "string" ? r.reason.trim().slice(0, WATCH_REASON_MAX) : ""
  const group = typeof r.group === "string" ? r.group.trim().slice(0, WATCH_GROUP_MAX) : ""
  const targetPrice = sanitizeOptionalPrice(r.targetPrice)
  const stopPrice = sanitizeOptionalPrice(r.stopPrice)
  return {
    code,
    name: name || code,
    industry,
    addedDate,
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
  const seenCodes = new Set<string>()
  const watchlist: WatchInput[] = []
  if (Array.isArray(obj.watchlist)) {
    for (const item of obj.watchlist) {
      const clean = sanitizeWatchItem(item)
      if (clean && !seenCodes.has(clean.code)) {
        seenCodes.add(clean.code)
        watchlist.push(clean)
      }
    }
  }
  const customPresets: FilterPreset[] = []
  if (Array.isArray(obj.customPresets)) {
    const seenIds = new Set<string>()
    for (const item of obj.customPresets) {
      if (!item || typeof item !== "object") continue
      const p = item as Record<string, unknown>
      const id = typeof p.id === "string" ? p.id.trim() : ""
      const name = typeof p.name === "string" ? p.name.trim().slice(0, 24) : ""
      if (!id || !name || seenIds.has(id)) continue
      seenIds.add(id)
      customPresets.push({
        id,
        name,
        description: typeof p.description === "string" ? p.description.slice(0, 80) : undefined,
        filters: p.filters && typeof p.filters === "object" ? (p.filters as FilterPreset["filters"]) : {},
        rule: p.rule && typeof p.rule === "object" ? (p.rule as FilterPreset["rule"]) : undefined,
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

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : "",
    appVersion: typeof obj.appVersion === "string" ? obj.appVersion : undefined,
    watchlist,
    customPresets,
    prompts,
    aiAnalyzeHistory: Array.isArray(obj.aiAnalyzeHistory)
      ? (obj.aiAnalyzeHistory.slice(0, 80) as AiAnalyzeRecord[])
      : undefined,
    aiPickHistory: Array.isArray(obj.aiPickHistory)
      ? (obj.aiPickHistory.slice(0, 30) as AiPickRecord[])
      : undefined,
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
  if (prompts.ztAnalysisPrompt !== undefined) {
    patch.ztAnalysisPrompt = prompts.ztAnalysisPrompt ?? ""
    hasAny = true
  }
  if (prompts.ztScorePrompt !== undefined) {
    patch.ztScorePrompt = prompts.ztScorePrompt ?? ""
    hasAny = true
  }
  if (prompts.jjztAnalysisPrompt !== undefined) {
    patch.jjztAnalysisPrompt = prompts.jjztAnalysisPrompt ?? ""
    hasAny = true
  }
  if (prompts.jjztScorePrompt !== undefined) {
    patch.jjztScorePrompt = prompts.jjztScorePrompt ?? ""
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

export type TriggeredWatchAlert = {
  code: string
  name: string
  status: "hit-target" | "hit-stop"
  price: number
  threshold: number
}

/** 识别首次触发目标价/止损价的自选标的，并维护已提示集合以避免重复刷屏。 */
export function detectNewWatchAlerts(
  watchlist: WatchEntry[],
  quotes: Record<string, WatchQuote | undefined>,
  notified: Set<string>,
): TriggeredWatchAlert[] {
  const fresh: TriggeredWatchAlert[] = []
  const activeKeys = new Set<string>()
  for (const entry of watchlist) {
    const quote = quotes[entry.code]
    const status = watchAlertStatus(entry, quote)
    if (!status || quote?.price == null) continue
    const key = `${entry.code}:${status}`
    activeKeys.add(key)
    if (!notified.has(key)) {
      notified.add(key)
      fresh.push({
        code: entry.code,
        name: entry.name || quote.name || entry.code,
        status,
        price: quote.price,
        threshold: status === "hit-target" ? (entry.targetPrice ?? quote.price) : (entry.stopPrice ?? quote.price),
      })
    }
  }
  // 价格回落脱离触发区间后移出已提示集合，后续再次突破可重新提示
  for (const existing of [...notified]) {
    if (!activeKeys.has(existing)) {
      notified.delete(existing)
    }
  }
  return fresh
}

export function formatAlertToastMessage(alerts: TriggeredWatchAlert[]): string {
  if (alerts.length === 0) return ""
  if (alerts.length === 1) {
    const a = alerts[0]
    const kind = a.status === "hit-target" ? "目标价" : "止损价"
    return `到价提醒：${a.name}(${a.code}) 已触及${kind} ¥${a.threshold.toFixed(2)}（现价 ¥${a.price.toFixed(2)}）`
  }
  const first = alerts[0]
  return `到价提醒：${first.name} 等 ${alerts.length} 只自选已触及目标/止损价，请前往自选池查看`
}
