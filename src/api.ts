import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import { downloadBlob } from "./files"
import type {
  AnalyzeRequest,
  AnalyzeResult,
  StockPickRequest,
  StockPickResult,
  AppLogEntry,
  ExportResult,
  RefreshEvent,
  RefreshSnapshot,
  SettingsPatch,
  SettingsView,
  Snapshot,
  BoardKind,
  ReleaseInfo,
  UpdateCheck,
  DailyQuotes,
  StockKlineView,
} from "./types"
import type { HolderCount } from "./holders"
import type { StockCharacter } from "./stockCharacter"
import type { BatchWatchAddResult, WatchInput, WatchlistView, WatchQuote } from "./watchlist"

type TauriWindow = Window & {
  __TAURI_INTERNALS__?: unknown
  isTauri?: boolean
}

export function detectTauri(globalObj: {
  window?: { __TAURI_INTERNALS__?: unknown; isTauri?: boolean }
}): boolean {
  const w = globalObj.window
  return w != null && (w.__TAURI_INTERNALS__ != null || w.isTauri === true)
}

export function isTauri(): boolean {
  return detectTauri(globalThis as { window?: TauriWindow })
}

export function parseApiError(status: number, text: string): string {
  try {
    const data = JSON.parse(text) as { error?: unknown }
    if (data && typeof data.error === "string" && data.error.trim()) {
      return data.error
    }
  } catch {
    // 非 JSON 响应
  }
  const trimmed = text.trim()
  return trimmed || `HTTP ${status}`
}

export function isDeepseekConfigured(settings: SettingsView | null | undefined): boolean {
  if (!settings) return false
  if (settings.hasDeepseekKey || settings.deepseekApiKey?.trim()) return true
  const base = settings.deepseekBaseUrl?.trim() || ""
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(base)
}

async function http<T>(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  const { timeoutMs = 30_000, signal: callerSignal, ...rest } = init ?? {}
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null
  let timedOut = false
  const onCallerAbort = () => controller?.abort()
  if (callerSignal && controller) {
    if (callerSignal.aborted) controller.abort()
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true })
  }
  const timer =
    controller && timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
      : null
  let res: Response
  let text: string
  try {
    res = await fetch(url, {
      ...rest,
      signal: controller?.signal ?? callerSignal,
      headers: {
        ...(rest.body ? { "content-type": "application/json" } : {}),
        ...(rest.headers ?? {}),
      },
    })
    if (res.status === 204) return undefined as T
    text = await res.text()
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new Error("请求超时，请检查网络连接或服务状态后重试")
    }
    throw err
  } finally {
    if (timer != null) globalThis.clearTimeout(timer)
    if (callerSignal && controller) callerSignal.removeEventListener("abort", onCallerAbort)
  }
  if (!res.ok) throw new Error(parseApiError(res.status, text))
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error("服务返回数据格式异常，请稍后重试")
  }
}

type CachedHttpEntry<T> = {
  etag: string
  data: T
}

const webSnapshotCache = new Map<BoardKind, CachedHttpEntry<Snapshot>>()
const webSnapshotInflight = new Map<BoardKind, Promise<Snapshot>>()
const webHistoryCache = new Map<string, CachedHttpEntry<Snapshot>>()
const MAX_WEB_HISTORY_CACHE = 8

export function clearWebSnapshotCache(): void {
  webSnapshotCache.clear()
  webSnapshotInflight.clear()
  webHistoryCache.clear()
}

async function httpWithEtag<T>(
  url: string,
  cached: CachedHttpEntry<T> | undefined,
  signal?: AbortSignal,
  timeoutMs = 30_000,
): Promise<{ data: T; etag: string | null }> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null
  let timedOut = false
  const onCallerAbort = () => controller?.abort()
  if (signal && controller) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener("abort", onCallerAbort, { once: true })
  }
  const timer =
    controller && timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
      : null
  let res: Response
  let text = ""
  try {
    res = await fetch(url, {
      signal: controller?.signal ?? signal,
      headers: cached?.etag ? { "If-None-Match": cached.etag } : undefined,
    })
    if (res.status === 304 && cached) {
      return { data: cached.data, etag: res.headers.get("etag") ?? cached.etag }
    }
    text = await res.text()
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      throw new Error("请求超时，请检查网络连接或服务状态后重试")
    }
    throw err
  } finally {
    if (timer != null) globalThis.clearTimeout(timer)
    if (signal && controller) signal.removeEventListener("abort", onCallerAbort)
  }
  if (!res.ok) throw new Error(parseApiError(res.status, text))
  if (!text) return { data: undefined as T, etag: res.headers.get("etag") }
  try {
    return { data: JSON.parse(text) as T, etag: res.headers.get("etag") }
  } catch {
    throw new Error("服务返回数据格式异常，请稍后重试")
  }
}

