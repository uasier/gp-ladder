// Rust 快照与行情时间固定采用上海时区 YYYY-MM-DD HH:mm:ss；显式补齐 +08:00 兼顾 WebKit 与跨时区设备。
const BARE_SHANGHAI_TS_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/

export function parseTimestamp(value: string | null | undefined): number | null {
  const text = value?.trim()
  if (!text) return null
  const bare = text.match(BARE_SHANGHAI_TS_RE)
  const normalized = bare
    ? `${bare[1]}T${bare[2]}+08:00`
    : text.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T")
  const timestamp = Date.parse(normalized)
  return Number.isFinite(timestamp) ? timestamp : null
}

export function formatTimeAgo(value: string | null | undefined, now = Date.now()): string {
  const timestamp = parseTimestamp(value)
  if (timestamp === null) return value?.trim() || "尚未刷新"

  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 60) return "刚刚"
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
  return `${Math.floor(seconds / 86400)} 天前`
}
