import React, { Component, type ErrorInfo, type ReactNode } from "react"
import ReactDOM from "react-dom/client"
import App from "./App"
import { PHONE_UI_MAX_WIDTH, applyMobileClass } from "./platform"
import "./ladder.css"
import "./styles.css"

function syncMobileClass() {
  applyMobileClass(document.documentElement, navigator.userAgent, window.innerWidth)
}

syncMobileClass()
if (typeof window.matchMedia === "function") {
  window.matchMedia(`(max-width: ${PHONE_UI_MAX_WIDTH}px)`).addEventListener("change", syncMobileClass)
} else {
  window.addEventListener("resize", syncMobileClass, { passive: true })
}

type BoundaryState = { error: string | null }

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error: error?.message || "页面渲染发生异常" }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("AppErrorBoundary", error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, maxWidth: 520, margin: "12vh auto", textAlign: "center" }}>
          <h2>界面遇到意外错误</h2>
          <p style={{ opacity: 0.75, wordBreak: "break-word" }}>{this.state.error}</p>
          <button
            type="button"
            className="btn primary"
            onClick={() => window.location.reload()}
          >
            重新加载界面
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
)
