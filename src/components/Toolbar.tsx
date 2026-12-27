import { memo } from "react"
import { isDeepseekConfigured } from "../api"
import type { AppPage, SettingsView, UpdateCheck } from "../types"
import { RelativeTime } from "./RelativeTime"

type Props = {
  settings: SettingsView | null
  page: AppPage
  watchCount: number
  watchAlertCount?: number
  autoRefreshBadge?: string | null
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
  watchCount,
  watchAlertCount = 0,
  autoRefreshBadge = null,
  autoRefreshActive = false,
  onPageChange,
  updatedAt,
  refreshing,
  refreshLabel = "刷新行情",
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
  const boardSubtitle =
    page === "watch"
      ? "本机记录 · 自选日期、价格与原因"
      : page === "zt"
        ? "本机行情库 · 连板接力"
        : page === "jjzt"
          ? "昨日涨停 · 今开2%–8% 弱转强"
          : "本机行情库 · 动能多头"

  const deepseekReady = isDeepseekConfigured(settings)

  return (
    <header className="top-nav">
      <div className="brand-section">
        <div className="brand-badge" title="短线天梯工作台">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 3v18h18" />
            <path d="m7 15 4-4 4 4 6-6" />
            <path d="M17 9h4v4" />
          </svg>
        </div>
        <div className="brand-title-wrap">
          <div className="brand-header-row">
            <h1>{page === "watch" ? "自选池" : page === "zt" ? "涨停天梯" : page === "jjzt" ? "昨日涨停" : "连涨天梯"}</h1>
            {settings?.version ? <span className="version-pill">v{settings.version}</span> : null}
          </div>
          <div className="brand-desc">{boardSubtitle}</div>
        </div>

        {/* 现代分段选择器 (Segmented Control) */}
        <nav className="board-tabs" aria-label="行情榜单切换">
          <button
            type="button"
            aria-current={page === "lxsz" ? "page" : undefined}
            className={page === "lxsz" ? "on" : ""}
            onClick={() => onPageChange("lxsz")}
          >
            <span className="tab-dot" aria-hidden="true" />
            <span>连涨天梯</span>
          </button>
          <button
            type="button"
            aria-current={page === "zt" ? "page" : undefined}
            className={page === "zt" ? "on" : ""}
            onClick={() => onPageChange("zt")}
          >
            <span className="tab-dot" aria-hidden="true" />
            <span>涨停连板</span>
          </button>
          <button
            type="button"
            aria-current={page === "jjzt" ? "page" : undefined}
            className={page === "jjzt" ? "on" : ""}
            onClick={() => onPageChange("jjzt")}
          >
            <span className="tab-dot" aria-hidden="true" />
            <span>昨日涨停</span>
          </button>
          <button
            type="button"
            aria-current={page === "watch" ? "page" : undefined}
            className={page === "watch" ? "on" : ""}
            onClick={() => onPageChange("watch")}
          >
            <span className="tab-dot" aria-hidden="true" />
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

      <div className="nav-actions">
        {/* DeepSeek 智能模型状态微胶囊 */}
        <button
          type="button"
          className={`provider-chip ${deepseekReady ? "ok" : "warn"}`}
          onClick={onOpenDeepseekSettings ?? onOpenSettings}
          title={
            deepseekReady
              ? `AI 已就绪（模型: ${settings?.deepseekModel || "deepseek-chat"}）点击配置`
              : "点击配置 DeepSeek API Key 开启 AI 分析"
          }
        >
          <span className="status-dot" aria-hidden="true" />
          <div className="chip-content">
            <span className="chip-title">DeepSeek</span>
            <span className="chip-sub">
              {deepseekReady
                ? settings?.deepseekModel || "已配置"
                : "未配置"}
            </span>
          </div>
        </button>

        {/* 刷新与时效面板 */}
        <div className="refresh-panel">
          <div className="refresh-meta">
            <span className="refresh-label">
              同步
              {autoRefreshBadge ? (
                <em className={`auto-refresh-pill${autoRefreshActive ? " is-live" : ""}`}>
                  {autoRefreshBadge}
                </em>
              ) : null}
            </span>
            <RelativeTime value={updatedAt} />
          </div>
          {refreshing && cancelable ? (
            <button
              type="button"
              className="refresh-btn is-cancel"
              onClick={onCancel}
              title="停止当前抓取"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
              <span>停止</span>
            </button>
          ) : (
            <button
              type="button"
              className={`refresh-btn${refreshing ? " is-loading" : ""}`}
              onClick={onRefresh}
              disabled={refreshing}
              title={page === "watch" ? "刷新自选股票的当前现价" : "重新抓取榜单与东财实时行情"}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                <path d="M16 16h5v5" />
              </svg>
              <span>{refreshing ? "刷新中" : refreshLabel}</span>
            </button>
          )}
        </div>

        {/* 版本更新提醒 */}
        {update?.available ? (
          <button type="button" className="btn update-chip" onClick={onOpenAbout} title="发现新版本，点击查看">
            <span className="update-pulse-dot" />
            v{update.latestVersion}
          </button>
        ) : null}

        {/* 设置面板唤起 */}
        <button type="button" className="btn icon-btn" onClick={onOpenSettings} title="偏好设置 (S)" aria-label="偏好设置">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        {/* 深浅主题切换 */}
        <button
          type="button"
          className="theme-toggle-btn"
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换为明亮浅色" : "切换为深邃暗夜"}
          aria-label="切换深浅主题"
        >
          {theme === "dark" ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="16" height="16">
              <circle cx="12" cy="12" r="5" />
              <line x1="12" y1="1" x2="12" y2="3" />
              <line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" />
              <line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="16" height="16">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
      </div>
    </header>
  )
})
