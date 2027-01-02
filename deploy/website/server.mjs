import http from "node:http";
import { open, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { isSafeAssetName, isSafeTag } from "../../site/releases.js";
import { ReleaseCache, REFRESH_MS } from "./release-cache.mjs";
import { parseRange } from "./ranges.mjs";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};
const COMPRESSIBLE_EXTS = new Set([
  ".html", ".js", ".css", ".json", ".webmanifest", ".txt", ".xml", ".svg",
]);
const DOWNLOAD_TYPES = {
  ".apk": "application/vnd.android.package-archive", ".dmg": "application/x-apple-diskimage",
  ".exe": "application/vnd.microsoft.portable-executable", ".gz": "application/gzip",
};
const MAX_MEM_FILE_BYTES = 512 * 1024;
const MAX_MEM_ENTRIES = 64;

function matchesIfNoneMatch(header, etag) {
  if (!header) return false;
  return header.split(",").some((raw) => {
    const value = raw.trim();
    return value === etag || value === `W/${etag}` || `W/${value}` === etag || value === "*";
  });
}

function negotiateEncoding(acceptHeader) {
  if (!acceptHeader || typeof acceptHeader !== "string") return null;
  let br = false;
  let gzip = false;
  for (const part of acceptHeader.split(",")) {
    const [rawName, ...params] = part.trim().toLowerCase().split(";");
    const name = rawName.trim();
    if (name !== "br" && name !== "gzip") continue;
    let q = 1;
    for (const p of params) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(p.trim());
      if (m) q = Number(m[1]);
    }
    if (!Number.isFinite(q) || q <= 0) continue;
    if (name === "br") br = true;
    else if (name === "gzip") gzip = true;
  }
  if (br) return "br";
  if (gzip) return "gzip";
  return null;
}

function json(req, res, value, status = 200, control = "no-store", extraHeaders = {}) {
  const buf = Buffer.isBuffer(value)
    ? value
    : Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.byteLength,
    "Cache-Control": control,
    ...extraHeaders,
  });
  res.end(req.method === "HEAD" ? undefined : buf);
}

function cacheControlForStatic(ext, versioned) {
  if (versioned && (ext === ".js" || ext === ".css")) {
    return "public, max-age=31536000, immutable";
  }
  if (ext === ".png" || ext === ".jpg" || ext === ".webp" || ext === ".ico") {
    return "public, max-age=86400";
  }
  return "no-cache";
}

