/** 复制文本到剪贴板：优先使用 Clipboard API，非 HTTPS / LAN 网页环境下自动回退到 execCommand。 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 某些非安全上下文或权限受限时走回退
    }
  }
  if (typeof document === "undefined") return false
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.style.position = "fixed"
  area.style.top = "-9999px"
  area.style.left = "-9999px"
  area.style.opacity = "0"
  document.body.appendChild(area)
  try {
    area.select()
    area.setSelectionRange(0, text.length)
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    area.remove()
    if (prevActive && prevActive.isConnected) {
      prevActive.focus({ preventScroll: true })
    }
  }
}
