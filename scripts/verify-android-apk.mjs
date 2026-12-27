#!/usr/bin/env node
/**
 * 校验发布 APK 使用固定证书，且 versionCode 随语义版本递增。
 * 证书不一致时 Android 会拒绝覆盖安装，只能卸载重装。
 *
 *   node scripts/verify-android-apk.mjs dist-android/gp-ladder_0.2.7_aarch64.apk
 */

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

export function androidVersionCode(version) {
  const parts = String(version).trim().replace(/^v/i, "").split(".")
  if (parts.length !== 3 || parts.some((part) => !/^\d+$/.test(part))) {
    throw new Error(`非法版本号: ${version}`)
  }
  const [major, minor, patch] = parts.map(Number)
  if (minor >= 1000 || patch >= 1000) {
    throw new Error(`版本号段超出 0..999 范围: ${version}`)
  }
  const code = major * 1_000_000 + minor * 1_000 + patch
  if (!Number.isSafeInteger(code) || code < 1 || code > 2_100_000_000) {
    throw new Error(`versionCode 超出范围: ${code}`)
  }
  return code
}

export function parseSignerSha256List(text) {
  const matches = [...String(text).matchAll(/SHA-256 digest:\s*([0-9a-fA-F]{64})/g)].map(
    (m) => m[1].toLowerCase(),
  )
  if (!matches.length) throw new Error("未找到 APK 证书 SHA-256")
  return matches
}

export function parseSignerSha256(text) {
  return parseSignerSha256List(text)[0]
}

export function parseVersionCode(badging) {
  const match = String(badging).match(/\bversionCode='(\d+)'/)
  if (!match) throw new Error("未找到 versionCode")
  return Number(match[1])
}

export function expectedReleaseCert(text = readFileSync(join(root, "src-tauri/gen/android/release-cert.sha256"), "utf8")) {
  const cert = String(text).trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(cert)) throw new Error("release-cert.sha256 格式不正确")
  return cert
}

export function compareBuildToolsVersion(a, b) {
  const pa = String(a).split(/[^0-9]+/).filter(Boolean).map(Number)
  const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return String(a).localeCompare(String(b))
}

export function findAndroidTool(name, roots = androidSdkRoots()) {
  const found = []
  for (const sdk of roots) {
    const tools = join(sdk, "build-tools")
    if (!existsSync(tools)) continue
    for (const version of readdirSync(tools)) {
      const candidate = join(tools, version, name)
      if (existsSync(candidate)) found.push({ version, candidate })
    }
  }
  found.sort((a, b) => compareBuildToolsVersion(a.version, b.version))
  return found.at(-1)?.candidate || null
}

export function verifyAndroidApk({ version, cert, signerText, badging }) {
  const certs = parseSignerSha256List(signerText)
  if (certs.length !== 1) {
    throw new Error(`APK 存在多个签名证书（${certs.length} 个），拒绝发布`)
  }
  const actualCert = certs[0]
  if (actualCert !== cert) {
    throw new Error(`APK 证书与固定发布证书不一致: ${actualCert}`)
  }
  const actualCode = parseVersionCode(badging)
  const expectedCode = androidVersionCode(version)
  if (actualCode !== expectedCode) {
    throw new Error(`versionCode ${actualCode} 与版本 ${version} 期望的 ${expectedCode} 不一致`)
  }
  return { cert: actualCert, versionCode: actualCode }
}

function androidSdkRoots() {
  const home = process.env.HOME
  const localAppData = process.env.LOCALAPPDATA
  return [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    home ? join(home, "Library/Android/sdk") : "",
    home ? join(home, "Android/Sdk") : "",
    localAppData ? join(localAppData, "Android/Sdk") : "",
  ].filter(Boolean)
}

function readPackageVersion() {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
}

function isDirectRun() {
  const entry = process.argv[1]
  return Boolean(entry) && import.meta.url === pathToFileURL(resolve(entry)).href
}

if (isDirectRun()) {
  const apk = process.argv[2]
  if (!apk) {
    console.error("用法: node scripts/verify-android-apk.mjs <apk>")
    process.exit(1)
  }
  const apksigner = findAndroidTool("apksigner")
  const aapt = findAndroidTool("aapt")
  if (!apksigner || !aapt) {
    throw new Error("未找到 apksigner 或 aapt，无法确认 APK 签名")
  }
  const result = verifyAndroidApk({
    version: readPackageVersion(),
    cert: expectedReleaseCert(),
    signerText: execFileSync(apksigner, ["verify", "--print-certs", apk], { encoding: "utf8" }),
    badging: execFileSync(aapt, ["dump", "badging", apk], { encoding: "utf8" }),
  })
  console.log(`Android signature OK: versionCode ${result.versionCode}, cert ${result.cert.slice(0, 12)}…`)
}
