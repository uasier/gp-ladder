import { EXTRA_FIELDS, FIELDS } from "./fields"
import type { BoardKind, StockRow } from "./types"

const BLOB_REVOKE_DELAY_MS = 60_000

export function rowsToJson(rows: StockRow[]): string {
  return `${JSON.stringify(rows, null, 2)}\n`
}

function isNumericSignedCsvCell(value: string): boolean {
  const stripped = value.replace(/[%,万亿]+$/u, "").replace(/,/g, "")
  if (!stripped) return false
  const n = Number(stripped)
  return Number.isFinite(n)
}

export function rowsToCsv(rows: StockRow[]): string {
  const fieldnames = [...FIELDS]
  for (const extra of EXTRA_FIELDS) {
    if (rows.some((row) => extra in row) && !fieldnames.includes(extra)) {
      fieldnames.push(extra)
    }
  }
  const escape = (value: string) => {
    const first = value[0]
    const trimmed = value.trimStart()
    const lead = trimmed[0]
    const guarded =
      first === "\t" ||
      first === "\r" ||
      lead === "=" ||
      lead === "@" ||
      ((lead === "+" || lead === "-") && !isNumericSignedCsvCell(trimmed))
        ? `'${value}`
        : value
    if (/[",\n\r]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`
    return guarded
  }
  const lines = [fieldnames.join(",")]
  for (const row of rows) {
    lines.push(fieldnames.map((key) => escape(row[key] ?? "")).join(","))
  }
  return `\uFEFF${lines.join("\n")}\n`
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.style.display = "none"
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS)
}

export function downloadText(filename: string, text: string, mime: string) {
  downloadBlob(filename, new Blob([text], { type: mime }))
}

export function timestampName(ext: string, board: BoardKind = "lxsz"): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${board}_rankings_${stamp}.${ext}`
}
