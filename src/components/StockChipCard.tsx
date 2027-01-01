import { memo, useMemo } from "react"
import "./StockChipCard.css"
import { analyzeStockChips } from "../chipAnalysis"
import { useAsyncStockResource } from "../hooks/useAsyncStockResource"
import { clearStockKline, loadStockKline } from "../kline"
import type { StockRow } from "../types"

type Props = {
  code: string
  item?: StockRow | null
}

function fmtSigned(v: number | null, suffix = "%"): string {
  if (v == null || !Number.isFinite(v)) return "--"
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}${suffix}`
}

export const StockChipCard = memo(function StockChipCard({ code, item = null }: Props) {
  const { phase } = useAsyncStockResource(code, loadStockKline, clearStockKline, "筹码分析暂不可用")

  const analysis = useMemo(() => {
    if (phase.kind !== "ok" || phase.data.bars.length < 10) return null
    return analyzeStockChips(phase.data.bars, item)
  }, [phase, item])

  if (phase.kind === "loading") {
    return (
      <div className="drawer-card-group">
        <div className="drawer-group-title">
          <span>筹码结构与蓄势诊断</span>
        </div>
        <div className="chip-card-status">正在计算 CYQ 筹码峰与均线蓄势指标…</div>
      </div>
    )
  }

  if (!analysis) return null

  const profitPct = Math.max(0, Math.min(100, analysis.profitRatio))
  const overheadPct = Math.max(0, Math.min(100, analysis.overheadTotal))
  const highBiasWarn = analysis.biasMa5 != null && analysis.biasMa5 > 10

  return (
    <div className="drawer-card-group chip-diag-card">
      <div className="drawer-group-title">
        <span>筹码结构与蓄势诊断</span>
        <span className={`chip-stage-badge tone-${analysis.stageTone}`}>
          {analysis.stageLabel}
        </span>
      </div>

      {/* 获利盘 vs 上方套牢盘 直观比例条 */}
      <div
        className="chip-ratio-bar-wrap"
        title={`下方获利筹码 ${profitPct.toFixed(1)}% · 上方套牢筹码 ${overheadPct.toFixed(1)}%（近5%内 ${analysis.overheadBands.near0to5.toFixed(1)}%、5~15% ${analysis.overheadBands.mid5to15.toFixed(1)}%、15%以上 ${analysis.overheadBands.far15Plus.toFixed(1)}%）`}
      >
        <div className="chip-ratio-bar">
          <div className="chip-ratio-profit" style={{ width: `${profitPct}%` }} />
          <div className="chip-ratio-overhead" style={{ width: `${overheadPct}%` }} />
        </div>
        <div className="chip-ratio-labels font-mono">
          <span className="up">获利盘 {profitPct.toFixed(1)}%</span>
          <span className="chip-cyan">上方套牢 {overheadPct.toFixed(1)}%</span>
        </div>
      </div>

      {/* 2x2 核心筹码与乖离指标（复刻参考卡片核心信息密度） */}
      <div className="chip-metric-grid">
        <div className="chip-m-box">
          <span className="chip-m-k">70% / 90% 集中度</span>
          <strong className="chip-m-v font-mono">
            {analysis.conc70.toFixed(1)}% / {analysis.conc90.toFixed(1)}%
          </strong>
        </div>
        <div
          className="chip-m-box"
          title={`相对平均成本溢价 ${fmtSigned(analysis.costDiffPct)}；70%筹码区间 ${analysis.p15.toFixed(2)}～${analysis.p85.toFixed(2)}`}
        >
          <span className="chip-m-k">主筹峰 / 平均成本</span>
          <strong className="chip-m-v font-mono">
            {analysis.peakPrice.toFixed(2)} / {analysis.avgCost.toFixed(2)}
          </strong>
        </div>
        <div className="chip-m-box">
          <span className="chip-m-k">MA5 / MA20 乖离</span>
          <strong className={`chip-m-v font-mono${highBiasWarn ? " is-warn" : ""}`}>
            {fmtSigned(analysis.biasMa5)} / {fmtSigned(analysis.biasMa20)}
          </strong>
        </div>
        <div className="chip-m-box">
          <span className="chip-m-k">距半年高 / 阳阴量比</span>
          <strong className="chip-m-v font-mono">
            {fmtSigned(analysis.fromHigh120Pct)} /{" "}
            {analysis.upDownVolRatio10d != null ? `${analysis.upDownVolRatio10d.toFixed(2)}x` : "--"}
          </strong>
        </div>
      </div>

      {/* 4 组「筹码轻·蓄势突破」硬规则逐项核验 */}
      <div className="chip-checks-row" aria-label="蓄势突破四维体检">
        {analysis.checks.map((chk) => (
          <span
            key={chk.id}
            className={`chip-check-pill${chk.passed ? " is-pass" : ""}`}
            title={chk.detail}
          >
            <em>{chk.passed ? "✓" : "·"}</em>
            {chk.label}
          </span>
        ))}
      </div>

      {/* 关键支撑阻力位 */}
      <div className="chip-levels-box">
        <div className="chip-level-line">
          <span className="chip-level-k">上方阻力</span>
          <span className="chip-level-v font-mono">{analysis.keyResist}</span>
        </div>
        <div className="chip-level-line">
          <span className="chip-level-k">下方防守</span>
          <span className="chip-level-v font-mono">{analysis.keySupport}</span>
        </div>
      </div>

      {/* 一句话客观诊断结论 */}
      <p className="chip-verdict">{analysis.verdict}</p>
      <div className="chip-footnote font-mono">
        基于近 {analysis.sampleDays} 日前复权日K换手衰减 CYQ 模型 · 仅供参考
      </div>
    </div>
  )
})
