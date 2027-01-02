import { memo, type RefObject } from "react"
import { isDeepseekConfigured } from "../api"
import type { AppPage, SettingsView, UpdateCheck } from "../types"
import { AutoRefreshText } from "./AutoRefreshText"
import { BrandIcon } from "./BrandIcon"
import { RelativeTime } from "./RelativeTime"

type Props = {
  settings: SettingsView | null
  page: AppPage
  strategyCount?: number
  watchCount: number
  watchAlertCount?: number
  keyword?: string
  onKeywordChange?: (value: string) => void
  onSearchEnter?: () => void
  keywordRef?: RefObject<HTMLInputElement | null>
  pickCandidateCount?: number
  pickLoading?: boolean
  onPickStocks?: () => void
  onOpenSectorHeat?: () => void
  canHistory?: boolean
  historyDate?: string | null
  historyLoading?: boolean
  onToggleHistory?: () => void
  aiHistoryCount?: number
  onOpenAiHistory?: () => void
  autoRefreshBadge?: string | null
  autoRefreshDueAt?: number | null
  autoRefreshActive?: boolean
  onPageChange: (page: AppPage) => void
  updatedAt: string | null
  refreshing: boolean
  refreshLabel?: string
  cancelable?: boolean
  onRefresh: () => void
  onCancel: () => void
  onOpenSettings: () => void
  onOpenDeepseekSettings?: () => void
  onOpenAbout: () => void
  theme: "dark" | "light"
  onToggleTheme: () => void
  update: UpdateCheck | null
}

