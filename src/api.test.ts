import { afterEach, describe, expect, it, vi } from "vitest"
import { analyzeStockStream, clearWebSnapshotCache, detectTauri, getSnapshot, parseApiError } from "./api"

afterEach(() => {
  clearWebSnapshotCache()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("detectTauri", () => {
  it("is false without window internals", () => {
    expect(detectTauri({})).toBe(false)
    expect(detectTauri({ window: {} })).toBe(false)
  })

  it("is true when Tauri internals exist", () => {
    expect(detectTauri({ window: { __TAURI_INTERNALS__: {} } })).toBe(true)
    expect(detectTauri({ window: { isTauri: true } })).toBe(true)
  })
})

describe("parseApiError", () => {
  it("reads JSON error field", () => {
    expect(parseApiError(400, '{"error":"未找到 gp 仓库根目录"}')).toBe("未找到 gp 仓库根目录")
  })

  it("falls back to raw text", () => {
    expect(parseApiError(500, "boom")).toBe("boom")
  })

  it("falls back to HTTP status when empty", () => {
    expect(parseApiError(502, "  ")).toBe("HTTP 502")
  })
})

function makeSseResponse(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
}

describe("analyzeStockStream (Web SSE)", () => {
  it("handles multibyte UTF-8 split across chunks and mixed CRLF/LF framing", async () => {
    vi.stubGlobal("window", {})
    const enc = new TextEncoder()
    const frame1 = enc.encode('event: delta\r\ndata: {"delta":"涨停龙头"}\r\n\r\n')
    // 将多字节中文字符的字节在中间切开
    const splitAt = frame1.indexOf(0xe6) + 1
    const partA = frame1.slice(0, splitAt)
    const partB = frame1.slice(splitAt)
    const doneFrame = enc.encode(
      'event: done\ndata: {"code":"000001","name":"平安银行","analysis":"涨停龙头","score":86,"scoreLabel":"关注","scoreReason":"强","model":"deepseek-chat"}\n\n',
    )
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeSseResponse([partA, partB, doneFrame])))

    const deltas: string[] = []
    const res = await analyzeStockStream(
      { code: "000001", name: "平安银行", facts: {}, scene: "lxsz" },
      { onDelta: (d) => deltas.push(d) },
    )
    expect(deltas).toEqual(["涨停龙头"])
    expect(res.score).toBe(86)
    expect(res.analysis).toBe("涨停龙头")
  })

  it("surfaces clean errors on malformed done JSON or server error events", async () => {
    vi.stubGlobal("window", {})
    const enc = new TextEncoder()
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeSseResponse([enc.encode("event: done\ndata: {broken-json\n\n")])),
    )
    await expect(
      analyzeStockStream({ code: "000001", name: "平安银行", facts: {}, scene: "lxsz" }),
    ).rejects.toThrow("结束帧格式异常")

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeSseResponse([enc.encode('event: error\ndata: {"error":"上游限流"}\n\n')])),
    )
    await expect(
      analyzeStockStream({ code: "000001", name: "平安银行", facts: {}, scene: "lxsz" }),
    ).rejects.toThrow("上游限流")
  })

  it("strips only a single leading space after data: and cancels reader immediately on done", async () => {
    const enc = new TextEncoder()
    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    let calls = 0
    const fakeStream = {
      getReader: () => ({
        read: async () => {
          calls += 1
          if (calls === 1) {
            return {
              done: false,
              value: enc.encode(
                'event: delta\ndata: {"delta":"  缩进保留"}\n\nevent: done\ndata: {"code":"000001","name":"平安银行","analysis":"  缩进保留","score":80,"scoreLabel":"强","scoreReason":"好","model":"deepseek-chat"}\n\n',
              ),
            }
          }
          // 若未在 done 后立刻 cancel 退出，此处将永久挂起
          return new Promise(() => undefined)
        },
        cancel: cancelSpy,
        releaseLock: vi.fn(),
      }),
    }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200, body: fakeStream } as unknown as Response),
    )

    const deltas: string[] = []
    const res = await analyzeStockStream(
      { code: "000001", name: "平安银行", facts: {}, scene: "lxsz" },
      { onDelta: (d) => deltas.push(d) },
    )
    expect(deltas).toEqual(["  缩进保留"])
    expect(res.score).toBe(80)
    expect(cancelSpy).toHaveBeenCalledTimes(1)
  })
})

describe("getSnapshot Web ETag/304 cache", () => {
  it("sends If-None-Match and reuses exact cached Snapshot reference on 304", async () => {
    vi.stubGlobal("window", {})
    const body = JSON.stringify({
      rows: [{ 股票代码: "000001", 股票简称: "平安银行" }],
      updatedAt: "2026-12-31 15:05:00",
      count: 1,
      maxDays: 2,
      quoteAt: "2026-12-31 15:00:00",
      industries: ["银行"],
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(body, {
          status: 200,
          headers: { "content-type": "application/json", etag: 'W/"snap-1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { etag: 'W/"snap-1"' },
        }),
      )
    vi.stubGlobal("fetch", fetchMock)

    const first = await getSnapshot("lxsz")
    const second = await getSnapshot("lxsz")
    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][1]?.headers).toEqual({ "If-None-Match": 'W/"snap-1"' })
  })
})
