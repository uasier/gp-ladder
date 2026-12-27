import { useSyncExternalStore } from "react"
import { PHONE_UI_MAX_WIDTH, isMobileUserAgent, isPhoneUi } from "../platform"

const MOBILE_QUERY = `(max-width: ${PHONE_UI_MAX_WIDTH}px)`

function getSnapshot(): boolean {
  if (typeof window === "undefined") return false
  if (isMobileUserAgent(navigator.userAgent)) return true
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(MOBILE_QUERY).matches
  }
  return isPhoneUi(navigator.userAgent, window.innerWidth)
}

function subscribe(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || isMobileUserAgent(navigator.userAgent)) {
    return () => {}
  }
  if (typeof window.matchMedia === "function") {
    const mql = window.matchMedia(MOBILE_QUERY)
    mql.addEventListener("change", onStoreChange)
    return () => mql.removeEventListener("change", onStoreChange)
  }
  window.addEventListener("resize", onStoreChange, { passive: true })
  return () => window.removeEventListener("resize", onStoreChange)
}

/** 响应式移动端判定：基于 matchMedia 断点事件，无 resize 抖动。 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}