export function getSnapshot(board: BoardKind = "lxsz", options?: { signal?: AbortSignal }) {
  if (isTauri()) return invoke<Snapshot>("get_snapshot", { board })
  const signal = options?.signal
  const existing = !signal ? webSnapshotInflight.get(board) : undefined
  if (existing) return existing
  const cached = webSnapshotCache.get(board)
  const task = httpWithEtag<Snapshot>(`/api/snapshot?board=${board}`, cached, signal).then(
    ({ data, etag }) => {
      if (etag && data) {
        webSnapshotCache.set(board, { etag, data })
      }
      return data
    },
  )
  if (!signal) {
    webSnapshotInflight.set(board, task)
    void task.finally(() => {
      if (webSnapshotInflight.get(board) === task) webSnapshotInflight.delete(board)
    })
  }
  return task
}

export function startRefresh(board: BoardKind = "lxsz") {
  if (isTauri()) return invoke<void>("start_refresh", { board })
  return http<void>(`/api/refresh/start?board=${board}`, { method: "POST" })
}

export function cancelRefresh() {
  if (isTauri()) return invoke<void>("cancel_refresh")
  return http<void>("/api/refresh/cancel", { method: "POST" })
}

export function getRefreshSnapshot() {
  if (isTauri()) return invoke<RefreshSnapshot>("get_refresh_snapshot")
  return http<RefreshSnapshot>("/api/refresh/snapshot", { timeoutMs: 12_000 })
}

export function onRefreshEvent(handler: (event: RefreshEvent) => void): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<RefreshEvent>("refresh-event", (e) => handler(e.payload))
  }
  return Promise.resolve(() => undefined)
}

export function getSettings() {
  if (isTauri()) return invoke<SettingsView>("get_settings")
  return http<SettingsView>("/api/settings")
}

export function saveSettings(patch: SettingsPatch) {
  if (isTauri()) return invoke<SettingsView>("save_settings", { patch })
  return http<SettingsView>("/api/settings", {
    method: "POST",
    body: JSON.stringify(patch),
  })
}

export function testDeepseek(params: { apiKey: string; baseUrl?: string; model?: string }): Promise<string> {
  if (isTauri()) {
    return invoke<string>("test_deepseek_connection", {
      apiKey: params.apiKey,
      baseUrl: params.baseUrl || null,
      model: params.model || null,
    })
  }
  return http<{ message: string }>("/api/deepseek/test", {
    method: "POST",
    body: JSON.stringify(params),
  }).then((r) => r.message)
}

export function probeRuntime() {
  if (isTauri()) return invoke<SettingsView>("probe_runtime")
  return http<SettingsView>("/api/runtime")
}

export function exportSnapshot(
  format: string,
  path: string,
  board: BoardKind = "lxsz",
  date?: string | null,
) {
  const cleanDate = date?.trim() || null
  if (isTauri()) return invoke<ExportResult>("export_snapshot", { format, path, board, date: cleanDate })
  return http<ExportResult>("/api/export", {
    method: "POST",
    body: JSON.stringify({ format, path, board, date: cleanDate }),
  })
}

export function saveWatchExport(path: string, bytes: Uint8Array) {
  if (!isTauri()) return Promise.reject(new Error("网页导出走本地下载"))
  return invoke<string>("save_watch_export", bytes, {
    headers: { "x-export-path": encodeURIComponent(path) },
  })
}

export function saveTextExport(path: string, content: string) {
  if (!isTauri()) return Promise.reject(new Error("网页导出走本地下载"))
  return invoke<string>("save_text_export", { path, content })
}

let nextAnalyzeStreamId = 1
let nextPickRequestId = 1

export function analyzeStock(request: AnalyzeRequest, options?: { signal?: AbortSignal }) {
  if (isTauri()) return invoke<AnalyzeResult>("analyze_stock", { request })
  return http<AnalyzeResult>("/api/analyze", {
    method: "POST",
    body: JSON.stringify(request),
    timeoutMs: 210_000,
    signal: options?.signal,
  })
}

