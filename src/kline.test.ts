import { describe, expect, it } from "vitest"
import { buildKlineGeometry, computeMovingAverage } from "./kline"
import type { KlineBar } from "./types"

function sampleBars(count: number, withVolume = true): KlineBar[] {
  return Array.from({ length: count }, (_, idx) => {
    const base = 10 + idx * 0.5
    return {
      date: `2026-10-${String(idx + 1).padStart(2, "0")}`,
      open: base,
      close: base + (idx % 2 === 0 ? 0.4 : -0.2),
      high: base + 0.8,
      low: base - 0.5,
      volume: withVolume ? 10000 + idx * 500 : 0,
      turnover: 2.5 + idx * 0.1,
      changePct: idx % 2 === 0 ? 3.5 : -1.5,
    }
  })
}

describe("kline math and geometry", () => {
  it("computes sliding moving average accurately", () => {
    const bars = sampleBars(6)
    const closes = bars.map((b) => b.close)
    const ma5 = computeMovingAverage(bars, 5)
    expect(ma5.slice(0, 4)).toEqual([null, null, null, null])
    const expected4 = (closes[0] + closes[1] + closes[2] + closes[3] + closes[4]) / 5
    const expected5 = (closes[1] + closes[2] + closes[3] + closes[4] + closes[5]) / 5
    expect(ma5[4]).toBeCloseTo(expected4, 6)
    expect(ma5[5]).toBeCloseTo(expected5, 6)
  })

  it("builds bounded SVG geometry and falls back to turnover when volume is zero", () => {
    expect(buildKlineGeometry([])).toBeNull()
    const geom = buildKlineGeometry(sampleBars(12, true), 360, 176)!
    expect(geom.candles).toHaveLength(12)
    expect(geom.useTurnoverForSub).toBe(false)
    expect(geom.ma5Path.split(" ")).toHaveLength(8)
    expect(geom.ma10Path.split(" ")).toHaveLength(3)
    for (const c of geom.candles) {
      expect(c.wickTop).toBeGreaterThanOrEqual(geom.priceTop)
      expect(c.wickBottom).toBeLessThanOrEqual(geom.priceBottom)
      expect(c.bodyHeight).toBeGreaterThanOrEqual(1.2)
    }

    const fallback = buildKlineGeometry(sampleBars(5, false), 360, 176)!
    expect(fallback.useTurnoverForSub).toBe(true)
    expect(fallback.candles.every((c) => c.volHeight >= 1.5)).toBe(true)
  })

  it("computes MA20 and maps in-range watchlist reference lines without distorting scale", () => {
    const bars = sampleBars(25, true)
    const midPrice = bars[12].close
    const geom = buildKlineGeometry(bars, 360, 176, [
      { label: "成本", price: midPrice, tone: "cost" },
      { label: "极端目标", price: 9999, tone: "target" },
    ])!
    expect(geom.ma20Path.split(" ")).toHaveLength(6)
    expect(geom.candles[24].ma20).not.toBeNull()
    expect(geom.refLines).toHaveLength(1)
    expect(geom.refLines[0].label).toBe("成本")
    expect(geom.refLines[0].y).toBeGreaterThanOrEqual(geom.priceTop)
    expect(geom.refLines[0].y).toBeLessThanOrEqual(geom.priceBottom)
  })

  it("computes full continuous MA20 on 20-day span when backed by 90-day series", () => {
    const bars90 = sampleBars(90, true)
    const geom20 = buildKlineGeometry(bars90, 360, 184, [], 20)!
    expect(geom20.candles).toHaveLength(20)
    expect(geom20.ma20Path.split(" ")).toHaveLength(20)
    expect(geom20.candles[0].ma20).not.toBeNull()
    expect(geom20.candles[0].bar.date).toBe(bars90[70].date)
  })

  it("keeps candle width narrower than step on 260-day dense span with CYQ reserve", () => {
    const bars260 = sampleBars(260, true)
    const geom = buildKlineGeometry(bars260, 360, 184, [], 260, 76)!
    expect(geom.candles).toHaveLength(260)
    const step = (geom.plotRight - geom.plotLeft) / 260
    expect(geom.candles[0].width).toBeLessThan(step)
    expect(geom.candles[0].width).toBeGreaterThanOrEqual(0.65)
  })
})
