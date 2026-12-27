import { memo, useState } from "react"
import "./FilterPresetsBar.css"
import {
  BUILTIN_FILTER_PRESETS,
  matchesPreset,
  type FilterPreset,
} from "../filterPresets"
import type { FilterState, HighlightRule } from "../types"

type Props = {
  customPresets: FilterPreset[]
  filters: FilterState
  rule: HighlightRule
  onApply: (preset: FilterPreset) => void
  onSaveCurrent: (name: string) => void
  onDeleteCustom: (id: string) => void
}

export const FilterPresetsBar = memo(function FilterPresetsBar({
  customPresets,
  filters,
  rule,
  onApply,
  onSaveCurrent,
  onDeleteCustom,
}: Props) {
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState("")

  const allPresets = [...BUILTIN_FILTER_PRESETS, ...customPresets]

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const clean = draftName.trim()
    if (!clean) return
    onSaveCurrent(clean)
    setDraftName("")
    setCreating(false)
  }

  return (
    <div className="presets-bar" role="region" aria-label="策略筛选方案">
      <span className="presets-label">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
        </svg>
        策略方案
      </span>
      <div className="presets-list">
        {allPresets.map((preset) => {
          const active = matchesPreset(preset, filters, rule)
          return (
            <span key={preset.id} className={`preset-pill${active ? " on" : ""}`}>
              <button
                type="button"
                title={preset.description || `套用策略「${preset.name}」`}
                aria-pressed={active}
                onClick={() => onApply(preset)}
              >
                {preset.name}
              </button>
              {!preset.builtin ? (
                <button
                  type="button"
                  className="preset-pill-del"
                  title={`删除策略「${preset.name}」`}
                  aria-label={`删除策略 ${preset.name}`}
                  onClick={() => onDeleteCustom(preset.id)}
                >
                  ✕
                </button>
              ) : null}
            </span>
          )
        })}

        {creating ? (
          <form className="preset-save-form" onSubmit={handleSubmit}>
            <input
              type="text"
              className="preset-save-input"
              maxLength={24}
              placeholder="输入策略名称…"
              aria-label="自定义策略名称"
              autoFocus
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation()
                  setCreating(false)
                  setDraftName("")
                }
              }}
            />
            <button type="submit" className="btn primary" style={{ padding: "3px 10px", fontSize: 12 }}>
              保存
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: "3px 8px", fontSize: 12 }}
              onClick={() => {
                setCreating(false)
                setDraftName("")
              }}
            >
              取消
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="preset-add-btn"
            onClick={() => setCreating(true)}
            title="将当前筛选与精选规则保存为可一键复用的策略模板"
          >
            + 保存当前策略
          </button>
        )}
      </div>
    </div>
  )
})