export async function analyzeStockStream(
  request: AnalyzeRequest,
  options?: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): Promise<AnalyzeResult> {
  if (isTauri()) {
    const requestId = nextAnalyzeStreamId++
    const unlisten = await listen<{ requestId: number; delta: string }>("analyze-stream", (e) => {
      if (e.payload?.requestId === requestId && e.payload.delta) {
        options?.onDelta?.(e.payload.delta)
      }
    })
    const onAbort = () => {
      void invoke("cancel_analyze", { requestId }).catch(() => undefined)
    }
    const signal = options?.signal
    if (signal) {
      if (signal.aborted) {
        unlisten()
        throw new Error("已取消本次分析")
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }
    try {
      return await invoke<AnalyzeResult>("analyze_stock_stream", { requestId, request })
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort)
      unlisten()
    }
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null
  let timedOut = false
  const callerSignal = options?.signal
  const onCallerAbort = () => controller?.abort()
  if (callerSignal && controller) {
    if (callerSignal.aborted) controller.abort()
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true })
  }
  const timer = controller
    ? globalThis.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 240_000)
    : null

  try {
    const res = await fetch("/api/analyze/stream", {
      method: "POST",
      signal: controller?.signal ?? callerSignal,
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify(request),
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(parseApiError(res.status, text))
    }
    if (!res.body) {
      return analyzeStock(request, { signal: callerSignal })
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let finalResult: AnalyzeResult | null = null
    let streamError: string | null = null

    const consumeBlock = (block: string) => {
      let eventName = "message"
      const dataLines: string[] = []
      for (const rawLine of block.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith(":")) continue
        if (rawLine.startsWith("event:")) {
          eventName = rawLine.slice(6).trim()
        } else if (rawLine.startsWith("data:")) {
          const val = rawLine.slice(5)
          dataLines.push(val.startsWith(" ") ? val.slice(1) : val)
        }
      }
      if (dataLines.length === 0) return
      const dataStr = dataLines.join("\n")
      if (eventName === "delta") {
        try {
          const parsed = JSON.parse(dataStr) as { delta?: string }
          if (parsed.delta) options?.onDelta?.(parsed.delta)
        } catch {
          // 忽略格式异常的分片
        }
      } else if (eventName === "done") {
        try {
          finalResult = JSON.parse(dataStr) as AnalyzeResult
        } catch {
          streamError = "流式分析结束帧格式异常，请重试"
        }
      } else if (eventName === "error") {
        try {
          const parsed = JSON.parse(dataStr) as { error?: string }
          streamError = parsed.error || "DeepSeek 分析失败"
        } catch {
          streamError = dataStr || "DeepSeek 分析失败"
        }
      }
    }

    const drainBuffer = () => {
      let sep = /\r?\n\r?\n/.exec(buffer)
      while (sep) {
        const block = buffer.slice(0, sep.index)
        buffer = buffer.slice(sep.index + sep[0].length)
        consumeBlock(block)
        sep = /\r?\n\r?\n/.exec(buffer)
      }
    }

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (value) {
          buffer += decoder.decode(value, { stream: !done })
          drainBuffer()
          if (finalResult || streamError) {
            await reader.cancel().catch(() => undefined)
            break
          }
        }
        if (done) {
          buffer += decoder.decode()
          drainBuffer()
          const rest = buffer.trim()
          if (rest) consumeBlock(rest)
          break
        }
      }
    } finally {
      reader.releaseLock()
    }
    if (streamError) throw new Error(streamError)
    if (finalResult) return finalResult
    throw new Error("流式分析未返回完整结果，请重试")
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new Error("AI 流式分析超时，请稍后重试")
    }
    throw err
  } finally {
    if (timer != null) globalThis.clearTimeout(timer)
    if (callerSignal && controller) callerSignal.removeEventListener("abort", onCallerAbort)
  }
}

export async function pickStocks(
  request: StockPickRequest,
  options?: { signal?: AbortSignal },
): Promise<StockPickResult> {
  if (isTauri()) {
    const requestId = nextPickRequestId++
    const signal = options?.signal
    const onAbort = () => {
      void invoke("cancel_pick", { requestId }).catch(() => undefined)
    }
    if (signal) {
      if (signal.aborted) {
        throw new Error("已取消本次 AI 选股")
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }
    try {
      return await invoke<StockPickResult>("pick_stocks", { requestId, request })
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort)
    }
  }
  return http<StockPickResult>("/api/stocks/pick", {
    method: "POST",
    body: JSON.stringify(request),
    timeoutMs: 360_000,
    signal: options?.signal,
  })
}

export function getWatchlist() {
  if (isTauri()) return invoke<WatchlistView>("get_watchlist")
  return http<WatchlistView>("/api/watchlist")
}

