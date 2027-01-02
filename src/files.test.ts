import { describe, expect, it } from "vitest"
import { rowsToCsv, rowsToJson, timestampName } from "./files"
import type { StockRow } from "./types"

describe("rowsToCsv", () => {
  it("includes extra columns when present", () => {
    const csv = rowsToCsv([
      {
        序号: "1",
        股票代码: "000001",
        股票简称: "平安银行",
        "收盘价(元)": "10.00",
        散户指数: "-6.20%",
      },
    ])
    expect(csv.startsWith("\uFEFF")).toBe(true)
    expect(csv).toContain("股票代码")
    expect(csv).toContain("散户指数")
    expect(csv).toContain("000001")
    expect(csv).toContain("-6.20%")
  })

  it("exports volume ratio as a number column and leaves old snapshots blank", () => {
    const rows: StockRow[] = [
      { 股票代码: "000001", 量比: "1.25" },
      { 股票代码: "000002", 量比: "0.00" },
      { 股票代码: "000003" },
    ]
    const [header, ...data] = rowsToCsv(rows).trim().split("\n")
    const column = header.split(",").indexOf("量比")
    expect(column).toBeGreaterThan(-1)
    expect(data.map((line) => line.split(",")[column])).toEqual(["1.25", "0.00", ""])
    expect(JSON.parse(rowsToJson(rows))).toEqual(rows)
  })

  it("quotes fields containing carriage returns", () => {
    const csv = rowsToCsv([{ 股票代码: "000001", 股票简称: "测试\r换行" }])
    expect(csv).toContain('"测试\r换行"')
  })

  it("neutralizes spreadsheet formulas while preserving negative numeric cells", () => {
    const csv = rowsToCsv([
      { 股票代码: "000001", 股票简称: "=CMD|' /C calc'!A0", 所属行业: "@SUM(A1)", 散户指数: "-6.20%", 今日涨跌幅: "-1.5" },
    ])
    expect(csv).toContain("'=CMD|' /C calc'!A0")
    expect(csv).toContain("'@SUM(A1)")
    expect(csv).toContain("-6.20%")
    expect(csv).toContain("-1.5")
    expect(csv).not.toContain("'-6.20%")
  })

  it("exports strategy and CYQ chip columns when present", () => {
    const csv = rowsToCsv([
      {
        股票代码: "000555",
        股票简称: "神州信息",
        筹码样本日: "65",
        筹码获利盘: "97.0%",
        筹码集中度: "6.3%",
        近5日均换手: "19.39%",
      },
    ])
    expect(csv).toContain("筹码样本日")
    expect(csv).toContain("筹码获利盘")
    expect(csv).toContain("筹码集中度")
    expect(csv).toContain("近5日均换手")
    expect(csv).toContain("97.0%")
  })
})

describe("timestampName", () => {
  it("uses board prefix and extension", () => {
    expect(timestampName("html")).toMatch(/^lxsz_rankings_\d{8}_\d{6}\.html$/)
    expect(timestampName("csv", "zt")).toMatch(/^zt_rankings_\d{8}_\d{6}\.csv$/)
    expect(timestampName("apk")).toMatch(/\.apk$/)
  })
})

describe("rowsToJson", () => {
  it("pretty prints array", () => {
    const text = rowsToJson([{ 股票代码: "000001" }])
    expect(JSON.parse(text)[0]["股票代码"]).toBe("000001")
  })
})