export const Toolbar = memo(function Toolbar({
  settings,
  page,
  strategyCount = 0,
  watchCount,
  watchAlertCount = 0,
  keyword = "",
  onKeywordChange,
  onSearchEnter,
  keywordRef,
  pickCandidateCount = 0,
  pickLoading = false,
  onPickStocks,
  onOpenSectorHeat,
  canHistory = false,
  historyDate = null,
  historyLoading = false,
  onToggleHistory,
  aiHistoryCount = 0,
  onOpenAiHistory,
  autoRefreshBadge = null,
  autoRefreshDueAt = null,
  autoRefreshActive = false,
  onPageChange,
  updatedAt,
  refreshing,
  refreshLabel = "刷新",
  cancelable = true,
  onRefresh,
  onCancel,
  onOpenSettings,
  onOpenDeepseekSettings,
  onOpenAbout,
  theme,
  onToggleTheme,
  update,
}: Props) {
  const deepseekReady = isDeepseekConfigured(settings)
  const isWatch = page === "watch"

  return (
    <header className="top-nav">
      <div className="brand-section">
        <div className="brand-mark" title="连涨天梯 · 短线行情终端">
          <span className="brand-badge" aria-hidden="true">
            <BrandIcon size={24} />
          </span>
          <h1 className="brand-name">连涨天梯</h1>
          {settings?.version ? <span className="version-pill">{settings.version}</span> : null}
        </div>

        <span className="nav-sep" aria-hidden="true" />

        <nav className="board-tabs" aria-label="行情榜单切换">
          <button
            type="button"
            aria-current={page === "lxsz" ? "page" : undefined}
            className={page === "lxsz" ? "on" : ""}
            onClick={() => onPageChange("lxsz")}
          >
            连涨
          </button>
          <button
            type="button"
            aria-current={page === "zt" ? "page" : undefined}
            className={page === "zt" ? "on" : ""}
            onClick={() => onPageChange("zt")}
          >
            涨停
          </button>
          <button
            type="button"
            aria-current={page === "strategy" ? "page" : undefined}
            className={page === "strategy" ? "on" : ""}
            onClick={() => onPageChange("strategy")}
          >
            <span>策略</span>
            {strategyCount > 0 ? <em className="tab-count">{strategyCount > 99 ? "99+" : strategyCount}</em> : null}
          </button>
          <button
            type="button"
            aria-current={page === "watch" ? "page" : undefined}
            className={page === "watch" ? "on" : ""}
            onClick={() => onPageChange("watch")}
          >
            <span>自选池</span>
            {watchCount > 0 ? <em className="tab-count">{watchCount > 99 ? "99+" : watchCount}</em> : null}
            {watchAlertCount > 0 ? (
              <em
                className="tab-alert-badge"
                title={`有 ${watchAlertCount} 只自选触发目标价或止损价提醒`}
              >
                {watchAlertCount > 9 ? "9+" : watchAlertCount}
              </em>
            ) : null}
          </button>
        </nav>
      </div>

      {!isWatch && onKeywordChange ? (
        <div className="top-search-wrap">
          <span className="search-icon" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </span>
          <input
            ref={keywordRef}
            type="search"
            aria-label="搜索股票简称或 6 位代码"
            placeholder="搜索简称 / 代码…"
            value={keyword}
            onChange={(e) => onKeywordChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === "Escape") {
                e.preventDefault()
                e.stopPropagation()
                if (keyword) {
                  onKeywordChange("")
                } else {
                  e.currentTarget.blur()
                }
              } else if (e.key === "Enter") {
                e.preventDefault()
                e.currentTarget.blur()
                onSearchEnter?.()
              }
            }}
            autoComplete="off"
            spellCheck={false}
          />
          {keyword ? (
            <button
              type="button"
              className="search-clear-btn"
              onClick={() => {
                onKeywordChange("")
                keywordRef?.current?.focus()
              }}
              title="清空搜索"
              aria-label="清空搜索"
            >
              ✕
            </button>
          ) : (
            <span className="search-kbd" title="按 / 快速搜索">/</span>
          )}
        </div>
      ) : null}

      <div className="nav-actions">
        {!isWatch && onPickStocks ? (
          <button
            type="button"
            className={`nav-tool-btn is-ai${pickLoading ? " is-loading" : ""}`}
            aria-busy={pickLoading || undefined}
            disabled={!pickLoading && pickCandidateCount === 0}
            onClick={onPickStocks}
            title={
              pickLoading
                ? "查看 AI 选股进度"
                : pickCandidateCount > 0
                  ? `从当前 ${pickCandidateCount} 只候选中执行 DeepSeek 快速选股`
                  : "当前无候选股票"
            }
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z" />
            </svg>
            <span>{pickLoading ? "选股中…" : "AI 选股"}</span>
          </button>
        ) : null}

        {!isWatch && onOpenSectorHeat ? (
          <button
            type="button"
            className="nav-tool-btn"
            onClick={onOpenSectorHeat}
            title="板块热度与领涨龙头透视"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M18 20V10" />
              <path d="M12 20V4" />
              <path d="M6 20v-6" />
            </svg>
            <span className="nav-tool-label-hide-md">热度</span>
          </button>
        ) : null}

        {!isWatch && canHistory && onToggleHistory ? (
          <button
            type="button"
            className={`nav-tool-btn${historyDate ? " is-active" : ""}`}
            aria-pressed={Boolean(historyDate)}
            disabled={historyLoading && !historyDate}
            onClick={onToggleHistory}
            title={
              historyLoading && !historyDate
                ? "正在加载历史交易日…"
                : historyDate
                  ? `正在回溯 ${historyDate}，点击退出`
                  : "回溯本地历史交易日天梯"
            }
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
            {historyDate ? (
              <span className="font-mono">{historyDate.slice(5)}</span>
            ) : (
              <span className="nav-tool-label-hide-md">
                {historyLoading ? "加载中" : "回溯"}
              </span>
            )}
          </button>
        ) : null}

        {onOpenAiHistory ? (
          <button
            type="button"
            className="nav-tool-btn"
            onClick={onOpenAiHistory}
            title="AI 复盘历史档案与多股并排对比"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
            </svg>
            <span className="nav-tool-label-hide-md">档案</span>
            {aiHistoryCount > 0 ? <span className="nav-tool-count">{aiHistoryCount}</span> : null}
          </button>
        ) : null}

        <div className="refresh-cluster">
          <span className="refresh-time-text" title="最近一次数据同步时间">
            <RelativeTime value={updatedAt} />
          </span>
          {autoRefreshBadge || autoRefreshDueAt != null ? (
            <em className={`auto-refresh-pill${autoRefreshActive ? " is-live" : ""}`}>
              <AutoRefreshText dueAt={autoRefreshDueAt} fallback={autoRefreshBadge || ""} />
            </em>
          ) : null}
          {refreshing && cancelable ? (
            <button
              type="button"
              className="refresh-btn is-cancel"
              onClick={onCancel}
              title="停止当前抓取"
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              className={`refresh-btn${refreshing ? " is-loading" : ""}`}
              onClick={onRefresh}
              disabled={refreshing}
              title={isWatch ? "刷新自选股票现价 (R)" : "抓取最新榜单与实时行情 (R)"}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                <path d="M16 16h5v5" />
              </svg>
              <span>{refreshing ? "同步中" : refreshLabel}</span>
            </button>
          )}
        </div>

        {update?.available ? (
          <button type="button" className="btn update-chip" style={{ height: 28, padding: "0 8px", fontSize: 11.5 }} onClick={onOpenAbout} title="发现新版本，点击查看">
            v{update.latestVersion}
          </button>
        ) : null}

        <button
          type="button"
          className="nav-icon-btn"
          onClick={onOpenDeepseekSettings ?? onOpenSettings}
          title={
            deepseekReady
              ? `DeepSeek 已就绪 (${settings?.deepseekModel || "deepseek-chat"}) · 点击配置`
              : "DeepSeek 未配置 · 点击填写 API Key"
          }
          aria-label="DeepSeek 模型配置"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="4" y="4" width="16" height="16" rx="3" />
            <path d="M9 9h6v6H9z" />
          </svg>
          <span className={`nav-status-dot ${deepseekReady ? "ok" : "warn"}`} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="nav-icon-btn"
          onClick={onOpenSettings}
          title="系统与抓取设置 (S)"
          aria-label="系统设置"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        <button
          type="button"
          className="nav-icon-btn"
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换浅色纸面主题 (T)" : "切换深色终端主题 (T)"}
          aria-label="切换深浅主题"
        >
          {theme === "dark" ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="4.5" />
              <line x1="12" y1="2" x2="12" y2="4" />
              <line x1="12" y1="20" x2="12" y2="22" />
              <line x1="4.93" y1="4.93" x2="6.34" y2="6.34" />
              <line x1="17.66" y1="17.66" x2="19.07" y2="19.07" />
              <line x1="2" y1="12" x2="4" y2="12" />
              <line x1="20" y1="12" x2="22" y2="12" />
              <line x1="4.93" y1="19.07" x2="6.34" y2="17.66" />
              <line x1="17.66" y1="6.34" x2="19.07" y2="4.93" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
      </div>
    </header>
  )
})
