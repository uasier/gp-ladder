#!/usr/bin/env node
/**
 * 从矢量源文件 src-tauri/app-icon-source.svg 生成全平台图标：
 *   - src-tauri/app-icon-source.png（1024×1024 满幅母版，供 iOS / Windows 磁贴 / 分享图）
 *   - src-tauri/icons/{icon.icns, icon.ico, icon.png, 32x32, 64x64, 128x128, 128x128@2x}（Apple HIG 圆角阴影）
 *   - src-tauri/icons/android/**（#0F1522 深底 + 66% 安全区透明前景自适应图标）
 *   - public/{favicon.png, app-icon.png, apple-touch-icon.png}
 */
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const svgPath = join(root, "src-tauri/app-icon-source.svg")
const masterPng = join(root, "src-tauri/app-icon-source.png")
const iconsDir = join(root, "src-tauri/icons")
const publicDir = join(root, "public")

const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean)
const chrome = chromeCandidates.find((c) => existsSync(c))
if (!chrome) {
  console.error("未找到 Chrome / Chromium，请设置 CHROME_PATH")
  process.exit(1)
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit", ...opts })
  if (res.error) {
    console.error(`执行 ${cmd} 失败: ${res.error.message}`)
    process.exit(1)
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
}

if (process.platform !== "darwin") {
  console.error("scripts/generate-icons.mjs 当前依赖 macOS 内置 sips 缩放工具，请在 macOS 上执行。")
  process.exit(1)
}

function renderHtmlToPng(htmlFile, outPng, size, transparent = false) {
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--window-size=${size},${size}`,
    ...(transparent ? ["--default-background-color=00000000"] : []),
    `--screenshot=${outPng}`,
    pathToFileURL(htmlFile).href,
  ]
  const res = spawnSync(chrome, args, { stdio: "pipe", timeout: 30_000 })
  if (res.status !== 0) {
    console.error(res.stderr?.toString() || `Chrome 渲染失败: ${outPng}`)
    process.exit(res.status ?? 1)
  }
}

const rawSvg = readFileSync(svgPath, "utf8")
const innerSvg = rawSvg
  .replace(/^<svg[^>]*>/, "")
  .replace(/<\/svg>\s*$/, "")

const work = mkdtempSync(join(tmpdir(), "gp-icons-"))
try {
  // 1. 满幅 1024×1024 不透明母版（供 iOS / 分享卡 / 网页圆角头像）
  const fullHtml = join(work, "full.html")
  writeFileSync(
    fullHtml,
    `<!doctype html><style>html,body{margin:0;width:1024px;height:1024px;overflow:hidden;background:#090c14}svg{display:block;width:1024px;height:1024px}</style>${rawSvg}`,
  )
  renderHtmlToPng(fullHtml, masterPng, 1024, false)

  // 2. macOS Apple HIG 圆角母版（1024×1024 透明画布 + 824×824 居中圆角 + 柔和阴影与顶缘高光）
  const squircleHtml = join(work, "squircle.html")
  const squirclePng = join(work, "macos-squircle-1024.png")
  writeFileSync(
    squircleHtml,
    `<!doctype html>
<style>html,body{margin:0;width:1024px;height:1024px;overflow:hidden;background:transparent}</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <clipPath id="sq-clip">
      <rect x="100" y="100" width="824" height="824" rx="186" />
    </clipPath>
    <filter id="sq-shadow" x="-12%" y="-10%" width="124%" height="128%">
      <feDropShadow dx="0" dy="22" stdDeviation="24" flood-color="#000000" flood-opacity="0.34" />
    </filter>
    <linearGradient id="sq-rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.22" />
      <stop offset="45%" stop-color="#ffffff" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.25" />
    </linearGradient>
  </defs>
  <g filter="url(#sq-shadow)">
    <rect x="100" y="100" width="824" height="824" rx="186" fill="#090c14" />
    <g clip-path="url(#sq-clip)">
      <g transform="translate(100,100) scale(0.8046875)">
        ${innerSvg}
      </g>
    </g>
    <rect x="102" y="102" width="820" height="820" rx="184" fill="none" stroke="url(#sq-rim)" stroke-width="4" />
  </g>
</svg>`,
  )
  renderHtmlToPng(squircleHtml, squirclePng, 1024, true)

  // 3. 紧致圆角 32×32 Favicon（无 macOS 外边距，在浏览器标签页面积最大且边角柔顺）
  const faviconHtml = join(work, "favicon.html")
  const faviconPng = join(publicDir, "favicon.png")
  writeFileSync(
    faviconHtml,
    `<!doctype html>
<style>html,body{margin:0;width:256px;height:256px;overflow:hidden;background:transparent}</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="256" height="256">
  <defs><clipPath id="fav-clip"><rect x="0" y="0" width="1024" height="1024" rx="228" /></clipPath></defs>
  <g clip-path="url(#fav-clip)">${innerSvg}</g>
</svg>`,
  )
  const favicon256 = join(work, "favicon-256.png")
  renderHtmlToPng(faviconHtml, favicon256, 256, true)

  // 4. Android Adaptive Foreground（透明画布 + 图形按 66% 安全区居中，配合 #0F1522 背景）
  const fgHtml = join(work, "android-fg.html")
  const fgPng = join(work, "android-fg-1024.png")
  const fgInner = innerSvg
    .replace(/<rect width="1024" height="1024" fill="url\(#bg\)"\s*\/>/, "")
    .replace(/<rect width="1024" height="1024" fill="url\(#glow\)"\s*\/>/, "")
  writeFileSync(
    fgHtml,
    `<!doctype html>
<style>html,body{margin:0;width:1024px;height:1024px;overflow:hidden;background:transparent}</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <g transform="translate(174,174) scale(0.66)">
    ${fgInner}
  </g>
</svg>`,
  )
  renderHtmlToPng(fgHtml, fgPng, 1024, true)

  // 5. 先用满幅母版跑 tauri icon（生成 iOS / Windows 磁贴 / Android 传统图标骨架）
  run("npx", ["tauri", "icon", masterPng, "--ios-color", "#0F1522"])

  // 6. 再用 Apple HIG 圆角母版单独生成桌面端 icns / ico / png 并覆写桌面端图标
  const desktopOut = join(work, "desktop-icons")
  run("npx", ["tauri", "icon", squirclePng, "-o", desktopOut])
  for (const name of [
    "icon.icns",
    "icon.ico",
    "icon.png",
    "32x32.png",
    "64x64.png",
    "128x128.png",
    "128x128@2x.png",
  ]) {
    copyFileSync(join(desktopOut, name), join(iconsDir, name))
  }

  // 7. 更新 Android Adaptive Icon 背景色为 #0F1522 并生成各密度清晰前景图（同步到 icons/android 与 gen/android）
  const genAndroidRes = join(root, "src-tauri/gen/android/app/src/main/res")
  const iconsAndroidRes = join(iconsDir, "android")
  const androidResTargets = [iconsAndroidRes, genAndroidRes].filter((dir) => existsSync(dir))
  const androidForegroundSizes = [
    ["mipmap-mdpi", 108],
    ["mipmap-hdpi", 162],
    ["mipmap-xhdpi", 216],
    ["mipmap-xxhdpi", 324],
    ["mipmap-xxxhdpi", 432],
  ]
  for (const resDir of androidResTargets) {
    const bgXml = join(resDir, "values/ic_launcher_background.xml")
    if (existsSync(join(resDir, "values"))) {
      writeFileSync(
        bgXml,
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="ic_launcher_background">#0F1522</color>\n</resources>\n`,
      )
    }
    for (const [folder, px] of androidForegroundSizes) {
      const folderPath = join(resDir, folder)
      if (!existsSync(folderPath)) continue
      const dest = join(folderPath, "ic_launcher_foreground.png")
      run("sips", ["-z", String(px), String(px), fgPng, "--out", dest], { stdio: "pipe" })
    }
  }
  // 将 gen/android 里由 tauri icon 生成的最新 ic_launcher(.png/_round.png) 与 anydpi XML 同步回 icons/android，消除旧图标残留
  if (existsSync(genAndroidRes) && existsSync(iconsAndroidRes)) {
    for (const [folder] of androidForegroundSizes) {
      for (const file of ["ic_launcher.png", "ic_launcher_round.png"]) {
        const src = join(genAndroidRes, folder, file)
        const dst = join(iconsAndroidRes, folder, file)
        if (existsSync(src) && existsSync(join(iconsAndroidRes, folder))) {
          copyFileSync(src, dst)
        }
      }
    }
    const anydpiSrc = join(genAndroidRes, "mipmap-anydpi-v26/ic_launcher.xml")
    if (existsSync(anydpiSrc)) {
      mkdirSync(join(iconsAndroidRes, "mipmap-anydpi-v26"), { recursive: true })
      copyFileSync(anydpiSrc, join(iconsAndroidRes, "mipmap-anydpi-v26/ic_launcher.xml"))
    }
  }

  // 8. 生成 Web / PWA 图标（public/）
  run("sips", ["-z", "32", "32", favicon256, "--out", faviconPng], { stdio: "pipe" })
  run("sips", ["-z", "128", "128", masterPng, "--out", join(publicDir, "app-icon.png")], { stdio: "pipe" })
  run("sips", ["-z", "180", "180", masterPng, "--out", join(publicDir, "apple-touch-icon.png")], { stdio: "pipe" })
  run("sips", ["-z", "192", "192", masterPng, "--out", join(publicDir, "icon-192.png")], { stdio: "pipe" })
  run("sips", ["-z", "512", "512", masterPng, "--out", join(publicDir, "icon-512.png")], { stdio: "pipe" })

  // 9. 清理历史遗留的 .DS_Store
  rmSync(join(iconsDir, ".DS_Store"), { force: true })
  console.log("全平台图标生成完成！")
} finally {
  rmSync(work, { recursive: true, force: true })
}