function sendCachedStatic(req, res, cached, contentType, versioned) {
  const cacheControl = cacheControlForStatic(cached.ext, versioned);
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "Last-Modified": cached.lastModified,
    ETag: cached.etag,
  };
  if (cached.compressible) {
    headers.Vary = "Accept-Encoding";
  }
  const inm = req.headers["if-none-match"];
  if (matchesIfNoneMatch(inm, cached.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (!inm && req.headers["if-modified-since"]) {
    const ims = Date.parse(req.headers["if-modified-since"]);
    if (Number.isFinite(ims) && cached.mtimeSecMs <= ims) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }
  let body = cached.raw;
  if (cached.compressible) {
    const encoding = negotiateEncoding(req.headers["accept-encoding"]);
    if (encoding === "br" && cached.br && cached.br.byteLength < body.byteLength) {
      body = cached.br;
      headers["Content-Encoding"] = "br";
    } else if (encoding === "gzip" && cached.gz && cached.gz.byteLength < body.byteLength) {
      body = cached.gz;
      headers["Content-Encoding"] = "gzip";
    }
  }
  headers["Content-Length"] = body.byteLength;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

async function sendFile(
  req,
  res,
  filename,
  contentType,
  { asset = null, versioned = false, staticCache = null } = {},
) {
  if (!asset && staticCache) {
    const hit = staticCache.get(filename);
    if (hit) {
      sendCachedStatic(req, res, hit, contentType, versioned);
      return;
    }
  }

  const handle = await open(filename, "r");
  let handedOff = false;
  try {
    const info = await handle.stat();
    if (!info.isFile() || (asset && info.size !== asset.size)) {
      return json(req, res, { error: "Not found" }, 404);
    }
    const ext = path.extname(filename).toLowerCase();
    const etag = asset ? `"${asset.digest}"` : `W/"${info.size}-${Math.floor(info.mtimeMs)}"`;
    const mtimeSecMs = Math.floor(info.mtimeMs / 1000) * 1000;

    // 小体积静态资源惰性常驻内存并复用预压缩 .br/.gz sidecar，后续命中零磁盘 I/O
    if (!asset && staticCache && info.size <= MAX_MEM_FILE_BYTES) {
      const raw = await handle.readFile();
      const compressible = COMPRESSIBLE_EXTS.has(ext);
      let br = null;
      let gz = null;
      if (compressible && raw.byteLength >= 256) {
        [br, gz] = await Promise.all([
          readFile(`${filename}.br`).catch(() => null),
          readFile(`${filename}.gz`).catch(() => null),
        ]);
        if (!br) {
          br = brotliCompressSync(raw, {
            params: {
              [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
              [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
            },
          });
        }
        if (!gz) {
          gz = gzipSync(raw, { level: 6 });
        }
      }
      const cached = {
        ext,
        raw,
        br,
        gz,
        compressible,
        etag,
        lastModified: info.mtime.toUTCString(),
        mtimeSecMs,
      };
      if (staticCache.size >= MAX_MEM_ENTRIES) {
        const oldest = staticCache.keys().next().value;
        if (oldest) staticCache.delete(oldest);
      }
      staticCache.set(filename, cached);
      sendCachedStatic(req, res, cached, contentType, versioned);
      return;
    }

    const cacheControl = asset
      ? "public, max-age=3600, must-revalidate"
      : cacheControlForStatic(ext, versioned);
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      "Last-Modified": info.mtime.toUTCString(),
      ETag: etag,
    };
    if (asset) {
      headers["Accept-Ranges"] = "bytes";
      const safeFallback = asset.name.replace(/["\\]/g, "_");
      const encoded = encodeURIComponent(asset.name).replace(
        /['()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      headers["Content-Disposition"] = `attachment; filename="${safeFallback}"; filename*=UTF-8''${encoded}`;
    }
    const inm = req.headers["if-none-match"];
    if (matchesIfNoneMatch(inm, etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    if (!inm && !asset && req.headers["if-modified-since"]) {
      const ims = Date.parse(req.headers["if-modified-since"]);
      if (Number.isFinite(ims) && mtimeSecMs <= ims) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
    }
    const ifRange = req.headers["if-range"]?.trim();
    const matchesRange = !ifRange || ifRange === etag ||
      (!ifRange.startsWith('"') && !ifRange.startsWith("W/") && Date.parse(ifRange) === mtimeSecMs);
    const range = asset && req.method === "GET" && matchesRange ? parseRange(req.headers.range, info.size) : null;
    if (range === "invalid") {
      res.writeHead(416, {
        "Content-Range": `bytes */${info.size}`,
        "Content-Length": 0,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }
    if (res.destroyed || res.closed || req.destroyed) {
      return;
    }
    headers["Content-Length"] = range ? range.end - range.start + 1 : info.size;
    if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${info.size}`;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = handle.createReadStream(range ? { start: range.start, end: range.end, autoClose: true } : { autoClose: true });
    handedOff = true;
    stream.on("error", (err) => {
      if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") {
        console.error("File stream error:", err.message);
      }
      res.destroy();
    });
    if (res.destroyed || res.closed || req.destroyed) {
      stream.destroy();
      return;
    }
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  } finally {
    if (!handedOff) {
      await handle.close().catch(() => undefined);
    }
  }
}

export function createWebsiteServer({ root, cache }) {
  const siteRoot = path.resolve(root);
  const staticCache = new Map();
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!["GET", "HEAD"].includes(req.method)) {
      res.setHeader("Allow", "GET, HEAD");
      return json(req, res, { error: "Method not allowed" }, 405);
    }
    try {
      const rawUrl = req.url || "/";
      const queryIndex = rawUrl.indexOf("?");
      const rawPath = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
      const queryString = queryIndex >= 0 ? rawUrl.slice(queryIndex) : "";
      const pathname = decodeURIComponent(rawPath);
      if (pathname === "/healthz")
        return json(req, res, { ok: cache.ready, releases: cache.manifest?.releases.length || 0, assetsReady: cache.ready }, cache.ready ? 200 : 503);
      if (pathname === "/api/releases" || pathname === "/releases.json") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (!cache.ready) {
          return json(req, res, { error: "Release cache is synchronizing" }, 503);
        }
        const entry = cache.publicManifestEntry();
        const control = "public, max-age=60, stale-if-error=86400";
        if (matchesIfNoneMatch(req.headers["if-none-match"], entry.etag)) {
          res.writeHead(304, { "Cache-Control": control, ETag: entry.etag, Vary: "Accept-Encoding" });
          return res.end();
        }
        const encoding = negotiateEncoding(req.headers["accept-encoding"]);
        const extraHeaders = { ETag: entry.etag, Vary: "Accept-Encoding" };
        let payload = entry.bodyBuf;
        if (encoding === "br" && entry.brBuf && entry.brBuf.byteLength < payload.byteLength) {
          payload = entry.brBuf;
          extraHeaders["Content-Encoding"] = "br";
        } else if (encoding === "gzip" && entry.gzipBuf && entry.gzipBuf.byteLength < payload.byteLength) {
          payload = entry.gzipBuf;
          extraHeaders["Content-Encoding"] = "gzip";
        }
        return json(req, res, payload, 200, control, extraHeaders);
      }
      if (pathname.startsWith("/downloads/")) {
        const parts = pathname.slice("/downloads/".length).split("/");
        if (parts.length !== 2 || !isSafeTag(parts[0]) || !isSafeAssetName(parts[1]))
          return json(req, res, { error: "Not found" }, 404);
        const download = await cache.getDownload(...parts);
        if (!download) return json(req, res, { error: "Not found" }, 404);
        const ext = path.extname(download.filename).toLowerCase();
        return await sendFile(req, res, download.filename, DOWNLOAD_TYPES[ext] || "application/octet-stream", {
          asset: download.asset,
        });
      }
      if (pathname.includes("\0") || pathname.includes("\\") || pathname.split("/").some(part => part.startsWith(".")))
        return json(req, res, { error: "Not found" }, 404);
      const filename = path.resolve(siteRoot, pathname === "/" ? "index.html" : pathname.replace(/^\/+/, ""));
      const ext = path.extname(filename).toLowerCase();
      const type = TYPES[ext];
      if (!filename.startsWith(`${siteRoot}${path.sep}`) || !type)
        return json(req, res, { error: "Not found" }, 404);
      await sendFile(req, res, filename, type, {
        versioned: /^\?v=[0-9a-f]{12}$/.test(queryString),
        staticCache,
      });
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error instanceof URIError) {
        return json(req, res, { error: "Bad request" }, 400);
      }
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EISDIR")) {
        return json(req, res, { error: "Not found" }, 404);
      }
      console.error("Request error:", error);
      json(req, res, { error: "Internal server error" }, 500);
    }
  });
  // 须高于 Nginx upstream keepalive_timeout (60s)，且 headersTimeout > keepAliveTimeout，避免半关闭 502
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 75000;
  return server;
}

function isMain() {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMain()) {
  const root = path.resolve(process.env.SITE_ROOT || fileURLToPath(new URL("../../.site-dist", import.meta.url)));
  const cache = new ReleaseCache({
    dataDir: path.resolve(process.env.SITE_DATA || "/data"),
    bootstrapPath: path.join(root, "releases.json"),
  });

  if (process.argv.includes("--sync-only")) {
    await cache.init();
    const syncAbort = new AbortController();
    const onStop = () => syncAbort.abort();
    process.on("SIGTERM", onStop);
    process.on("SIGINT", onStop);
    try {
      process.exitCode = await cache.refresh(syncAbort.signal) ? 0 : 1;
    } finally {
      process.off("SIGTERM", onStop);
      process.off("SIGINT", onStop);
    }
  } else {
    const server = createWebsiteServer({ root, cache });
    const shutdownController = new AbortController();
    const port = Number(process.env.PORT || 40500);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid PORT: ${process.env.PORT}`);
    }
    const host = process.env.HOST || "127.0.0.1";
    let initPromise = Promise.resolve();
    server.listen(port, host, () => {
      console.log(`Download site listening at http://${host}:${port}`);
      initPromise = cache
        .init()
        .catch((err) => console.error("Release cache init error:", err))
        .then(() => {
          if (!shutdownController.signal.aborted) {
            void cache.refresh(shutdownController.signal);
          }
        });
    });
    const timer = setInterval(() => {
      void initPromise.then(() => {
        if (!shutdownController.signal.aborted) {
          void cache.refresh(shutdownController.signal);
        }
      });
    }, REFRESH_MS);
    timer.unref();
    let shuttingDown = false;
    for (const signal of ["SIGTERM", "SIGINT"]) {
      process.on(signal, () => {
        if (shuttingDown) return;
        shuttingDown = true;
        clearInterval(timer);
        shutdownController.abort();
        const forceExit = setTimeout(() => process.exit(0), 8000);
        forceExit.unref();
        server.closeIdleConnections?.();
        Promise.allSettled([
          new Promise(resolve => server.close(() => resolve())),
          initPromise,
          cache.refreshing ?? Promise.resolve(),
        ]).finally(() => {
          clearTimeout(forceExit);
          process.exit(0);
        });
      });
    }
  }
}
