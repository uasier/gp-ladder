// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import {
  adjacentMobilePage,
  dampedOffset,
  hasHorizontalScrollAncestor,
  hasScrolledHorizontalOrInputAncestor,
  hasScrolledVerticalAncestor,
  isInteractiveTouchTarget,
  shouldDismissSheet,
  shouldTriggerHorizontalSwipe,
  stepPinchSpan,
} from "./gestures"

describe("gestures pure helpers", () => {
  it("applies monotonic rubber-band damping capped at maxPx", () => {
    expect(dampedOffset(0, 80)).toBe(0)
    expect(dampedOffset(-20, 80)).toBe(0)
    const d1 = dampedOffset(40, 80)
    const d2 = dampedOffset(120, 80)
    const d3 = dampedOffset(600, 80)
    expect(d1).toBeGreaterThan(0)
    expect(d2).toBeGreaterThan(d1)
    expect(d3).toBeLessThanOrEqual(80)
  })

  it("evaluates bottom-sheet dismissal by distance or fast flick", () => {
    expect(shouldDismissSheet(85, 400)).toBe(true)
    expect(shouldDismissSheet(50, 180)).toBe(true)
    expect(shouldDismissSheet(50, 420)).toBe(false)
    expect(shouldDismissSheet(20, 100)).toBe(false)
  })

  it("evaluates horizontal swipe direction while rejecting vertical-dominant moves", () => {
    expect(shouldTriggerHorizontalSwipe(-80, 10, 300)).toBe("left")
    expect(shouldTriggerHorizontalSwipe(75, -12, 300)).toBe("right")
    expect(shouldTriggerHorizontalSwipe(-50, 5, 160)).toBe("left")
    expect(shouldTriggerHorizontalSwipe(-80, 75, 200)).toBeNull()
    expect(shouldTriggerHorizontalSwipe(30, 0, 120)).toBeNull()
  })

  it("maps adjacent top-level mobile pages and respects boundaries", () => {
    expect(adjacentMobilePage("lxsz", "left")).toBe("zt")
    expect(adjacentMobilePage("lxsz", "right")).toBeNull()
    expect(adjacentMobilePage("zt", "left")).toBe("strategy")
    expect(adjacentMobilePage("zt", "right")).toBe("lxsz")
    expect(adjacentMobilePage("strategy", "left")).toBe("watch")
    expect(adjacentMobilePage("jjzt", "right")).toBe("zt")
    expect(adjacentMobilePage("watch", "left")).toBeNull()
    expect(adjacentMobilePage("watch", "right")).toBe("strategy")
  })

  it("steps K-line spans on two-finger pinch/spread and stays bounded", () => {
    const spans = [20, 45, 90, 260] as const
    expect(stepPinchSpan(spans, 45, 1.3)).toBe(20)
    expect(stepPinchSpan(spans, 20, 1.4)).toBeNull()
    expect(stepPinchSpan(spans, 45, 0.75)).toBe(90)
    expect(stepPinchSpan(spans, 260, 0.7)).toBeNull()
    expect(stepPinchSpan(spans, 45, 1.05)).toBeNull()
  })

  it("detects horizontal-ignore / input ancestors and scrolled vertical ancestors", () => {
    const root = document.createElement("div")
    const ignored = document.createElement("div")
    ignored.dataset.gestureIgnore = "horizontal"
    const child = document.createElement("span")
    ignored.appendChild(child)
    const input = document.createElement("input")
    const innerScroll = document.createElement("div")
    innerScroll.scrollTop = 24
    const innerChild = document.createElement("p")
    innerScroll.appendChild(innerChild)
    root.append(ignored, input, innerScroll)

    expect(hasHorizontalScrollAncestor(child, root)).toBe(true)
    expect(hasHorizontalScrollAncestor(input, root)).toBe(true)
    expect(hasHorizontalScrollAncestor(innerChild, root)).toBe(false)
    expect(hasScrolledVerticalAncestor(innerChild, root)).toBe(true)
    expect(hasScrolledVerticalAncestor(child, root)).toBe(false)
  })

  it("handles SVGElement and Text node targets across ancestor and interactive checks", () => {
    const root = document.createElement("div")

    const ignored = document.createElement("div")
    ignored.setAttribute("data-gesture-ignore", "horizontal")
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
    svg.appendChild(path)
    ignored.appendChild(svg)

    const btn = document.createElement("button")
    const btnText = document.createTextNode("切换")
    const btnSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    btn.append(btnText, btnSvg)

    const hScroll = document.createElement("div")
    hScroll.scrollLeft = 18
    const hText = document.createTextNode("横滚文本")
    hScroll.appendChild(hText)

    const vScroll = document.createElement("div")
    vScroll.scrollTop = 30
    const vText = document.createTextNode("纵滚文本")
    vScroll.appendChild(vText)

    root.append(ignored, btn, hScroll, vScroll)

    expect(hasHorizontalScrollAncestor(path, root)).toBe(true)
    expect(hasScrolledHorizontalOrInputAncestor(path, root)).toBe(true)
    expect(hasScrolledHorizontalOrInputAncestor(hText, root)).toBe(true)
    expect(hasScrolledVerticalAncestor(vText, root)).toBe(true)
    expect(isInteractiveTouchTarget(btnText)).toBe(true)
    expect(isInteractiveTouchTarget(btnSvg)).toBe(true)
    expect(isInteractiveTouchTarget(vText)).toBe(false)
  })
})