export function addWatchlist(input: WatchInput) {
  if (isTauri()) return invoke<WatchlistView>("add_watchlist", { input })
  return http<WatchlistView>("/api/watchlist", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateWatchlist(input: WatchInput) {
  if (isTauri()) return invoke<WatchlistView>("update_watchlist", { input })
  return http<WatchlistView>("/api/watchlist/update", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function removeWatchlist(code: string) {
  if (isTauri()) return invoke<WatchlistView>("remove_watchlist", { code })
  return http<WatchlistView>("/api/watchlist/remove", {
    method: "POST",
    body: JSON.stringify({ code }),
  })
}

export function batchAddWatchlist(items: WatchInput[]) {
  if (isTauri()) return invoke<BatchWatchAddResult>("batch_add_watchlist", { items })
  return http<BatchWatchAddResult>("/api/watchlist/batch-add", {
    method: "POST",
    body: JSON.stringify({ items }),
  })
}

export function batchRemoveWatchlist(codes: string[]) {
  if (isTauri()) return invoke<WatchlistView>("batch_remove_watchlist", { codes })
  return http<WatchlistView>("/api/watchlist/batch-remove", {
    method: "POST",
    body: JSON.stringify({ codes }),
  })
}

export function batchGroupWatchlist(codes: string[], group: string) {
  if (isTauri()) return invoke<WatchlistView>("batch_group_watchlist", { codes, group })
  return http<WatchlistView>("/api/watchlist/batch-group", {
    method: "POST",
    body: JSON.stringify({ codes, group }),
  })
}

export function refreshWatchlistQuotes(codes?: string[]) {
  const payload = { codes: codes ?? [] }
  if (isTauri()) return invoke<WatchQuote[]>("refresh_watchlist_quotes", payload)
  return http<WatchQuote[]>("/api/watchlist/quotes", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function getAppLogs(limit = 500) {
  if (isTauri()) return invoke<AppLogEntry[]>("get_app_logs", { limit })
  return http<AppLogEntry[]>(`/api/logs?limit=${limit}`, { timeoutMs: 10_000 })
}

export async function getAppLogPath() {
  if (isTauri()) return invoke<string>("get_app_log_path")
  const data = await http<{ path: string }>("/api/logs/path")
  return data.path
}

export function writeAppLog(level: string, source: string, message: string) {
  if (isTauri()) return invoke<void>("write_app_log", { level, source, message })
  return http<void>("/api/logs", {
    method: "POST",
    body: JSON.stringify({ level, source, message }),
  })
}

export async function revealAppLog() {
  if (isTauri()) return invoke<string>("reveal_app_log")
  const data = await http<{ path: string }>("/api/logs/reveal", { method: "POST" })
  return data.path
}

export function getHolderCount(code: string, options?: { signal?: AbortSignal }) {
  if (isTauri()) return invoke<HolderCount>("get_holder_count", { code })
  return http<HolderCount>(`/api/holders?code=${encodeURIComponent(code)}`, {
    signal: options?.signal,
  })
}

export function getStockCharacter(code: string, options?: { signal?: AbortSignal }) {
  if (isTauri()) return invoke<StockCharacter>("get_stock_character", { code })
  return http<StockCharacter>(`/api/character?code=${encodeURIComponent(code)}`, {
    signal: options?.signal,
  })
}

export function getStockKline(code: string, limit = 45, options?: { signal?: AbortSignal }) {
  if (isTauri()) return invoke<StockKlineView>("get_stock_kline", { code, limit })
  return http<StockKlineView>(
    `/api/kline?code=${encodeURIComponent(code)}&limit=${limit}`,
    { signal: options?.signal },
  )
}

export function getHistoryDates() {
  if (isTauri()) return invoke<string[]>("get_history_dates")
  return http<string[]>("/api/history/dates")
}

export async function downloadExportedFile(filename: string): Promise<void> {
  if (isTauri()) return
  const clean = filename.split(/[\\/]/).pop()?.trim() || ""
  if (!clean) throw new Error("无效导出文件名")
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null
  let timedOut = false
  const timer = controller
    ? globalThis.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 30_000)
    : null
  try {
    const res = await fetch(`/api/export/download?name=${encodeURIComponent(clean)}`, {
      signal: controller?.signal,
    })
    if (!res.ok) {
      throw new Error(parseApiError(res.status, await res.text()))
    }
    const blob = await res.blob()
    downloadBlob(clean, blob)
  } catch (err) {
    if (timedOut) {
      throw new Error("下载导出文件超时，请重试")
    }
    throw err
  } finally {
    if (timer != null) globalThis.clearTimeout(timer)
  }
}

export function getHistorySnapshot(
  board: BoardKind,
  date: string,
  options?: { signal?: AbortSignal },
) {
  if (isTauri()) return invoke<Snapshot>("get_history_snapshot", { board, date })
  const key = `${board}:${date}`
  const cached = webHistoryCache.get(key)
  return httpWithEtag<Snapshot>(
    `/api/history/snapshot?board=${board}&date=${encodeURIComponent(date)}`,
    cached,
    options?.signal,
  ).then(({ data, etag }) => {
    if (etag && data) {
      if (webHistoryCache.size >= MAX_WEB_HISTORY_CACHE && !webHistoryCache.has(key)) {
        const oldest = webHistoryCache.keys().next().value
        if (oldest) webHistoryCache.delete(oldest)
      }
      webHistoryCache.set(key, { etag, data })
    }
    return data
  })
}

export function getDailyQuotes(date: string) {
  if (isTauri()) return invoke<DailyQuotes>("get_daily_quotes", { date })
  return http<DailyQuotes>(`/api/quotes/daily?date=${encodeURIComponent(date)}`)
}

export function checkUpdate(force = false) {
  if (isTauri()) return invoke<UpdateCheck>("check_update", { force })
  return http<UpdateCheck>(`/api/update?force=${force ? 1 : 0}`)
}

export function listReleaseHistory() {
  if (isTauri()) return invoke<ReleaseInfo[]>("list_releases")
  return http<ReleaseInfo[]>("/api/update/history")
}

export async function openReleasePage(url?: string) {
  if (isTauri()) return invoke<void>("open_release_page", { url: url ?? null })
  if (url) {
    const trimmed = url.trim()
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error("链接格式不合法")
    }
    window.open(trimmed, "_blank", "noopener,noreferrer")
    return
  }
  const data = await http<{ url?: string }>("/api/update/open", {
    method: "POST",
    body: JSON.stringify({ url: "" }),
  })
  if (data?.url && /^https?:\/\//i.test(data.url.trim())) {
    window.open(data.url.trim(), "_blank", "noopener,noreferrer")
  }
}

export async function installUpdate() {
  if (isTauri()) return invoke<string>("install_update")
  const data = await http<{ path: string }>("/api/update/install", { method: "POST" })
  const url = data.path?.trim()
  if (url) {
    if (!/^https?:\/\//i.test(url)) throw new Error("安装包链接格式不合法")
    window.open(url, "_blank", "noopener,noreferrer")
  }
  return url ?? ""
}

export function onAppLog(
  handler: (entry: AppLogEntry) => void,
  options?: { pollIntervalMs?: number; initialEntries?: AppLogEntry[] },
): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<AppLogEntry>("app-log", (e) => handler(e.payload))
  }
  let lastTs = 0
  let seenAtLastTs = new Set<string>()
  let primed = false
  let stopped = false
  let inFlight = false
  const entryKey = (entry: AppLogEntry) => `${entry.level}\0${entry.source}\0${entry.message}`
  if (options?.initialEntries) {
    primed = true
    for (const entry of options.initialEntries) {
      if (entry.ts > lastTs) {
        lastTs = entry.ts
        seenAtLastTs = new Set([entryKey(entry)])
      } else if (entry.ts === lastTs) {
        seenAtLastTs.add(entryKey(entry))
      }
    }
  }

  const tick = async () => {
    if (stopped || inFlight || (typeof document !== "undefined" && document.hidden)) return
    inFlight = true
    try {
      const rows = await getAppLogs(80)
      if (stopped) return
      if (!primed) {
        primed = true
        for (const entry of rows) {
          if (entry.ts > lastTs) {
            lastTs = entry.ts
            seenAtLastTs = new Set([entryKey(entry)])
          } else if (entry.ts === lastTs) {
            seenAtLastTs.add(entryKey(entry))
          }
        }
        return
      }
      for (const entry of rows) {
        if (entry.ts > lastTs) {
          lastTs = entry.ts
          seenAtLastTs = new Set([entryKey(entry)])
          handler(entry)
        } else if (entry.ts === lastTs) {
          const key = entryKey(entry)
          if (!seenAtLastTs.has(key)) {
            seenAtLastTs.add(key)
            handler(entry)
          }
        }
      }
    } catch {
      // 轮询失败时保持静默
    } finally {
      inFlight = false
    }
  }
  void tick()
  const intervalMs = Math.max(400, options?.pollIntervalMs ?? 1200)
  const id = window.setInterval(() => {
    void tick()
  }, intervalMs)
  const onVisible = () => {
    if (!document.hidden) void tick()
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisible)
  }
  return Promise.resolve(() => {
    stopped = true
    window.clearInterval(id)
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisible)
    }
  })
}
