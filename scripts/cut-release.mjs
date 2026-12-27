#!/usr/bin/env node
/**
 * 本地打发布 tag：同步版本 → 提交 → 打 vX.Y.Z。
 * 不推送远程；推送 tag 后由 GitHub Actions Build 工作流编译并上传 Release。
 *
 *   npm run release:tag -- 0.2.0
 */

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const VERSION_FILES = [
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
]
const raw = process.argv[2] || ""
const ver = raw.trim().replace(/^v/i, "")
if (!/^\d+\.\d+\.\d+$/.test(ver)) {
  console.error("用法: npm run release:tag -- 0.2.0")
  process.exit(1)
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit" })
  if (res.status !== 0) process.exit(res.status ?? 1)
}

// 预检：禁止把未提交的暂存改动或版本文件上的未暂存修改混入发布 commit
const staged = spawnSync("git", ["diff", "--cached", "--name-only"], {
  cwd: root,
  encoding: "utf8",
})
if (staged.status !== 0) {
  console.error("无法检查 git 暂存区状态")
  process.exit(staged.status ?? 1)
}
if (String(staged.stdout || "").trim()) {
  console.error("暂存区有未提交的文件，请先提交或取消暂存后再执行发布：\n" + staged.stdout.trim())
  process.exit(1)
}

const dirtyVersion = spawnSync("git", ["diff", "--name-only", "--", ...VERSION_FILES], {
  cwd: root,
  encoding: "utf8",
})
if (dirtyVersion.status !== 0) {
  console.error("无法检查版本文件工作区状态")
  process.exit(dirtyVersion.status ?? 1)
}
if (String(dirtyVersion.stdout || "").trim()) {
  console.error("以下版本文件有未提交的修改，请先处理后再执行发布：\n" + dirtyVersion.stdout.trim())
  process.exit(1)
}

const existingTag = spawnSync("git", ["rev-parse", "-q", "--verify", `refs/tags/v${ver}`], {
  cwd: root,
  stdio: "ignore",
})
if (existingTag.status === 0) {
  console.error(`tag v${ver} 已存在，请检查版本号后再重试`)
  process.exit(1)
}

const currentVer = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
if (currentVer === ver) {
  console.error(`当前仓库版本已是 ${ver}，无需重复同步；如仅需打 tag 请手动执行 git tag`)
  process.exit(1)
}

run("node", ["scripts/sync-version.mjs", "--set", ver])
run("git", ["add", "--", ...VERSION_FILES])
run("git", ["commit", "-m", `chore: 发布 v${ver}`])
run("git", ["tag", "-a", `v${ver}`, "-m", `连涨天梯 v${ver}`])
console.log(`已提交并打 tag v${ver}。推送：\n  git push origin HEAD && git push origin v${ver}`)
