import { describe, expect, it } from "vitest"
import { inlineText, parseAnalysis, parseInline } from "./analysisView"

describe("parseInline", () => {
  it("splits bold markers", () => {
    const spans = parseInline("营收 **12.3亿**，净利率下滑")
    expect(spans).toEqual([
      { t: "text", v: "营收 " },
      { t: "strong", v: "12.3亿" },
      { t: "text", v: "，净利率下滑" },
    ])
  })
})

describe("parseAnalysis", () => {
  it("reads lead, focus, sections, items and risk", () => {
    const blocks = parseAnalysis(`## 短线结论
连涨过快，更像追高，小心回吐。

## 操作要点
- 不追今天的加速板
- 回踩 5 日线再看
- 板块走弱立刻走

## 一、盘面与动能
1. 连涨节奏：已连涨 **5** 天，今日加速
2. 量能换手：换手 **18%**，有天量迹象

## 操作计划
- 买点：回踩 **12.30**
- 止损：**11.80**

## 短线风险提示
- 高位放量
- 散户接盘
`)
    expect(blocks[0]).toMatchObject({ type: "lead" })
    expect(inlineText(blocks[0].type === "lead" ? blocks[0].text : [])).toContain("追高")
    const focus = blocks.find((b) => b.type === "focus")
    expect(focus?.type === "focus" ? focus.items.length : 0).toBe(3)
    expect(blocks.some((b) => b.type === "h" && b.text.includes("盘面"))).toBe(true)
    const items = blocks.filter((b) => b.type === "item")
    expect(items).toHaveLength(2)
    expect(items[0].type === "item" ? items[0].title : "").toBe("连涨节奏")
    const plan = blocks.find((b) => b.type === "plan")
    expect(plan?.type === "plan" ? plan.items.length : 0).toBe(2)
    const risk = blocks.find((b) => b.type === "risk")
    expect(risk?.type === "risk" ? risk.items.length : 0).toBe(2)
  })

  it("treats Chinese numbered headings as sections", () => {
    const blocks = parseAnalysis("一、市场博弈与筹码\n- 未见大股东减持公告（巨潮）")
    expect(blocks[0]).toEqual({ type: "h", text: "市场博弈与筹码" })
    expect(blocks[1].type).toBe("item")
  })

  it("supports h4 / higher Chinese headings and preserves URLs inside list items", () => {
    const blocks = parseAnalysis("#### 五、来源核对\n- https://example.com/notice")
    expect(blocks[0]).toEqual({ type: "h", text: "五、来源核对" })
    expect(blocks[1]).toMatchObject({ type: "item", title: undefined })
    expect(inlineText(blocks[1].type === "item" ? blocks[1].text : [])).toBe("https://example.com/notice")
  })

  it("parses Chinese numbered lists without spaces, bold titles, and skips empty sections", () => {
    const blocks = parseAnalysis(`## 操作要点
## 一、筹码结构
1、节奏：温和放量
- **筹码结构**：底部集中
## 短线风险提示
`)
    expect(blocks.some((b) => b.type === "focus")).toBe(false)
    expect(blocks.some((b) => b.type === "risk")).toBe(false)
    const items = blocks.filter((b) => b.type === "item")
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ type: "item", index: "1", title: "节奏" })
    expect(items[1]).toMatchObject({ type: "item", title: "筹码结构" })
  })

  it("trims leading whitespace before code fences and keeps mode after tables inside sections", () => {
    const blocks = parseAnalysis(`   \`\`\`markdown
## 操作计划
- 观察回踩 5 日线

| 价位 | 动作 |
| --- | --- |
| 10.50 | 低吸 |

- 跌破 9.80 止损
\`\`\`  `)
    expect(blocks.some((b) => b.type === "table")).toBe(true)
    const plans = blocks.filter((b) => b.type === "plan")
    expect(plans).toHaveLength(2)
    expect(plans[0].type === "plan" ? plans[0].items.length : 0).toBe(1)
    expect(plans[1].type === "plan" ? plans[1].items.length : 0).toBe(1)
  })

  it("preserves timestamps/ratios in list items, bold headings, and pipe-less GFM tables", () => {
    const blocks = parseAnalysis(`## **核心结论**
强势封板可观察。

## 一、盘口 **细节**
- 09:35 封板坚决，盈亏比 1:3 较佳
- 量价结构: 放量突破前高

指标 | 数值
--- | ---
获利盘 | 95%
集中度 | 8.2%
`)
    expect(blocks[0]).toMatchObject({ type: "lead" })
    expect(blocks.some((b) => b.type === "h" && b.text === "一、盘口 **细节**")).toBe(true)
    const items = blocks.filter((b) => b.type === "item")
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ type: "item", title: undefined })
    expect(inlineText(items[0].type === "item" ? items[0].text : [])).toBe("09:35 封板坚决，盈亏比 1:3 较佳")
    expect(items[1]).toMatchObject({ type: "item", title: "量价结构" })
    const table = blocks.find((b) => b.type === "table")
    expect(table?.type === "table" ? table.rows.length : 0).toBe(2)
  })
})
