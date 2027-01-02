import { isTauri } from "./api"
import { isAndroidUserAgent } from "./platform"
import { buildTonghuashunAppUrl, buildTonghuashunPageUrl } from "./stock"

async function openUrl(url: string): Promise<void> {
  const { openUrl: open } = await import("@tauri-apps/plugin-opener")
  await open(url)
}

function openPageInNewTab(url: string) {
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.target = "_blank"
  anchor.rel = "noopener noreferrer"
  anchor.style.display = "none"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

/** 手机端打开同花顺个股页：已安装则进 App 行情，否则打开手机网页。 */
export async function openTonghuashunStock(code: string): Promise<void> {
  const pageUrl = buildTonghuashunPageUrl(code)
  const appUrl = buildTonghuashunAppUrl(code)
  if (pageUrl === "#" && !appUrl) return

  if (isTauri()) {
    if (appUrl) {
      try {
        await openUrl(appUrl)
        return
      } catch {
        // 未安装同花顺，或系统拒绝唤起。
      }
    }
    if (pageUrl !== "#") {
      try {
        await openUrl(pageUrl)
      } catch {
        // 系统无可用浏览器时静默忽略
      }
    }
    return
  }

  // 安卓浏览器先尝试静默唤起 App；仅在页面未切到后台时回退网页，避免同时抢占导航。
  if (appUrl && isAndroidUserAgent(navigator.userAgent)) {
    let backgrounded = false
    const onHide = () => {
      if (document.hidden) backgrounded = true
    }
    document.addEventListener("visibilitychange", onHide, { once: true })
    window.location.href = appUrl
    if (pageUrl !== "#") {
      window.setTimeout(() => {
        document.removeEventListener("visibilitychange", onHide)
        // 延迟 900ms 后已失去浏览器临时手势激活，window.location.assign 避免被移动端弹窗拦截器静默拦截。
        if (!backgrounded && !document.hidden) window.location.assign(pageUrl)
      }, 900)
    }
    return
  }

  if (pageUrl !== "#") openPageInNewTab(pageUrl)
}
