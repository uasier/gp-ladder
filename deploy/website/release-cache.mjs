import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import {
  isSafeAssetName,
  isSafeTag,
  localDownloadUrl,
  normalizeReleases,
} from "../../site/releases.js";

export const REFRESH_MS = 15 * 60 * 1000;

async function readJson(filename) {
  try { return JSON.parse(await readFile(filename, "utf8")); }
  catch { return null; }
}

async function writeJsonAtomic(filename, value) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o644 });
    await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function sleepAbortable(ms, signal) {
  if (signal?.aborted) return;
  await new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function pruneUnreferencedAssets(dataDir, activeFiles) {
  const assetsRoot = path.join(dataDir, "assets");
  let tagEntries;
  try {
    tagEntries = await readdir(assetsRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const tagEntry of tagEntries) {
    if (!tagEntry.isDirectory()) continue;
    const tagDir = path.join(assetsRoot, tagEntry.name);
    let digestEntries;
    try {
      digestEntries = await readdir(tagDir, { withFileTypes: true });
    } catch {
      continue;
    }
    let keptInTag = 0;
    for (const digestEntry of digestEntries) {
      const digestDir = path.join(tagDir, digestEntry.name);
      if (!digestEntry.isDirectory()) {
        await unlink(digestDir).catch(() => undefined);
        continue;
      }
      let files;
      try {
        files = await readdir(digestDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const keepDir = files.some(
        (file) => file.isFile() && activeFiles.has(path.join(digestDir, file.name)),
      );
      if (!keepDir) {
        await rm(digestDir, { recursive: true, force: true }).catch(() => undefined);
      } else {
        for (const file of files) {
          const full = path.join(digestDir, file.name);
          if (!file.isFile() || !activeFiles.has(full)) {
            await rm(full, { recursive: true, force: true }).catch(() => undefined);
          }
        }
        keptInTag += 1;
      }
    }
    if (keptInTag === 0) {
      await rm(tagDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

const SYNC_LOCK_STALE_MS = 5 * 60 * 1000;
const SYNC_LOCK_HEARTBEAT_MS = 30 * 1000;
const TEMP_SWEEP_GRACE_MS = 10 * 60 * 1000;

function filterMirroredReleases(releases) {
  return releases.map((release) => ({
    ...release,
    assets: (release.assets || []).filter((asset) => !/\.app\.tar\.gz$/i.test(String(asset?.name || ""))),
  }));
}

async function acquireSyncLock(dataDir, signal) {
  await mkdir(dataDir, { recursive: true });
  const lockPath = path.join(dataDir, ".sync.lock");
  const token = `${process.pid}:${Date.now()}:${randomUUID()}`;
  const deadline = Date.now() + 30_000;
  while (true) {
    if (signal?.aborted) throw new Error("Release sync aborted while waiting for lock");
    try {
      const fh = await open(lockPath, "wx", 0o644);
      try {
        await fh.writeFile(token, "utf8");
      } finally {
        await fh.close();
      }
      const heartbeat = setInterval(() => {
        const now = new Date();
        void utimes(lockPath, now, now).catch(() => undefined);
      }, SYNC_LOCK_HEARTBEAT_MS);
      heartbeat.unref?.();
      return async () => {
        clearInterval(heartbeat);
        try {
          const current = await readFile(lockPath, "utf8");
          if (current === token) await unlink(lockPath).catch(() => undefined);
        } catch {
          // ignore
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const st = await lstat(lockPath);
        if (Date.now() - st.mtimeMs > SYNC_LOCK_STALE_MS) {
          await unlink(lockPath).catch(() => undefined);
          continue;
        }
      } catch (statErr) {
        if (statErr?.code === "ENOENT") continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("Another release sync process holds .sync.lock");
      }
      await sleepAbortable(250, signal);
    }
  }
}

async function sweepTempFiles(dir, minAgeMs = 0, suffixes = [".part", ".tmp"]) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  await Promise.all(entries.map(async (entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await sweepTempFiles(full, minAgeMs, suffixes);
    } else if (entry.isFile() && suffixes.some((suffix) => entry.name.endsWith(suffix))) {
      if (minAgeMs > 0) {
        try {
          const info = await lstat(full);
          if (now - info.mtimeMs < minAgeMs) return;
        } catch {
          return;
        }
      }
      await unlink(full).catch(() => undefined);
    }
  }));
}

export class ReleaseCache {
  constructor({ dataDir, bootstrapPath, fetchImpl = fetch, logger = console, attempts = 3 }) {
    this.dataDir = dataDir;
    this.bootstrapPath = bootstrapPath;
    this.fetch = fetchImpl;
    this.logger = logger;
    this.attempts = attempts;
    this.manifestPath = path.join(dataDir, "mirrored-releases.json");
    this.indexPath = path.join(dataDir, "assets.json");
    this.manifest = null;
    this.assetMap = new Map();
    this.index = {};
    this.verified = new Map();
    this.verifying = new Map();
    this.etagCache = new Map();
    this.publicCache = null;
    this.refreshing = null;
    this.failed = false;
  }

  get ready() { return Boolean(this.manifest?.releases.length); }

  #setManifest(next) {
    this.manifest = next;
    const map = new Map();
    if (next?.releases) {
      for (const release of next.releases) {
        for (const asset of release.assets || []) {
          map.set(`${release.tag_name}\0${asset.name}`, {
            asset,
            filename: this.filename(release.tag_name, asset),
          });
        }
      }
    }
    this.assetMap = map;
  }

  #isStale() {
    const updatedMs = this.manifest?.updatedAt ? Date.parse(this.manifest.updatedAt) : Number.NaN;
    return this.failed || !Number.isFinite(updatedMs) ||
      Date.now() - updatedMs > REFRESH_MS * 2;
  }

  publicManifestEntry() {
    if (!this.ready) return null;
    const stale = this.#isStale();
    if (
      this.publicCache &&
      this.publicCache.manifest === this.manifest &&
      this.publicCache.stale === stale
    ) {
      return this.publicCache;
    }
    const payload = {
      ...this.manifest,
      assetsReady: true,
      stale,
      releases: normalizeReleases(this.manifest, { localDownloads: true }),
    };
    const body = JSON.stringify(payload);
    const bodyBuf = Buffer.from(body, "utf8");
    const etag = `W/"${createHash("sha256").update(bodyBuf).digest("hex").slice(0, 24)}"`;
    const gzipBuf = gzipSync(bodyBuf, { level: 6 });
    const brBuf = brotliCompressSync(bodyBuf, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      },
    });
    this.publicCache = {
      manifest: this.manifest,
      stale,
      payload,
      body,
      bodyBuf,
      gzipBuf,
      brBuf,
      etag,
    };
    return this.publicCache;
  }

  publicManifest() {
    return this.publicManifestEntry()?.payload ?? null;
  }

  filename(tag, asset) {
    if (!isSafeTag(tag) || !isSafeAssetName(asset.name) ||
      !/^sha256:[a-f\d]{64}$/.test(asset.digest || "") ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0) {
      throw new Error(`Invalid release asset: ${tag}/${asset.name}`);
    }
    // Separate content versions also preserve the published file during failed replacements.
    return path.join(this.dataDir, "assets", tag, asset.digest.slice(7), asset.name);
  }

  async verifyFile(tag, asset) {
    return Boolean(await this.#verifyFileStat(tag, asset));
  }

  async #verifyFileStat(tag, asset) {
    const filename = this.filename(tag, asset);
    const pending = this.verifying.get(filename);
    if (pending) return pending;
    const job = this.#verifyFileInner(filename, tag, asset).finally(() => {
      if (this.verifying.get(filename) === job) this.verifying.delete(filename);
    });
    this.verifying.set(filename, job);
    return job;
  }

  async #verifyFileInner(filename, tag, asset) {
    try {
      const info = await lstat(filename, { bigint: true });
      if (!info.isFile() || info.size !== BigInt(asset.size)) return null;
      const fingerprint = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
      if (this.verified.get(filename) === fingerprint) return info;
      const indexKey = `${tag}/${asset.name}/${asset.digest}`;
      const indexed = this.index[indexKey];
      if (
        indexed &&
        indexed.fingerprint === fingerprint &&
        indexed.size === asset.size &&
        indexed.digest === asset.digest
      ) {
        this.verified.set(filename, fingerprint);
        return info;
      }
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      if (`sha256:${hash.digest("hex")}` !== asset.digest) return null;
      this.verified.set(filename, fingerprint);
      this.index[indexKey] = {
        size: asset.size,
        digest: asset.digest,
        fingerprint,
        verifiedAt: new Date().toISOString(),
      };
      this.indexDirty = true;
      return info;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async init() {
    // 仅清理超过宽限期的陈旧临时文件，避免与并行运行中的容器或 --sync-only 冲突
    await sweepTempFiles(this.dataDir, TEMP_SWEEP_GRACE_MS);
    const loadedIndex = await readJson(this.indexPath);
    this.index = loadedIndex && typeof loadedIndex === "object" && !Array.isArray(loadedIndex)
      ? loadedIndex
      : {};
    this.indexDirty = false;
    for (const filename of [this.manifestPath, path.join(this.dataDir, "releases.json"), this.bootstrapPath]) {
      const payload = await readJson(filename);
      if (!payload) continue;
      try {
        const releases = filterMirroredReleases(normalizeReleases(payload));
        if (!releases.length) continue;
        const checks = releases.flatMap(release => release.assets.map(asset => ({ tag: release.tag_name, asset })));
        let complete = true;
        let cursor = 0;
        const workers = Math.min(4, checks.length);
        await Promise.all(Array.from({ length: workers }, async () => {
          while (complete && cursor < checks.length) {
            const job = checks[cursor++];
            if (!(await this.verifyFile(job.tag, job.asset))) {
              complete = false;
              break;
            }
          }
        }));
        if (complete) {
          this.#setManifest({ ...payload, releases });
          break;
        }
      } catch (error) {
        this.logger.warn(`Cannot restore mirrored manifest: ${error.message}`);
      }
    }
    if (this.indexDirty) {
      this.indexDirty = false;
      const syncActive = await lstat(path.join(this.dataDir, ".sync.lock"))
        .then(() => true)
        .catch(() => false);
      if (!syncActive) {
        await writeJsonAtomic(this.indexPath, this.index).catch(() => undefined);
      }
    }
    return this.ready;
  }

  async github(endpoint, externalSignal) {
    const signal = externalSignal
      ? AbortSignal.any([AbortSignal.timeout(15000), externalSignal])
      : AbortSignal.timeout(15000);
    const headers = {
      Accept: "application/vnd.github+json",
      "User-Agent": "gp-ladder-download-site",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const cached = this.etagCache.get(endpoint);
    if (cached?.etag) headers["If-None-Match"] = cached.etag;
    const response = await this.fetch(`https://api.github.com/repos/uasier/gp-ladder/${endpoint}`, {
      headers,
      signal,
    });
    if (response.status === 304 && cached) {
      await response.body?.cancel?.().catch(() => undefined);
      return { data: cached.data, hasNext: cached.hasNext };
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new Error(`GitHub ${response.status}`);
    }
    const result = {
      data: await response.json(),
      hasNext: /rel="next"/.test(response.headers.get("link") || ""),
    };
    const etag = response.headers.get("etag");
    if (etag) {
      this.etagCache.set(endpoint, { etag, ...result });
    } else {
      this.etagCache.delete(endpoint);
    }
    return result;
  }

  async download(tag, asset, externalSignal) {
    if (externalSignal?.aborted) throw new Error(`${tag}/${asset.name}: aborted`);
    const filename = this.filename(tag, asset);
    if (await this.verifyFile(tag, asset)) return;
    await mkdir(path.dirname(filename), { recursive: true });
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      if (externalSignal?.aborted) throw new Error(`${tag}/${asset.name}: aborted`);
      const temporary = `${filename}.${randomUUID()}.part`;
      try {
        const signal = externalSignal
          ? AbortSignal.any([AbortSignal.timeout(120000), externalSignal])
          : AbortSignal.timeout(120000);
        const response = await this.fetch(asset.browser_download_url, {
          headers: { Accept: "application/octet-stream", "User-Agent": "gp-ladder-download-site" },
          signal,
        });
        if (!response.ok || !response.body) {
          await response.body?.cancel?.().catch(() => undefined);
          throw new Error(`Download HTTP ${response.status}`);
        }
        const hash = createHash("sha256");
        let size = 0;
        const verify = new Transform({
          transform(chunk, encoding, callback) {
            size += chunk.length;
            if (size > asset.size) return callback(new Error("Size exceeds release metadata"));
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(temporary, { flags: "wx" }), { signal });
        if (size !== asset.size) throw new Error("Size mismatch");
        if (`sha256:${hash.digest("hex")}` !== asset.digest) throw new Error("SHA-256 mismatch");
        await rename(temporary, filename);
        const info = await lstat(filename, { bigint: true });
        const fingerprint = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
        this.verified.set(filename, fingerprint);
        this.index[`${tag}/${asset.name}/${asset.digest}`] = {
          size,
          digest: asset.digest,
          fingerprint,
          verifiedAt: new Date().toISOString(),
        };
        this.logger.log(`Mirrored ${tag}/${asset.name}: ${size} bytes, SHA-256 verified`);
        return;
      } catch (error) {
        if (attempt === this.attempts || externalSignal?.aborted) {
          throw new Error(`${tag}/${asset.name}: ${error.message}`);
        }
        await sleepAbortable(500 * attempt, externalSignal);
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
    }
  }

  refresh(signal) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.sync(signal).then(() => {
      this.failed = false;
      return true;
    }).catch(error => {
      this.failed = true;
      this.logger.warn(`Release refresh failed; keeping verified cache: ${error.message}`);
      return false;
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async sync(signal) {
    const releaseLock = await acquireSyncLock(this.dataDir, signal);
    try {
      await sweepTempFiles(path.join(this.dataDir, "assets"), 0, [".part"]);
      await sweepTempFiles(this.dataDir, TEMP_SWEEP_GRACE_MS, [".tmp"]);
      const rows = [];
      let lastPage = 1;
      for (let page = 1; page <= 20; page++) {
        lastPage = page;
        const result = await this.github(`releases?per_page=100&page=${page}`, signal);
        if (!Array.isArray(result.data)) throw new Error("Invalid release response");
        rows.push(...result.data);
        if (!result.hasNext) break;
        if (page === 20) throw new Error("Release pagination incomplete");
      }
      for (const key of this.etagCache.keys()) {
        const m = /^releases\?per_page=100&page=(\d+)$/.exec(key);
        if (m && Number(m[1]) > lastPage) this.etagCache.delete(key);
      }
      const releases = filterMirroredReleases(normalizeReleases(rows));
      if (!releases.length) throw new Error("Empty release response");
      const latest = await this.github("releases/latest", signal);
      if (!releases.some(release => release.tag_name === latest.data.tag_name && !release.prerelease))
        throw new Error("Latest stable release missing from catalog");
      const jobs = releases.flatMap(release => release.assets.map(asset => ({ tag: release.tag_name, asset })));
      let cursor = 0;
      const errors = [];
      // All workers settle before the lock is released, even if one download fails.
      await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, async () => {
        while (cursor < jobs.length) {
          if (signal?.aborted) {
            errors.push(new Error("Release sync aborted"));
            break;
          }
          const job = jobs[cursor++];
          try { await this.download(job.tag, job.asset, signal); }
          catch (error) { errors.push(error); }
        }
      }));
      if (errors.length) {
        this.indexDirty = false;
        await writeJsonAtomic(this.indexPath, this.index);
        throw new AggregateError(errors, errors.map(error => error.message).join("; "));
      }
      const next = { latest: latest.data.tag_name, updatedAt: new Date().toISOString(), releases };
      await writeJsonAtomic(this.manifestPath, next);
      this.#setManifest(next);

      // 仅在新清单成功发布后清理旧版/被替换的孤儿文件与缓存索引，避免磁盘持续膨胀。
      const activeFiles = new Set(jobs.map(job => this.filename(job.tag, job.asset)));
      const activeKeys = new Set(jobs.map(job => `${job.tag}/${job.asset.name}/${job.asset.digest}`));
      for (const key of Object.keys(this.index)) {
        if (!activeKeys.has(key)) delete this.index[key];
      }
      for (const file of this.verified.keys()) {
        if (!activeFiles.has(file)) this.verified.delete(file);
      }
      this.indexDirty = false;
      await writeJsonAtomic(this.indexPath, this.index);
      await pruneUnreferencedAssets(this.dataDir, activeFiles);

      this.logger.log(`Release cache ready: ${releases.length} releases, ${jobs.length} assets; latest ${next.latest}`);
    } finally {
      await releaseLock();
    }
  }

  async getDownload(tag, name) {
    const found = this.assetMap.get(`${tag}\0${name}`);
    if (!found) return null;
    const info = await this.#verifyFileStat(tag, found.asset);
    if (!info) return null;
    return { asset: found.asset, filename: found.filename, info, url: localDownloadUrl(tag, name) };
  }
}
