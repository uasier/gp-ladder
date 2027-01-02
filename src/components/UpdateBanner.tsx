import { memo } from "react"
import type { UpdateCheck } from "../types"

type Props = {
  info: UpdateCheck | null
  installing: boolean
  onView: () => void
  onInstall: () => void
  onOpenRelease?: (url?: string) => void
  onLater: () => void
  onSkipVersion?: () => void
}

export const UpdateBanner = memo(function UpdateBanner({
  info,
  installing,
  onView,
  onInstall,
  onOpenRelease,
  onLater,
  onSkipVersion,
}: Props) {
  if (!info?.available) return null
  const handlePrimary = () => {
    if (!info.assetUrl && onOpenRelease) {
      onOpenRelease(info.htmlUrl)
      return
    }
    onInstall()
  }
  return (
    <div className="refresh-banner is-visible update-banner" role="status">
      <span>
        发现新版本 {info.latestVersion}
        <span className="muted">（当前 {info.currentVersion}）</span>
      </span>
      <span className="update-banner-actions">
        <button type="button" className="btn" onClick={onView}>
          查看说明
        </button>
        <button type="button" className="btn primary" disabled={installing} onClick={handlePrimary}>
          {installing ? "正在下载…" : info.assetUrl ? "下载安装包" : "打开发布页"}
        </button>
        <button type="button" className="btn" onClick={onLater} title="本次会话暂不提示，下次启动再提醒">
          稍后
        </button>
        {onSkipVersion ? (
          <button
            type="button"
            className="btn"
            onClick={onSkipVersion}
            title={`不再提示 v${info.latestVersion} 更新`}
          >
            跳过此版
          </button>
        ) : null}
      </span>
    </div>
  )
})
