import { readStorage, writeStorage } from "./storage"

export const AUTO_REFRESH_OPTIONS = [0, 60, 180, 300] as const
export type AutoRefreshInterval = (typeof AUTO_REFRESH_OPTIONS)[number]

export const AUTO_REFRESH_SEC_KEY = "gp_auto_refresh_sec"
export const AUTO_REFRESH_ANYTIME_KEY = "gp_auto_refresh_anytime"

const UTC8_OFFSET_MS = 8 * 60 * 60 * 1000

/**
 * 判断给定时间戳是否处于 A 股交易时段（UTC+8 周一至周五 09:15–11:32 / 13:00–15:02）。
 * 包含集合竞价（09:15–09:30）与收盘后 2 分钟数据落盘缓冲。
 */
export function isAsharesTradingTime(nowMs = Date.now()): boolean {
  const shanghai = new Date(nowMs + UTC8_OFFSET_MS)
  const day = shanghai.getUTCDay()
  if (day === 0 || day === 6) return false
  const mins = shanghai.getUTCHours() * 60 + shanghai.getUTCMinutes()
  const morning = mins >= 9 * 60 + 15 && mins <= 11 * 60 + 32
  const afternoon = mins >= 13 * 60 && mins <= 15 * 60 + 2
  return morning || afternoon
}

export function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds))
  const m = Math.floor(clamped / 60)
  const s = clamped % 60
  if (m === 0) return `${s}s`
  return `${m}:${String(s).padStart(2, "0")}`
}

export function autoRefreshLabel(sec: AutoRefreshInterval): string {
  if (sec === 60) return "1 分钟"
  if (sec === 180) return "3 分钟"
  if (sec === 300) return "5 分钟"
  return "关闭"
}

export function loadAutoRefreshSec(): AutoRefreshInterval {
  const raw = Number(readStorage(AUTO_REFRESH_SEC_KEY) || "0")
  if (raw === 60 || raw === 180 || raw === 300) return raw
  return 0
}

export function saveAutoRefreshSec(sec: AutoRefreshInterval): void {
  writeStorage(AUTO_REFRESH_SEC_KEY, String(sec))
}

export function loadAutoRefreshAnytime(): boolean {
  return readStorage(AUTO_REFRESH_ANYTIME_KEY) === "true"
}

export function saveAutoRefreshAnytime(anytime: boolean): void {
  writeStorage(AUTO_REFRESH_ANYTIME_KEY, String(anytime))
}
