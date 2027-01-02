import { useEffect, useRef, useState } from "react"
import { isDeepseekConfigured, listReleaseHistory, testDeepseek } from "../api"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import { errorMessage } from "../storage"
import { BrandIcon } from "./BrandIcon"
import "./SettingsModal.css"
import {
  DEFAULT_ANALYSIS_PROMPT,
  DEFAULT_JJZT_ANALYSIS_PROMPT,
  DEFAULT_JJZT_SCORE_PROMPT,
  DEFAULT_SCORE_PROMPT,
  DEFAULT_STOCK_PICK_PROMPT,
  STOCK_PICK_SCENE,
  STOCK_PICK_VARIABLES,
  DEFAULT_ZT_ANALYSIS_PROMPT,
  DEFAULT_ZT_SCORE_PROMPT,
  SCENE_CONFIGS,
  type PromptKind,
  type PromptScene,
  type PromptEditorScene,
} from "../prompt"
import { formatReleaseDate, shouldOpenRelease } from "../releaseHistory"
import type { ReleaseInfo, SettingsView, UpdateCheck } from "../types"

type Tab = "crawl" | "deepseek" | "about"

type Props = {
  open: boolean
  settings: SettingsView | null
  saving: boolean
  initialTab?: Tab
  initialPromptScene?: PromptEditorScene
  update: UpdateCheck | null
  updateChecking: boolean
  updateInstalling: boolean
  updateError: string | null
  onClose: () => void
  onSave: (patch: {
    maxPages: number
    deepseekApiKey?: string
    deepseekBaseUrl: string
    deepseekModel: string
    analysisPrompt: string
    scorePrompt: string
    ztAnalysisPrompt?: string
    ztScorePrompt?: string
    jjztAnalysisPrompt?: string
    jjztScorePrompt?: string
    stockPickPrompt: string
  }) => Promise<void>
  onCheckUpdate: () => void
  onOpenRelease: (url?: string) => void
  onInstallUpdate: () => void
  onExportBackup?: () => Promise<string>
  onImportBackup?: (rawJson: string) => Promise<{ message: string; nextSettings?: SettingsView | null } | string>
}

