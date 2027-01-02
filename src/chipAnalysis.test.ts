import { describe, expect, it } from "vitest"
import { analyzeStockChips } from "./chipAnalysis"
import type { KlineBar } from "./types"

function makeBars(
  specs: Array<{ close: number; pct?: number; turn?: number; vol?: number; spread?: number }>,
): KlineBar[] {
  const out: KlineBar[] = []
  let prev = specs[0]?.close ?? 10
  for (let i = 0; i < specs.length; i += 1) {
    const d = new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10)
    const s = specs[i]
    const close = s.close
    const open = i === 0 ? close * 0.995 : prev
    const sp = s.spread ?? 0.012
    const high = Math.max(open, close) * (1 + sp)
    const low = Math.min(open, close) * (1 - sp)
    const changePct = s.pct ?? (prev > 0 ? ((close - prev) / prev) * 100 : 0)
    out.push({
      date: d,
      open,
      high,
      low,
      close,
      volume: s.vol ?? 10000,
      changePct,
      turnover: s.turn ?? 2.0,
    })
    prev = close
  }
  return out
}

describe("analyzeStockChips", () => {
  it("classifies vacuum-climb (盐田港型) with near-100% profit ratio and low bias", () => {
    const specs: Array<{ close: number; turn: number; vol: number }> = []
    // 55 天在 4.50 附近窄幅缩量横盘筑底峰
    for (let i = 0; i < 55; i += 1) {
      specs.push({ close: 4.5 + Math.sin(i * 0.5) * 0.06, turn: 1.4, vol: 6000 })
    }
    // 随后 10 天温和放量慢牛推升至 5.20（创周期新高、MA5乖离低）
    const ramp = [4.62, 4.68, 4.72, 4.70, 4.78, 4.86, 4.94, 5.02, 5.10, 5.18]
    for (let i = 0; i < ramp.length; i += 1) {
      const up = i === 0 || ramp[i] >= ramp[i - 1]
      specs.push({ close: ramp[i], turn: up ? 2.6 : 1.3, vol: up ? 12000 : 5500 })
    }
    const analysis = analyzeStockChips(makeBars(specs), { 散户指数: "-0.80%" })
    expect(analysis).not.toBeNull()
    expect(analysis!.profitRatio).toBeGreaterThanOrEqual(95)
    expect(analysis!.overheadTotal).toBeLessThanOrEqual(5)
    expect(analysis!.conc70).toBeLessThan(12)
    expect(analysis!.maBullFull).toBe(true)
    expect(analysis!.stageId).toBe("vacuum-climb")
    expect(analysis!.passedChecks).toBe(4)
  })

  it("classifies climax-accel (达梦数据高潮型) as overheated rather than coiled", () => {
    const specs: Array<{ close: number; turn: number; vol: number }> = []
    for (let i = 0; i < 55; i += 1) {
      specs.push({ close: 173 + Math.sin(i * 0.3) * 3, turn: 1.5, vol: 8000 })
    }
    const surge = [185, 192, 200, 212, 252]
    for (const c of surge) {
      specs.push({ close: c, turn: 6.5, vol: 38000 })
    }
    const analysis = analyzeStockChips(makeBars(specs))
    expect(analysis).not.toBeNull()
    expect(analysis!.profitRatio).toBeGreaterThan(90)
    expect(analysis!.biasMa5!).toBeGreaterThan(10)
    expect(analysis!.stageId).toBe("climax-accel")
    expect(analysis!.stageLabel).toContain("加速高潮")
    const coiledCheck = analysis!.checks.find((c) => c.id === "coiled")
    expect(coiledCheck?.passed).toBe(false)
  })

  it("classifies overhead-pressure when heavy trapped supply sits above price", () => {
    const specs: Array<{ close: number; turn: number; vol: number }> = []
    for (let i = 0; i < 45; i += 1) {
      specs.push({ close: 20 + Math.sin(i * 0.4) * 0.5, turn: 5.0, vol: 20000 })
    }
    for (let i = 0; i < 15; i += 1) {
      specs.push({ close: 15 - i * 0.1, turn: 1.2, vol: 5000 })
    }
    const analysis = analyzeStockChips(makeBars(specs))
    expect(analysis).not.toBeNull()
    expect(analysis!.profitRatio).toBeLessThan(50)
    expect(analysis!.overheadTotal).toBeGreaterThan(50)
    expect(analysis!.stageId).toBe("overhead-pressure")
  })

  it("returns null when fewer than 10 bars are provided", () => {
    expect(analyzeStockChips(makeBars([{ close: 10 }, { close: 10.2 }]))).toBeNull()
  })

  it("aligns S1 overhead (-12%/-15%) and retail (<= +5%) rule checks with strategies.ts", () => {
    const specs: Array<{ close: number; turn: number; vol: number; spread?: number }> = []
    // 55 天在 10.0 筑底，中间有一日长上影冲高至 12.1（距现价约 -11.4%，落在 -12%~-10% 新窗口），随后缩量稳步抬升
    for (let i = 0; i < 55; i += 1) {
      specs.push({
        close: 10.0 + Math.sin(i * 0.4) * 0.12,
        turn: 1.8,
        vol: 7000,
        spread: i === 20 ? 0.19 : 0.01,
      })
    }
    const ramp = [10.1, 10.18, 10.25, 10.22, 10.35, 10.42, 10.5, 10.58, 10.65, 10.72]
    for (let i = 0; i < ramp.length; i += 1) {
      const up = i === 0 || ramp[i] >= ramp[i - 1]
      specs.push({ close: ramp[i], turn: up ? 2.5 : 1.1, vol: up ? 12000 : 4800 })
    }
    const analysis = analyzeStockChips(makeBars(specs), { 散户指数: "+2.40%" })
    expect(analysis).not.toBeNull()
    expect(analysis!.fromHigh120Pct).toBeLessThan(-10)
    expect(analysis!.fromHigh120Pct).toBeGreaterThanOrEqual(-12)
    expect(analysis!.checks.find((c) => c.id === "overhead")?.passed).toBe(true)
    expect(analysis!.checks.find((c) => c.id === "trendVol")?.passed).toBe(true)
  })

  it("calibrates missing turnover with observed median / amplitude fallback and avoids +- signs in verdict", () => {
    // 模拟高位回落后 biasMa5 / ret5 为负，同时部分 K 线缺失换手率（turnover: null）
    const bars: KlineBar[] = []
    for (let i = 0; i < 45; i += 1) {
      const d = new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10)
      const close = i < 38 ? 20 + Math.sin(i * 0.3) * 0.4 : 20 - (i - 37) * 0.45
      bars.push({
        date: d,
        open: close * 1.01,
        high: close * 1.03,
        low: close * 0.98,
        close,
        volume: 12000,
        changePct: i < 38 ? 0.2 : -2.2,
        turnover: i % 3 === 0 ? null : 4.2,
      })
    }
    const analysis = analyzeStockChips(bars)
    expect(analysis).not.toBeNull()
    expect(analysis!.biasMa5!).toBeLessThan(0)
    expect(analysis!.verdict).not.toContain("+-")
  })
})
