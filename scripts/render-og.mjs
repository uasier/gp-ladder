#!/usr/bin/env node
/**
 * 用本机 Chrome 截分享图。汉字必须精确，因此不用生成模型出图。
 *   node scripts/render-og.mjs           → public/og.png（1200×630）
 *   node scripts/render-og.mjs --github  → docs/github-social.png（1280×640）
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean)
const chrome = chromeCandidates.find((candidate) => existsSync(candidate))
const target = process.argv.includes("--github") ? "github" : "og"
const html = join(
  root,
  target === "github" ? "scripts/github-social.html" : "scripts/og-card.html",
)
const out = join(root, target === "github" ? "docs/github-social.png" : "public/og.png")
const size = target === "github" ? "1280,640" : "1200,630"

if (!chrome) {
  console.error("未找到 Google Chrome / Chromium（可通过 CHROME_PATH 指定），无法渲染 OG 图")
  process.exit(1)
}

mkdirSync(dirname(out), { recursive: true })

const result = spawnSync(
  chrome,
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    "--force-device-scale-factor=1",
    `--window-size=${size}`,
    `--screenshot=${out}`,
    pathToFileURL(html).href,
  ],
  { stdio: "inherit", timeout: 30_000 },
)

if (result.error || result.status !== 0) {
  if (result.error) console.error(result.error.message)
  process.exit(result.status ?? 1)
}

if (process.platform === "darwin") {
  const info = spawnSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", out], {
    encoding: "utf8",
  })
  if (info.stdout) console.log(info.stdout.trim())
}
console.log(`已写入 ${out}`)
