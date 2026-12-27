import { beforeEach, describe, expect, it } from "vitest"
import {
  autoRefreshLabel,
  formatCountdown,
  isAsharesTradingTime,
  loadAutoRefreshAnytime,
  loadAutoRefreshSec,
  saveAutoRefreshAnytime,
  saveAutoRefreshSec,
} from "./tradingClock"

function shanghaiMs(iso: string): number {
  return Date.parse(`${iso}+08:00`)
}

function installMemoryStorage() {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, val: string) => {
      map.set(key, val)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
}

describe("tradingClock", () => {
  beforeEach(() => {
    installMemoryStorage()
  })

  it("detects A-share trading sessions in UTC+8 accurately", () => {
    // 2026-10-19 is Monday
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T09:14:00"))).toBe(false)
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T09:15:00"))).toBe(true)
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T11:32:00"))).toBe(true)
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T11:35:00"))).toBe(false)
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T13:00:00"))).toBe(true)
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T15:02:00"))).toBe(true)
    expect(isAsharesTradingTime(shanghaiMs("2026-10-19T15:03:00"))).toBe(false)
    // 2026-10-18 is Sunday
    expect(isAsharesTradingTime(shanghaiMs("2026-10-18T10:30:00"))).toBe(false)
  })

  it("formats countdowns and persists auto-refresh preferences", () => {
    expect(formatCountdown(45)).toBe("45s")
    expect(formatCountdown(125)).toBe("2:05")
    expect(autoRefreshLabel(0)).toBe("关闭")
    expect(autoRefreshLabel(180)).toBe("3 分钟")

    expect(loadAutoRefreshSec()).toBe(0)
    saveAutoRefreshSec(60)
    expect(loadAutoRefreshSec()).toBe(60)

    expect(loadAutoRefreshAnytime()).toBe(false)
    saveAutoRefreshAnytime(true)
    expect(loadAutoRefreshAnytime()).toBe(true)
  })
})