export function SettingsModal({
  open,
  settings,
  saving,
  initialTab = "crawl",
  initialPromptScene = "lxsz",
  update,
  updateChecking,
  updateInstalling,
  updateError,
  onClose,
  onSave,
  onCheckUpdate,
  onOpenRelease,
  onInstallUpdate,
  onExportBackup,
  onImportBackup,
}: Props) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupFeedback, setBackupFeedback] = useState<{ ok: boolean; message: string } | null>(null)
  const [pendingBackup, setPendingBackup] = useState<{ raw: string; summary: string } | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [confirmResetAll, setConfirmResetAll] = useState(false)
  const backupFileRef = useRef<HTMLInputElement>(null)
  const backdropDownRef = useRef(false)
  const [maxPagesText, setMaxPagesText] = useState("0")
  const [apiKey, setApiKey] = useState("")
  const [clearSavedKey, setClearSavedKey] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [baseUrl, setBaseUrl] = useState("https://api.deepseek.com")
  const [model, setModel] = useState("deepseek-chat")

  // 场景与提示词状态
  const [activeScene, setActiveScene] = useState<PromptEditorScene>(initialPromptScene)
  const [activeKind, setActiveKind] = useState<PromptKind>("analysis")

  // 各场景独立提示词
  const [prompts, setPrompts] = useState({
    lxszAnalysis: DEFAULT_ANALYSIS_PROMPT,
    lxszScore: DEFAULT_SCORE_PROMPT,
    ztAnalysis: DEFAULT_ZT_ANALYSIS_PROMPT,
    ztScore: DEFAULT_ZT_SCORE_PROMPT,
    jjztAnalysis: DEFAULT_JJZT_ANALYSIS_PROMPT,
    jjztScore: DEFAULT_JJZT_SCORE_PROMPT,
    stockPick: DEFAULT_STOCK_PICK_PROMPT,
  })

  // 连通性测试状态
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const testReqId = useRef(0)
  const mountedRef = useRef(true)
  const wasOpen = useRef(false)
  const focusTimer = useRef<number | null>(null)

  const [history, setHistory] = useState<ReleaseInfo[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyRetryNonce, setHistoryRetryNonce] = useState(0)

  const panelRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const baseUrlRef = useRef<HTMLInputElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const confirmContinueBtnRef = useRef<HTMLButtonElement>(null)
  const isMobile = useIsMobile()

  useDialogFocus(open, panelRef, closeBtnRef)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      testReqId.current += 1
      if (focusTimer.current != null) window.clearTimeout(focusTimer.current)
    }
  }, [])

  const wasOpenTabRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenTabRef.current = false
      return
    }
    if (wasOpenTabRef.current) return
    wasOpenTabRef.current = true
    setTab(initialTab)
    setActiveScene(initialPromptScene)
    setActiveKind("analysis")
    setShowKey(false)
    setConfirmDiscard(false)
    setConfirmResetAll(false)
    setPendingBackup(null)
  }, [open, initialTab, initialPromptScene])

  useEffect(() => {
    if (!open) {
      wasOpen.current = false
      testReqId.current += 1
      return
    }
    if (wasOpen.current || !settings) return
    wasOpen.current = true
    setMaxPagesText(String(Math.max(0, Math.floor(settings.maxPages || 0))))
    setApiKey("")
    setClearSavedKey(false)
    setBaseUrl(settings.deepseekBaseUrl || "https://api.deepseek.com")
    setModel(settings.deepseekModel || "deepseek-chat")
    setPrompts({
      lxszAnalysis: settings.analysisPrompt || DEFAULT_ANALYSIS_PROMPT,
      lxszScore: settings.scorePrompt || DEFAULT_SCORE_PROMPT,
      ztAnalysis: settings.ztAnalysisPrompt || DEFAULT_ZT_ANALYSIS_PROMPT,
      ztScore: settings.ztScorePrompt || DEFAULT_ZT_SCORE_PROMPT,
      jjztAnalysis: settings.jjztAnalysisPrompt || DEFAULT_JJZT_ANALYSIS_PROMPT,
      jjztScore: settings.jjztScorePrompt || DEFAULT_JJZT_SCORE_PROMPT,
      stockPick: settings.stockPickPrompt || DEFAULT_STOCK_PICK_PROMPT,
    })
    setTestResult(null)
    setSaveError(null)
    setBackupFeedback(null)
  }, [open, settings])

  useEffect(() => {
    if (!open || tab !== "about") return
    let cancelled = false
    setHistoryLoading(true)
    setHistoryError(null)
    listReleaseHistory()
      .then((rows) => {
        if (cancelled) return
        setHistory(rows)
        setHistoryLoading(false)
      })
      .catch((e) => {
        if (cancelled) return
        setHistoryError(errorMessage(e, "获取更新历史失败"))
        setHistoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, tab, update?.latestVersion, historyRetryNonce])

  const current = update?.currentVersion || settings?.version || "0.1.0"
  const latest = update?.latestVersion || current

  // 当前场景与提示词提取
  const currentSceneConfig = activeScene === "pick" ? STOCK_PICK_SCENE : SCENE_CONFIGS[activeScene]
  const promptKey = activeScene === "pick" ? "stockPick" : `${activeScene}${activeKind === "analysis" ? "Analysis" : "Score"}` as keyof typeof prompts
  const currentPromptText = prompts[promptKey]
  const defaultPromptText =
    activeScene === "pick" || activeKind === "analysis" ? currentSceneConfig.defaultAnalysis : currentSceneConfig.defaultScore
  const isCustomized = currentPromptText.trim() !== defaultPromptText.trim()

  function updateCurrentPrompt(value: string) {
    setPrompts((prev) => ({
      ...prev,
      [promptKey]: value,
    }))
  }

  function handleResetCurrentPrompt() {
    updateCurrentPrompt(defaultPromptText)
  }

  function handleResetCurrentScene() {
    if (activeScene === "pick") {
      updateCurrentPrompt(DEFAULT_STOCK_PICK_PROMPT)
      return
    }
    setPrompts((prev) => ({
      ...prev,
      [`${activeScene}Analysis`]: currentSceneConfig.defaultAnalysis,
      [`${activeScene}Score`]: currentSceneConfig.defaultScore,
    }))
  }

  function handleResetAllScenes() {
    setPrompts({
      lxszAnalysis: DEFAULT_ANALYSIS_PROMPT,
      lxszScore: DEFAULT_SCORE_PROMPT,
      ztAnalysis: DEFAULT_ZT_ANALYSIS_PROMPT,
      ztScore: DEFAULT_ZT_SCORE_PROMPT,
      jjztAnalysis: DEFAULT_JJZT_ANALYSIS_PROMPT,
      jjztScore: DEFAULT_JJZT_SCORE_PROMPT,
      stockPick: DEFAULT_STOCK_PICK_PROMPT,
    })
  }

  function insertVariable(varText: string) {
    const el = textareaRef.current
    if (!el) {
      updateCurrentPrompt(currentPromptText + varText)
      return
    }
    const start = el.selectionStart ?? currentPromptText.length
    const end = el.selectionEnd ?? currentPromptText.length
    const nextText = currentPromptText.substring(0, start) + varText + currentPromptText.substring(end)
    updateCurrentPrompt(nextText)
    if (focusTimer.current != null) window.clearTimeout(focusTimer.current)
    focusTimer.current = window.setTimeout(() => {
      el.focus()
      el.setSelectionRange(start + varText.length, start + varText.length)
    }, 0)
  }

  const hasSavedKey = Boolean(settings?.hasDeepseekKey) && !clearSavedKey
  const canTestKey = Boolean(apiKey.trim() || hasSavedKey || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(baseUrl.trim()))

  async function handleTestConnection() {
    if (!canTestKey) {
      setTestResult({ ok: false, message: "请先填写 API Key（本机 Ollama 等服务可留空）" })
      return
    }
    const cleanUrl = baseUrl.trim()
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      setTestResult({ ok: false, message: "API 接口地址需以 http:// 或 https:// 开头" })
      return
    }
    const reqId = ++testReqId.current
    setTesting(true)
    setTestResult(null)
    try {
      const msg = await testDeepseek({
        apiKey: apiKey.trim(),
        baseUrl: cleanUrl,
        model: model.trim(),
      })
      if (!mountedRef.current || reqId !== testReqId.current) return
      setTestResult({ ok: true, message: msg || "连接成功！接口响应正常" })
    } catch (e) {
      if (!mountedRef.current || reqId !== testReqId.current) return
      setTestResult({ ok: false, message: errorMessage(e, "连接测试失败") })
    } finally {
      if (mountedRef.current && reqId === testReqId.current) setTesting(false)
    }
  }

  const deepseekReady = isDeepseekConfigured(settings)
  const parsedMaxPages = Math.min(1000, Math.max(0, Math.floor(Number(maxPagesText.trim()) || 0)))
  const tabOrder: Tab[] = ["crawl", "deepseek", "about"]
  const sceneOrder: PromptEditorScene[] = [...(Object.keys(SCENE_CONFIGS) as PromptScene[]), "pick"]

  const isDirty = Boolean(
    settings &&
      (parsedMaxPages !== Math.max(0, Math.floor(settings.maxPages || 0)) ||
        apiKey.trim() !== "" ||
        clearSavedKey ||
        baseUrl.trim() !== (settings.deepseekBaseUrl || "https://api.deepseek.com").trim() ||
        model.trim() !== (settings.deepseekModel || "deepseek-chat").trim() ||
        prompts.lxszAnalysis !== (settings.analysisPrompt || DEFAULT_ANALYSIS_PROMPT) ||
        prompts.lxszScore !== (settings.scorePrompt || DEFAULT_SCORE_PROMPT) ||
        prompts.ztAnalysis !== (settings.ztAnalysisPrompt || DEFAULT_ZT_ANALYSIS_PROMPT) ||
        prompts.ztScore !== (settings.ztScorePrompt || DEFAULT_ZT_SCORE_PROMPT) ||
        prompts.jjztAnalysis !== (settings.jjztAnalysisPrompt || DEFAULT_JJZT_ANALYSIS_PROMPT) ||
        prompts.jjztScore !== (settings.jjztScorePrompt || DEFAULT_JJZT_SCORE_PROMPT) ||
        prompts.stockPick !== (settings.stockPickPrompt || DEFAULT_STOCK_PICK_PROMPT)),
  )

  function requestClose() {
    if (saving || backupBusy) return
    if (isDirty) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }

  useEffect(() => {
    if (!isDirty && confirmDiscard) {
      setConfirmDiscard(false)
    }
  }, [isDirty, confirmDiscard])

  useEffect(() => {
    if (confirmDiscard) {
      confirmContinueBtnRef.current?.focus({ preventScroll: true })
    }
  }, [confirmDiscard])

  const escStateRef = useRef({
    confirmDiscard,
    confirmResetAll,
    pendingBackup: Boolean(pendingBackup),
    saving,
    backupBusy,
    requestClose,
  })
  escStateRef.current = {
    confirmDiscard,
    confirmResetAll,
    pendingBackup: Boolean(pendingBackup),
    saving,
    backupBusy,
    requestClose,
  }

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopImmediatePropagation()
      const cur = escStateRef.current
      if (cur.saving || cur.backupBusy) return
      if (cur.confirmDiscard) {
        setConfirmDiscard(false)
        panelRef.current?.focus({ preventScroll: true })
      } else if (cur.pendingBackup) {
        setPendingBackup(null)
        panelRef.current?.focus({ preventScroll: true })
      } else if (cur.confirmResetAll) {
        setConfirmResetAll(false)
        panelRef.current?.focus({ preventScroll: true })
      } else {
        cur.requestClose()
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [open])

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return
    e.preventDefault()
    const idx = tabOrder.indexOf(tab)
    const nextTab =
      e.key === "Home"
        ? tabOrder[0]
        : e.key === "End"
          ? tabOrder[tabOrder.length - 1]
          : tabOrder[(idx + (e.key === "ArrowRight" ? 1 : -1) + tabOrder.length) % tabOrder.length]
    setTab(nextTab)
    window.requestAnimationFrame(() => {
      document.getElementById(`settings-tab-${nextTab}`)?.focus()
    })
  }

  function handleSceneTabKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return
    e.preventDefault()
    const idx = sceneOrder.indexOf(activeScene)
    const nextScene =
      e.key === "Home"
        ? sceneOrder[0]
        : e.key === "End"
          ? sceneOrder[sceneOrder.length - 1]
          : sceneOrder[(idx + (e.key === "ArrowRight" ? 1 : -1) + sceneOrder.length) % sceneOrder.length]
    setActiveScene(nextScene)
    if (nextScene === "pick") setActiveKind("analysis")
    window.requestAnimationFrame(() => {
      document.getElementById(`settings-scene-tab-${nextScene}`)?.focus()
    })
  }

  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: !saving && !backupBusy,
    onDismiss: requestClose,
  })

  if (!open) return null

  return (
    <div
      className="modal-backdrop"
      style={sheetSwipe.maskStyle}
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          requestClose()
        }
        backdropDownRef.current = false
      }}
    >
      <div
        ref={panelRef}
        className="modal settings-modal"
        style={sheetSwipe.sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        tabIndex={-1}
      >
        <div className="sheet-grab-bar is-flush" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header {...sheetSwipe.handleTouchProps}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 id="settings-modal-title">系统偏好与算法配置</h2>
            {deepseekReady ? (
              <span className="badge" style={{ fontSize: 11, background: "var(--accent-bg)", color: "var(--accent)" }}>
                AI 就绪
              </span>
            ) : null}
            {isDirty ? (
              <span className="settings-dirty-pill" role="status">
                未保存修改
              </span>
            ) : null}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="modal-close"
            onClick={requestClose}
            disabled={saving || backupBusy}
            aria-label="关闭设置 (Esc)"
            title="关闭设置 (Esc)"
          >
            ✕
          </button>
        </header>

        {confirmDiscard ? (
          <div className="settings-confirm-bar" role="alertdialog" aria-label="确认放弃未保存修改">
            <span>当前有未保存的配置修改，确定放弃并关闭吗？</span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                ref={confirmContinueBtnRef}
                type="button"
                className="btn"
                onClick={() => {
                  setConfirmDiscard(false)
                  panelRef.current?.focus({ preventScroll: true })
                }}
              >
                继续编辑
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  setConfirmDiscard(false)
                  onClose()
                }}
              >
                放弃并关闭
              </button>
            </div>
          </div>
        ) : null}

        <div className="settings-tabs" role="tablist" aria-label="设置分类" onKeyDown={handleTabKeyDown}>
          <button
            id="settings-tab-crawl"
            type="button"
            role="tab"
            aria-selected={tab === "crawl"}
            aria-controls="settings-panel-crawl"
            tabIndex={tab === "crawl" ? 0 : -1}
            className={tab === "crawl" ? "active" : ""}
            onClick={() => setTab("crawl")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
              <path d="M16 16h5v5" />
            </svg>
            抓取引擎
          </button>
          <button
            id="settings-tab-deepseek"
            type="button"
            role="tab"
            aria-selected={tab === "deepseek"}
            aria-controls="settings-panel-deepseek"
            tabIndex={tab === "deepseek" ? 0 : -1}
            className={tab === "deepseek" ? "active" : ""}
            onClick={() => setTab("deepseek")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
            </svg>
            DeepSeek 智能模型
            {apiKey.trim() || deepseekReady ? " · 已配置" : ""}
          </button>
          <button
            id="settings-tab-about"
            type="button"
            role="tab"
            aria-selected={tab === "about"}
            aria-controls="settings-panel-about"
            tabIndex={tab === "about" ? 0 : -1}
            className={tab === "about" ? "active" : ""}
            onClick={() => setTab("about")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
            关于与版本
            {update?.available ? " · 有新版本" : ""}
          </button>
        </div>

        {tab === "crawl" ? (
          <div id="settings-panel-crawl" role="tabpanel" aria-labelledby="settings-tab-crawl" className="settings-pane">
            <p className="muted tip">
              采用智能增量同步：盘中仅刷新当日实时单通道（免重复拉历史与二次请求），盘后自动收盘定稿，休市/节假日直接零重复复用；涨停榜支持轻量直拉，无需扫描全市场。
            </p>
            <label className="field">
              <span>单次历史补齐上限（0 为智能增量：冷启动补 20 日，盘中仅更当日，盘后每次渐进补齐 6 日至 90 日）</span>
              <input
                type="number"
                min={0}
                max={1000}
                inputMode="numeric"
                value={maxPagesText}
                onChange={(e) => setMaxPagesText(e.target.value.replace(/[^\d]/g, ""))}
                onBlur={() => setMaxPagesText(String(parsedMaxPages))}
              />
            </label>
            {settings?.cachePath ? (
              <details className="settings-help">
                <summary>本地快照缓存路径</summary>
                <p className="muted tip" style={{ wordBreak: "break-all" }}>{settings.cachePath}</p>
              </details>
            ) : null}
            {onExportBackup || onImportBackup ? (
              <div className="settings-section-card" style={{ marginTop: 14 }}>
                <div className="section-card-header">
                  <span className="section-card-title">配置与自选完整备份</span>
                  <span className="section-card-hint">包含自选池、筛选方案、提示词与复盘历史（不含 API Key）</span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  {onExportBackup ? (
                    <button
                      type="button"
                      className="btn"
                      disabled={backupBusy}
                      onClick={() => {
                        setBackupBusy(true)
                        setBackupFeedback(null)
                        void onExportBackup()
                          .then((msg) => {
                            if (mountedRef.current) setBackupFeedback({ ok: true, message: msg })
                          })
                          .catch((err) => {
                            if (mountedRef.current) setBackupFeedback({ ok: false, message: errorMessage(err, "导出备份失败") })
                          })
                          .finally(() => {
                            if (mountedRef.current) setBackupBusy(false)
                          })
                      }}
                    >
                      导出完整备份 (.json)
                    </button>
                  ) : null}
                  {onImportBackup ? (
                    <>
                      <input
                        ref={backupFileRef}
                        type="file"
                        accept=".json,application/json"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          e.target.value = ""
                          if (!file) return
                          setBackupFeedback(null)
                          void file
                            .text()
                            .then(async (raw) => {
                              const { parseBackupPayload } = await import("../backup")
                              const parsed = parseBackupPayload(raw)
                              const promptCount = Object.values(parsed.prompts ?? {}).filter(
                                (v) => typeof v === "string" && v.trim() !== "",
                              ).length
                              const aiCount = (parsed.aiAnalyzeHistory?.length ?? 0) + (parsed.aiPickHistory?.length ?? 0)
                              const summary = `识别到 ${parsed.watchlist.length} 只自选、${parsed.customPresets.length} 套模板、${aiCount} 条 AI 档案${promptCount > 0 ? `，以及 ${promptCount} 项自定义提示词（将覆盖现有提示词）` : ""}。确认恢复？`
                              if (mountedRef.current) setPendingBackup({ raw, summary })
                            })
                            .catch((err) => {
                              if (mountedRef.current) {
                                setPendingBackup(null)
                                setBackupFeedback({ ok: false, message: errorMessage(err, "备份文件无法解析") })
                              }
                            })
                        }}
                      />
                      <button
                        type="button"
                        className="btn"
                        disabled={backupBusy}
                        onClick={() => backupFileRef.current?.click()}
                      >
                        {backupBusy ? "处理中…" : "导入恢复 (.json)"}
                      </button>
                    </>
                  ) : null}
                </div>
                {pendingBackup ? (
                  <div className="settings-inline-confirm" role="alertdialog" aria-label="确认导入恢复备份">
                    <span>{pendingBackup.summary}</span>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn"
                        disabled={backupBusy}
                        onClick={() => setPendingBackup(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={backupBusy}
                        onClick={() => {
                          if (!onImportBackup) return
                          const raw = pendingBackup.raw
                          setBackupBusy(true)
                          setBackupFeedback(null)
                          void onImportBackup(raw)
                            .then((res) => {
                              if (!mountedRef.current) return
                              const msg = typeof res === "string" ? res : res.message
                              const nextView = typeof res === "string" ? null : res.nextSettings
                              if (nextView) {
                                setPrompts({
                                  lxszAnalysis: nextView.analysisPrompt || DEFAULT_ANALYSIS_PROMPT,
                                  lxszScore: nextView.scorePrompt || DEFAULT_SCORE_PROMPT,
                                  ztAnalysis: nextView.ztAnalysisPrompt || DEFAULT_ZT_ANALYSIS_PROMPT,
                                  ztScore: nextView.ztScorePrompt || DEFAULT_ZT_SCORE_PROMPT,
                                  jjztAnalysis: nextView.jjztAnalysisPrompt || DEFAULT_JJZT_ANALYSIS_PROMPT,
                                  jjztScore: nextView.jjztScorePrompt || DEFAULT_JJZT_SCORE_PROMPT,
                                  stockPick: nextView.stockPickPrompt || DEFAULT_STOCK_PICK_PROMPT,
                                })
                              }
                              setPendingBackup(null)
                              setBackupFeedback({ ok: true, message: msg })
                            })
                            .catch((err) => {
                              if (mountedRef.current) {
                                setBackupFeedback({ ok: false, message: errorMessage(err, "恢复备份失败") })
                              }
                            })
                            .finally(() => {
                              if (mountedRef.current) setBackupBusy(false)
                            })
                        }}
                      >
                        {backupBusy ? "恢复中…" : "确认恢复"}
                      </button>
                    </div>
                  </div>
                ) : null}
                {backupFeedback ? (
                  <p
                    className={backupFeedback.ok ? "muted" : "up"}
                    style={{ margin: "8px 0 0", fontSize: 12 }}
                    role={backupFeedback.ok ? "status" : "alert"}
                  >
                    {backupFeedback.message}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : tab === "deepseek" ? (
          <div id="settings-panel-deepseek" role="tabpanel" aria-labelledby="settings-tab-deepseek" className="settings-pane deepseek-settings-pane">
            {/* 模块1: 基础连接与模型配置 */}
            <div className="settings-section-card">
              <div className="section-card-header">
                <span className="section-card-title">接口凭据与模型接入</span>
                <span className="section-card-hint">
                  {apiKey.trim()
                    ? "将更新为新填写的 API Key"
                    : hasSavedKey
                      ? `已安全保存（${settings?.deepseekApiKeyMasked || "已脱敏"}）`
                      : "需填写 Key（或接入本机 Ollama 等无密钥服务）"}
                </span>
              </div>

              <div className="field">
                <label htmlFor="settings-api-key">API Key（支持 DeepSeek / OpenAI 兼容接口）</label>
                <div className="field-inline">
                  <input
                    id="settings-api-key"
                    type={showKey ? "text" : "password"}
                    autoComplete="off"
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value)
                      setTestResult(null)
                      if (e.target.value) setClearSavedKey(false)
                    }}
                    placeholder={
                      hasSavedKey
                        ? `已保存 ${settings?.deepseekApiKeyMasked || "***"}，留空保持不变`
                        : "sk-..."
                    }
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowKey(!showKey)}
                    title={showKey ? "隐藏输入内容" : "显示输入内容"}
                  >
                    {showKey ? "隐藏" : "显示"}
                  </button>
                  {hasSavedKey && !apiKey.trim() ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setClearSavedKey(true)
                        setTestResult(null)
                      }}
                      title="清除已保存的 API Key（保存配置后生效）"
                    >
                      清除
                    </button>
                  ) : clearSavedKey && settings?.hasDeepseekKey && !apiKey.trim() ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setClearSavedKey(false)
                        setTestResult(null)
                      }}
                      title="保留原已保存的 API Key"
                    >
                      撤销清除
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleTestConnection()}
                    disabled={testing || !canTestKey}
                    title="发送测试请求验证 API Key 与模型是否可用"
                  >
                    {testing ? "测试中…" : "测试连接"}
                  </button>
                </div>
              </div>

              {testResult ? (
                <div
                  className={`connection-test-banner ${testResult.ok ? "is-success" : "is-error"}`}
                  role={testResult.ok ? "status" : "alert"}
                  style={{
                    padding: "8px 12px",
                    borderRadius: 8,
                    fontSize: 12,
                    marginBottom: 10,
                    background: testResult.ok ? "rgba(16, 185, 129, 0.1)" : "rgba(239, 68, 68, 0.1)",
                    border: `1px solid ${testResult.ok ? "var(--down-border)" : "var(--up-border)"}`,
                    color: testResult.ok ? "var(--down)" : "var(--up)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <span>{testResult.ok ? "✓" : "✕"}</span>
                  <span>{testResult.message}</span>
                </div>
              ) : null}

              <div className="model-connection-grid">
                <label className="field" style={{ margin: 0 }}>
                  <span>API 接口地址 (Base URL)</span>
                  <input
                    ref={baseUrlRef}
                    value={baseUrl}
                    onChange={(e) => {
                      setBaseUrl(e.target.value)
                      setTestResult(null)
                      setSaveError(null)
                    }}
                    placeholder="https://api.deepseek.com"
                  />
                </label>
                <label className="field" style={{ margin: 0 }}>
                  <span>模型标识 (Model)</span>
                  <input
                    value={model}
                    onChange={(e) => {
                      setModel(e.target.value)
                      setTestResult(null)
                    }}
                    placeholder="deepseek-chat"
                  />
                </label>
              </div>

              {/* 快速预设按钮群 */}
              <div className="model-quick-chips" style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 11, color: "var(--muted)" }}>常用预设：</span>
                <button
                  type="button"
                  className={`chip${model.trim() === "deepseek-chat" ? " on" : ""}`}
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => {
                    setModel("deepseek-chat")
                    setBaseUrl("https://api.deepseek.com")
                    setClearSavedKey(false)
                    setTestResult(null)
                  }}
                  title="DeepSeek V3 通用高速对话模型"
                >
                  deepseek-chat
                </button>
                <button
                  type="button"
                  className={`chip${model.trim() === "deepseek-reasoner" ? " on" : ""}`}
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => {
                    setModel("deepseek-reasoner")
                    setBaseUrl("https://api.deepseek.com")
                    setClearSavedKey(false)
                    setTestResult(null)
                  }}
                  title="DeepSeek R1 深度思考推理模型"
                >
                  deepseek-reasoner (推理)
                </button>
                <button
                  type="button"
                  className={`chip${baseUrl.includes("11434") ? " on" : ""}`}
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => {
                    setBaseUrl("http://127.0.0.1:11434/v1")
                    setModel("qwen2.5:14b")
                    setTestResult(null)
                    if (hasSavedKey && !apiKey.trim()) setClearSavedKey(true)
                  }}
                  title="本机 Ollama OpenAI 兼容接口（桌面端可免 Key）"
                >
                  本机 Ollama
                </button>
              </div>
              {clearSavedKey && settings?.hasDeepseekKey && !apiKey.trim() ? (
                <p className="up" style={{ margin: "6px 0 0", fontSize: 11.5 }} role="status">
                  将在点击「保存配置」后清除本机已保存的 API Key（如需保留请点上方「撤销清除」）。
                </p>
              ) : null}
            </div>

            {/* 模块2: 分场景提示词展示与编辑逻辑 */}
            <div className="settings-section-card" style={{ marginTop: 14 }}>
              <div className="section-card-header prompt-editor-heading" style={{ marginBottom: 8 }}>
                <div>
                  <span className="section-card-title">功能场景提示词配置</span>
                  <p className="section-card-sub" style={{ margin: "2px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
                    分别配置个股分析、评分与当前筛选列表的 AI 选股偏好。
                  </p>
                </div>
                <div className="prompt-reset-actions">
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: "3px 8px" }}
                    onClick={handleResetCurrentScene}
                    title="将当前选中场景的提示词恢复为系统推荐设置"
                  >
                    恢复该场景默认
                  </button>
                  {confirmResetAll ? (
                    <>
                      <button
                        type="button"
                        className="btn danger"
                        style={{ fontSize: 11, padding: "3px 8px" }}
                        onClick={() => {
                          handleResetAllScenes()
                          setConfirmResetAll(false)
                          panelRef.current?.focus({ preventScroll: true })
                        }}
                      >
                        确认恢复全部？
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ fontSize: 11, padding: "3px 8px" }}
                        onClick={() => {
                          setConfirmResetAll(false)
                          panelRef.current?.focus({ preventScroll: true })
                        }}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: 11, padding: "3px 8px" }}
                      onClick={() => setConfirmResetAll(true)}
                      title="恢复全部榜单及 AI 选股的默认提示词"
                    >
                      恢复全部默认
                    </button>
                  )}
                </div>
              </div>

              {/* 场景选择切换器 */}
              <div className="prompt-scene-tabs" role="tablist" aria-label="提示词场景切换" onKeyDown={handleSceneTabKeyDown}>
                {(Object.keys(SCENE_CONFIGS) as PromptScene[]).map((key) => {
                  const cfg = SCENE_CONFIGS[key]
                  const isActive = activeScene === key
                  const hasCustom =
                    prompts[`${key}Analysis` as keyof typeof prompts].trim() !== cfg.defaultAnalysis.trim() ||
                    prompts[`${key}Score` as keyof typeof prompts].trim() !== cfg.defaultScore.trim()
                  return (
                    <button
                      key={key}
                      id={`settings-scene-tab-${key}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-controls="settings-scene-panel"
                      tabIndex={isActive ? 0 : -1}
                      className={`prompt-scene-tab ${isActive ? "active" : ""}`}
                      onClick={() => setActiveScene(key)}
                    >
                      <span className="scene-tab-name">{cfg.shortLabel}</span>
                      {hasCustom ? <span className="scene-modified-dot" title="已自定义" /> : null}
                    </button>
                  )
                })}
                <button
                  id="settings-scene-tab-pick"
                  type="button"
                  role="tab"
                  aria-selected={activeScene === "pick"}
                  aria-controls="settings-scene-panel"
                  tabIndex={activeScene === "pick" ? 0 : -1}
                  className={`prompt-scene-tab ${activeScene === "pick" ? "active" : ""}`}
                  onClick={() => { setActiveScene("pick"); setActiveKind("analysis") }}
                >
                  <span className="scene-tab-name">AI 选股</span>
                  {prompts.stockPick.trim() !== DEFAULT_STOCK_PICK_PROMPT.trim() ? <span className="scene-modified-dot" title="已自定义" /> : null}
                </button>
              </div>

              {/* 选中场景功能说明与编辑区 */}
              <div id="settings-scene-panel" role="tabpanel" aria-labelledby={`settings-scene-tab-${activeScene}`}>
              <div className="prompt-scene-guide">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="scene-guide-title">{currentSceneConfig.title}</span>
                    <span className={`badge ${currentSceneConfig.badgeClass}`} style={{ fontSize: 10, padding: "1px 6px" }}>
                      {currentSceneConfig.badge}
                    </span>
                  </div>
                  <span style={{ fontSize: 11, color: isCustomized ? "var(--gold)" : "var(--down)" }}>
                    {isCustomized ? "● 已自定义" : "✓ 系统默认"}
                  </span>
                </div>
                <p className="scene-guide-desc">{currentSceneConfig.description}</p>
                <div className="scene-guide-factors">
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>快照注入字段：</span>
                  {currentSceneConfig.dataFields.map((f) => (
                    <span key={f} className="factor-tag">
                      {f}
                    </span>
                  ))}
                </div>
              </div>

              {/* 分析提示词 vs 评分提示词 切换 */}
              <div className="prompt-kind-switch" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12 }}>
                {activeScene === "pick" ? <strong className="scene-guide-title">选股提示词</strong> : (
                <div className="seg" role="group" aria-label="提示词类型切换">
                  <button
                    type="button"
                    className={activeKind === "analysis" ? "on" : ""}
                    aria-pressed={activeKind === "analysis"}
                    onClick={() => setActiveKind("analysis")}
                  >
                    短线盘面分析提示词
                  </button>
                  <button
                    type="button"
                    className={activeKind === "score" ? "on" : ""}
                    aria-pressed={activeKind === "score"}
                    onClick={() => setActiveKind("score")}
                  >
                    0–100 评分模型提示词
                  </button>
                </div>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>
                    {currentPromptText.length} 字符
                  </span>
                  {isCustomized ? (
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "2px 7px", fontSize: 11 }}
                      onClick={() => {
                        handleResetCurrentPrompt()
                        textareaRef.current?.focus({ preventScroll: true })
                      }}
                      title="重置当前选中的提示词为默认"
                    >
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </div>

              {/* 动态可用变量插入工具条 */}
              <div className="prompt-variables-bar">
                <span className="var-hint">点击插入动态变量：</span>
                {activeScene === "pick" ? STOCK_PICK_VARIABLES.map(variable => (
                  <button key={variable.value} type="button" className="var-btn" onClick={() => insertVariable(variable.value)}>
                    <code>{variable.value}</code> {variable.label}
                  </button>
                )) : (<>
                <button
                  type="button"
                  className="var-btn"
                  onClick={() => insertVariable("{name}")}
                  title="插入股票简称（如 平安银行）"
                >
                  <code>{"{name}"}</code> 简称
                </button>
                <button
                  type="button"
                  className="var-btn"
                  onClick={() => insertVariable("{code}")}
                  title="插入股票代码（如 000001）"
                >
                  <code>{"{code}"}</code> 代码
                </button>
                <button
                  type="button"
                  className="var-btn"
                  onClick={() => insertVariable("{stock}")}
                  title="插入完整股票标识（如 平安银行 / 000001）"
                >
                  <code>{"{stock}"}</code> 标的
                </button>
                {activeKind === "score" ? (
                  <button
                    type="button"
                    className="var-btn highlight"
                    onClick={() => insertVariable("{analysis}")}
                    title="插入前序生成的短线分析正文供评分"
                  >
                    <code>{"{analysis}"}</code> 分析报告正文
                  </button>
                ) : (
                  <button
                    type="button"
                    className="var-btn"
                    onClick={() => insertVariable("【股票名称/代码：______】")}
                    title="插入标准填空槽位"
                  >
                    <code>______</code> 槽位
                  </button>
                )}
                </>)}
              </div>

              {/* 提示词多行编辑框 */}
              <label className="field" style={{ margin: "8px 0 0" }}>
                <textarea
                  ref={textareaRef}
                  className="prompt-box"
                  aria-label={activeScene === "pick" ? "AI 选股提示词" : `${currentSceneConfig.shortLabel}${activeKind === "analysis" ? "分析" : "评分"}提示词`}
                  rows={activeKind === "analysis" ? 9 : 7}
                  value={currentPromptText}
                  onChange={(e) => updateCurrentPrompt(e.target.value)}
                  placeholder="在此编辑提示词..."
                />
              </label>
              </div>
            </div>
          </div>
        ) : (
          <div id="settings-panel-about" role="tabpanel" aria-labelledby="settings-tab-about" className="settings-pane about-pane">
            <div className="about-brand">
              <div className="about-badge">
                <BrandIcon size={48} />
              </div>
              <div className="about-meta">
                <div className="about-title-row">
                  <h3>连涨天梯</h3>
                  <span className="about-version">v{current}</span>
                </div>
                <p className="about-subtitle">A 股强势动能连阳与涨停接力超短决策仪表盘</p>
              </div>
            </div>

            <div className="about-update-card">
              <div className="about-update-header">
                <div>
                  <strong>软件版本更新</strong>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {updateChecking
                      ? "正在连接 GitHub 检测新版本…"
                      : updateError
                        ? "版本检测未完成"
                        : !update
                          ? "尚未检测更新，可点击右侧按钮手动检查"
                          : update.available
                            ? `发现新版本 v${latest}`
                            : "当前已是最新稳定版本"}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={updateChecking}
                    onClick={onCheckUpdate}
                    title="立即检查 GitHub Releases 最新版本"
                  >
                    {updateChecking ? "检测中…" : "检查更新"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onOpenRelease(update?.htmlUrl)}
                    title="在浏览器打开 GitHub Releases 发布页"
                  >
                    发布页
                  </button>
                  {update?.available ? (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={updateInstalling}
                      onClick={onInstallUpdate}
                      title="打开安装包或下载新版本"
                    >
                      {updateInstalling ? "准备中…" : "立即升级"}
                    </button>
                  ) : null}
                </div>
              </div>
              {updateError ? (
                <div
                  className="about-update-error"
                  role="alert"
                  style={{ color: "var(--up)", fontSize: 12, marginTop: 8 }}
                >
                  更新检测失败: {updateError}（若提示文件已损坏，请重新从 Release 下载覆盖）
                </div>
              ) : null}
            </div>

            {/* 更新历史区块 (测试断言所需) */}
            <div className="about-history-section" style={{ marginTop: 14 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ fontWeight: 650, fontSize: 13 }}>版本更新历史</span>
                {historyLoading ? <span className="muted" style={{ fontSize: 11 }}>加载中…</span> : null}
              </div>
              {historyError ? (
                <div
                  className="muted"
                  role="alert"
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12, padding: "8px 0" }}
                >
                  <span>获取更新历史失败: {historyError}</span>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: "2px 8px", flexShrink: 0 }}
                    disabled={historyLoading}
                    onClick={() => setHistoryRetryNonce((n) => n + 1)}
                  >
                    重试
                  </button>
                </div>
              ) : history.length > 0 ? (
                <div className="about-history-list">
                  {history.map((rel, idx) => (
                    <details
                      key={rel.version}
                      className="history-item"
                      open={shouldOpenRelease(rel, idx)}
                      style={{ padding: "6px 0", borderBottom: "1px dashed var(--border)" }}
                    >
                      <summary style={{ display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer" }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>v{rel.version}</span>
                        <time className="muted" style={{ fontSize: 11 }}>{formatReleaseDate(rel.publishedAt)}</time>
                      </summary>
                      {rel.notes ? (
                        <p className="muted" style={{ margin: "4px 0 0", fontSize: 12, lineHeight: 1.45, whiteSpace: "pre-wrap" }}>
                          {rel.notes}
                        </p>
                      ) : null}
                      {rel.htmlUrl ? (
                        <button
                          type="button"
                          className="btn"
                          style={{ marginTop: 6, fontSize: 11, padding: "2px 8px" }}
                          onClick={() => onOpenRelease(rel.htmlUrl)}
                        >
                          查看发布说明
                        </button>
                      ) : null}
                    </details>
                  ))}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 12 }}>暂无可显示的更新历史，可点击上方「检查更新」或在发布页查看。</div>
              )}
            </div>
          </div>
        )}

        <footer>
          <span
            className={saveError ? "up" : "muted"}
            style={{ fontSize: 11.5 }}
            role={saveError ? "alert" : undefined}
          >
            {saveError
              ? `保存失败：${saveError}`
              : tab === "deepseek"
                ? "配置保存在本机；分析时向所配置接口发送提示词和候选行情"
                : tab === "about"
                  ? "查看版本说明与发布包更新"
                  : "配置修改后点击保存立即生效"}
          </span>
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" className="btn" onClick={requestClose} disabled={saving || backupBusy}>
              {tab === "about" && !isDirty ? "关闭" : "取消"}
            </button>
            {tab !== "about" || isDirty ? (
              <button
                type="button"
                className="btn primary"
                disabled={saving || backupBusy}
                onClick={() => {
                  const cleanUrl = baseUrl.trim()
                  if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
                    setTab("deepseek")
                    setSaveError("API 接口地址需以 http:// 或 https:// 开头")
                    window.requestAnimationFrame(() => {
                      baseUrlRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" })
                      baseUrlRef.current?.focus()
                    })
                    return
                  }
                  setSaveError(null)
                  setConfirmDiscard(false)
                  const nextKeyPatch = apiKey.trim()
                    ? { deepseekApiKey: apiKey.trim() }
                    : clearSavedKey
                      ? { deepseekApiKey: "" }
                      : {}
                  void onSave({
                    maxPages: parsedMaxPages,
                    ...nextKeyPatch,
                    deepseekBaseUrl: cleanUrl,
                    deepseekModel: model.trim(),
                    analysisPrompt: prompts.lxszAnalysis,
                    scorePrompt: prompts.lxszScore,
                    ztAnalysisPrompt: prompts.ztAnalysis,
                    ztScorePrompt: prompts.ztScore,
                    jjztAnalysisPrompt: prompts.jjztAnalysis,
                    jjztScorePrompt: prompts.jjztScore,
                    stockPickPrompt: prompts.stockPick,
                  }).catch((err) => {
                    if (mountedRef.current) setSaveError(errorMessage(err, "保存失败"))
                  })
                }}
              >
                {saving ? "保存中…" : "保存配置"}
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  )
}
