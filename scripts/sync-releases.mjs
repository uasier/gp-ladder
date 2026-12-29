#!/usr/bin/env node
/**
 * 从 GitHub Releases API 拉取公开版本清单并写入静态 JSON（供 GitHub Pages 与离线兜底使用）。
 *
 * 用法：
 *   node scripts/sync-releases.mjs                         → 写入 site/releases.json
 *   node scripts/sync-releases.mjs --out _site/releases.json
 *   node scripts/sync-releases.mjs --strict                → API 失败时返回非零退出码
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { latestStable, normalizeReleases } from "../site/releases.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = process.env.GITHUB_REPOSITORY || "uasier/gp-ladder";
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";

export function parseArgs(argv) {
  let out = path.join(root, "site/releases.json");
  let strict = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--out 缺少输出路径参数");
      }
      out = path.resolve(next);
      i += 1;
    } else if (arg === "--strict") {
      strict = true;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return { out, strict };
}

async function fetchJson(url) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "gp-ladder-pages-sync",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`GitHub API ${res.status} for ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAllReleases() {
  const all = [];
  for (let page = 1; page <= 5; page += 1) {
    const url = `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`;
    const batch = await fetchJson(url);
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function main() {
  const { out, strict } = parseArgs(process.argv.slice(2));
  try {
    const [rawReleases, rawLatest] = await Promise.all([
      fetchAllReleases(),
      fetchJson(`https://api.github.com/repos/${repo}/releases/latest`).catch(() => null),
    ]);
    const releases = normalizeReleases(rawReleases, { localDownloads: false, repo });
    if (releases.length === 0) {
      throw new Error("No published releases returned from GitHub API");
    }
    const preferred = typeof rawLatest?.tag_name === "string" ? rawLatest.tag_name : undefined;
    const latest = latestStable(releases, preferred)?.tag_name ?? releases[0].tag_name;
    const manifest = {
      latest,
      updatedAt: new Date().toISOString(),
      releases,
    };
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(`Synced ${releases.length} releases (latest: ${latest}) -> ${out}`);
  } catch (error) {
    if (!strict && existsSync(out)) {
      console.warn(`Warning: failed to refresh releases from GitHub API (${error.message}); keeping existing ${out}`);
      return;
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
