import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ReleaseCache } from "../deploy/website/release-cache.mjs";
import { createWebsiteServer } from "../deploy/website/server.mjs";
import { parseRange } from "../deploy/website/ranges.mjs";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const logger = { log() {}, warn() {} };
const release = (tag: string, bodies: string[]) => ({
  tag_name: tag, published_at: "2026-10-19T00:00:00Z",
  assets: bodies.map((body, index) => ({
    name: `installer-${index}.dmg`, size: Buffer.byteLength(body),
    browser_download_url: `https://github.com/uasier/gp-ladder/releases/download/${tag}/installer-${index}.dmg`,
    digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
  })),
});
async function setup() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "gp-cache-test-"));
  temporary.push(dataDir);
  const bodies = new Map<string, string>();
  let releases = [release("v0.2.5", ["installer one", "installer two"])];
  releases[0].assets.forEach((asset, index) => bodies.set(asset.browser_download_url, ["installer one", "installer two"][index]));
  let offline = false;
  const fetchImpl = vi.fn(async (url: string) => {
    if (offline) throw new Error("GitHub unavailable");
    if (url.includes("/releases?")) return Response.json(releases);
    if (url.endsWith("/releases/latest")) return Response.json({ tag_name: releases[0].tag_name });
    return new Response(bodies.get(url) ?? "", { status: bodies.has(url) ? 200 : 404 });
  });
  const options = { dataDir, bootstrapPath: path.join(dataDir, "bootstrap.json"), fetchImpl, logger, attempts: 1 };
  const cache = new ReleaseCache(options);
  return { cache, options, fetchImpl, bodies, setReleases: (rows: typeof releases) => { releases = rows; }, goOffline: () => { offline = true; } };
}

describe("persistent website release mirror", () => {
  it("downloads verified files once, restores them offline and serves local URLs", async () => {
    const { cache, options, fetchImpl, goOffline } = await setup();
    expect(await cache.init()).toBe(false);
    const pending = cache.refresh();
    expect(cache.refresh()).toBe(pending);
    expect(await pending).toBe(true);
    const asset = await cache.getDownload("v0.2.5", "installer-0.dmg");
    expect(await readFile(asset.filename, "utf8")).toBe("installer one");
    expect(cache.publicManifest().releases[0].assets[0].browser_download_url).toBe("/downloads/v0.2.5/installer-0.dmg");
    fetchImpl.mockClear();
    expect(await cache.refresh()).toBe(true);
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes("/releases/download/"))).toHaveLength(0);
    goOffline();
    const restored = new ReleaseCache(options);
    expect(await restored.init()).toBe(true);
    expect(await restored.refresh()).toBe(false);
    expect(restored.publicManifest().stale).toBe(true);
    expect(await readFile((await restored.getDownload("v0.2.5", "installer-1.dmg")).filename, "utf8")).toBe("installer two");
  });

  it("keeps the last published manifest and file when a replacement fails verification", async () => {
    const { cache, options, bodies, setReleases } = await setup();
    await cache.init();
    await cache.refresh();
    const before = await readFile(cache.manifestPath, "utf8");
    const next = release("v0.2.5", ["replacement one", "replacement two"]);
    bodies.set(next.assets[0].browser_download_url, "replacement one");
    bodies.set(next.assets[1].browser_download_url, "BAD digest data");
    setReleases([next]);
    expect(await cache.refresh()).toBe(false);
    expect(await readFile(cache.manifestPath, "utf8")).toBe(before);
    expect(await readFile((await cache.getDownload("v0.2.5", "installer-0.dmg")).filename, "utf8")).toBe("installer one");
    expect((await readdir(options.dataDir, { recursive: true })).some(name => String(name).endsWith(".part"))).toBe(false);
  });

  it("rejects corrupt bytes and truncated downloads before publishing a new version", async () => {
    for (const corrupt of ["wrong payload", "x"]) {
      const { cache, bodies, setReleases } = await setup();
      await cache.init();
      await cache.refresh();
      const next = release("v0.2.6", ["valid payload"]);
      bodies.set(next.assets[0].browser_download_url, corrupt);
      setReleases([next]);
      expect(await cache.refresh()).toBe(false);
      expect(cache.publicManifest().latest).toBe("v0.2.5");
      expect(await cache.getDownload("v0.2.6", "installer-0.dmg")).toBeNull();
    }
  });

  it("waits for all workers to settle before allowing a second refresh", async () => {
    const { cache, fetchImpl } = await setup();
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    const original = fetchImpl.getMockImplementation()!;
    fetchImpl.mockImplementation(async url => {
      if (url.endsWith("/installer-0.dmg")) throw new Error("first download failed");
      if (url.endsWith("/installer-1.dmg")) await blocked;
      return original(url);
    });
    let finished = false;
    const pending = cache.refresh();
    pending.then(() => { finished = true; });
    await vi.waitFor(() => expect(fetchImpl.mock.calls.some(([url]) => url.endsWith("/installer-1.dmg"))).toBe(true));
    expect(finished).toBe(false);
    expect(cache.refresh()).toBe(pending);
    unblock();
    expect(await pending).toBe(false);
  });

  it("detects a corrupted cached file and repairs it on the next sync", async () => {
    const { cache } = await setup();
    await cache.refresh();
    const item = await cache.getDownload("v0.2.5", "installer-0.dmg");
    await writeFile(item.filename, "installer BAD");
    expect(await cache.getDownload("v0.2.5", "installer-0.dmg")).toBeNull();
    expect(await cache.refresh()).toBe(true);
    expect(await readFile((await cache.getDownload("v0.2.5", "installer-0.dmg")).filename, "utf8")).toBe("installer one");
  });

  it("recovers from corrupted non-object assets.json and flags invalid updatedAt as stale", async () => {
    const { cache, options } = await setup();
    await cache.refresh();
    await writeFile(cache.indexPath, "null");
    const recoveredFromNull = new ReleaseCache(options);
    expect(await recoveredFromNull.init()).toBe(true);
    await writeFile(cache.indexPath, "[]");
    const recoveredFromArray = new ReleaseCache(options);
    expect(await recoveredFromArray.init()).toBe(true);

    const manifest = JSON.parse(await readFile(cache.manifestPath, "utf8"));
    manifest.updatedAt = "not-a-date";
    await writeFile(cache.manifestPath, JSON.stringify(manifest));
    const staleCache = new ReleaseCache(options);
    expect(await staleCache.init()).toBe(true);
    expect(staleCache.publicManifest().stale).toBe(true);
  });

  it("prunes replaced asset digests from disk after publishing a new manifest", async () => {
    const { cache, bodies, setReleases } = await setup();
    await cache.refresh();
    const oldAsset = await cache.getDownload("v0.2.5", "installer-0.dmg");
    expect(existsSync(oldAsset.filename)).toBe(true);

    const next = release("v0.2.6", ["fresh installer"]);
    bodies.set(next.assets[0].browser_download_url, "fresh installer");
    setReleases([next]);
    expect(await cache.refresh()).toBe(true);
    expect(existsSync(oldAsset.filename)).toBe(false);
    const fresh = await cache.getDownload("v0.2.6", "installer-0.dmg");
    expect(await readFile(fresh.filename, "utf8")).toBe("fresh installer");
  });

  it("serves downloads with HTTP 206, clean 416, If-Range, ETag 304, and rejects bad requests", async () => {
    const { cache, options } = await setup();
    await cache.refresh();
    const siteDir = await mkdtemp(path.join(tmpdir(), "gp-site-http-"));
    temporary.push(siteDir);
    await writeFile(path.join(siteDir, "index.html"), "<!doctype html><h1>ok</h1>");
    const server = createWebsiteServer({ root: siteDir, cache });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      expect((await health.json()).assetsReady).toBe(true);

      const partial = await fetch(`${base}/downloads/v0.2.5/installer-0.dmg`, {
        headers: { Range: "BYTES=0-4" },
      });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe("bytes 0-4/13");
      expect(partial.headers.get("content-disposition")).toContain('filename="installer-0.dmg"');
      expect(partial.headers.get("content-disposition")).toContain("filename*=UTF-8''installer-0.dmg");
      expect(await partial.text()).toBe("insta");
      const etag = partial.headers.get("etag")!;

      const apiRes = await fetch(`${base}/api/releases`);
      expect(apiRes.status).toBe(200);
      const apiEtag = apiRes.headers.get("etag")!;
      expect(apiEtag).toMatch(/^W\/"[0-9a-f]{24}"$/);
      expect((await fetch(`${base}/api/releases`, { headers: { "If-None-Match": apiEtag } })).status).toBe(304);

      await writeFile(path.join(siteDir, "app.js"), "console.log('ok');");
      const immutableAsset = await fetch(`${base}/app.js?v=0123456789ab`);
      expect(immutableAsset.status).toBe(200);
      expect(immutableAsset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const plainAsset = await fetch(`${base}/app.js`);
      expect(plainAsset.headers.get("cache-control")).toBe("no-cache");

      const notModified = await fetch(`${base}/downloads/v0.2.5/installer-0.dmg`, {
        headers: { "If-None-Match": `  ${etag}  ` },
      });
      expect(notModified.status).toBe(304);

      const mismatchRange = await fetch(`${base}/downloads/v0.2.5/installer-0.dmg`, {
        headers: { Range: "bytes=0-4", "If-Range": '"sha256:other"' },
      });
      expect(mismatchRange.status).toBe(200);
      expect(await mismatchRange.text()).toBe("installer one");

      const invalidRange = await fetch(`${base}/downloads/v0.2.5/installer-0.dmg`, {
        headers: { Range: "bytes=999-" },
      });
      expect(invalidRange.status).toBe(416);
      expect(invalidRange.headers.get("cache-control")).toBe("no-store");
      expect(invalidRange.headers.get("content-disposition")).toBeNull();

      const home = await fetch(`${base}/`);
      const homeEtag = home.headers.get("etag")!;
      expect(home.status).toBe(200);
      expect((await fetch(`${base}/`, { headers: { "If-None-Match": homeEtag } })).status).toBe(304);
      expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(400);
      expect((await fetch(`${base}/.hidden`)).status).toBe(404);
      expect((await fetch(`${base}/`, { method: "POST" })).status).toBe(405);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      void options;
    }
  });

  it("negotiates br/gzip compression with Vary header and persists warm-start asset fingerprints", async () => {
    const { cache, options } = await setup();
    await cache.refresh();
    const indexJson = JSON.parse(await readFile(cache.indexPath, "utf8"));
    const entries = Object.values(indexJson) as Array<{ fingerprint?: string }>;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => typeof e.fingerprint === "string" && e.fingerprint.includes(":"))).toBe(true);

    // Cold-start instance trusts matching inode/mtime fingerprint, yet detects content tamper
    const warm = new ReleaseCache(options);
    expect(await warm.init()).toBe(true);
    const dl = await warm.getDownload("v0.2.5", "installer-0.dmg");
    expect(dl).not.toBeNull();
    await writeFile(dl!.filename, "tampered data");
    expect(await warm.getDownload("v0.2.5", "installer-0.dmg")).toBeNull();

    // Restore valid file and verify br/gzip response negotiation on API & static files
    await cache.refresh();
    const siteDir = await mkdtemp(path.join(tmpdir(), "gp-site-comp-"));
    temporary.push(siteDir);
    const bigHtml = `<!doctype html><main>${"连涨天梯".repeat(200)}</main>`;
    await writeFile(path.join(siteDir, "index.html"), bigHtml);
    await writeFile(path.join(siteDir, "shot.webp"), Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 "));
    const server = createWebsiteServer({ root: siteDir, cache });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const webpRes = await fetch(`${base}/shot.webp`);
      expect(webpRes.status).toBe(200);
      expect(webpRes.headers.get("content-type")).toBe("image/webp");
      expect(webpRes.headers.get("cache-control")).toBe("public, max-age=86400");

      const apiBr = await fetch(`${base}/api/releases`, { headers: { "Accept-Encoding": "br, gzip" } });
      expect(apiBr.status).toBe(200);
      expect(apiBr.headers.get("vary")).toBe("Accept-Encoding");
      expect(apiBr.headers.get("content-encoding")).toBe("br");
      expect((await apiBr.json()).latest).toBe("v0.2.5");

      const pageGz = await fetch(`${base}/`, { headers: { "Accept-Encoding": "gzip" } });
      expect(pageGz.status).toBe(200);
      expect(pageGz.headers.get("vary")).toBe("Accept-Encoding");
      expect(pageGz.headers.get("content-encoding")).toBe("gzip");
      expect(await pageGz.text()).toBe(bigHtml);

      // Second request served from warm static memory cache with br encoding
      const pageBr = await fetch(`${base}/`, { headers: { "Accept-Encoding": "br" } });
      expect(pageBr.status).toBe(200);
      expect(pageBr.headers.get("content-encoding")).toBe("br");
      expect(await pageBr.text()).toBe(bigHtml);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("excludes unused .app.tar.gz updater archives and configures Node keepAliveTimeout > 60s", async () => {
    const { cache, bodies, setReleases } = await setup();
    const mixed = {
      tag_name: "v1.2.0",
      published_at: "2026-10-19T00:00:00Z",
      assets: [
        {
          name: "gp-ladder_1.2.0_aarch64.dmg",
          size: Buffer.byteLength("dmg-payload"),
          browser_download_url: "https://github.com/uasier/gp-ladder/releases/download/v1.2.0/gp-ladder_1.2.0_aarch64.dmg",
          digest: `sha256:${createHash("sha256").update("dmg-payload").digest("hex")}`,
        },
        {
          name: "gp-ladder_1.2.0_aarch64.app.tar.gz",
          size: Buffer.byteLength("unused-updater-tar"),
          browser_download_url: "https://github.com/uasier/gp-ladder/releases/download/v1.2.0/gp-ladder_1.2.0_aarch64.app.tar.gz",
          digest: `sha256:${createHash("sha256").update("unused-updater-tar").digest("hex")}`,
        },
      ],
    };
    bodies.set(mixed.assets[0].browser_download_url, "dmg-payload");
    bodies.set(mixed.assets[1].browser_download_url, "unused-updater-tar");
    setReleases([mixed]);

    expect(await cache.refresh()).toBe(true);
    expect(cache.publicManifest().releases[0].assets.map((a: { name: string }) => a.name)).toEqual([
      "gp-ladder_1.2.0_aarch64.dmg",
    ]);
    expect(await cache.getDownload("v1.2.0", "gp-ladder_1.2.0_aarch64.app.tar.gz")).toBeNull();

    const siteDir = await mkdtemp(path.join(tmpdir(), "gp-site-ka-"));
    temporary.push(siteDir);
    const srv = createWebsiteServer({ root: siteDir, cache });
    expect(srv.keepAliveTimeout).toBeGreaterThan(60_000);
    expect(srv.headersTimeout).toBeGreaterThan(srv.keepAliveTimeout);
  });
});

describe("download byte ranges", () => {
  it.each([
    ["bytes=0-4", { start: 0, end: 4 }], ["BYTES=0-4", { start: 0, end: 4 }], ["  bytes=0-4  ", { start: 0, end: 4 }], ["bytes=8-", { start: 8, end: 9 }],
    ["bytes=-3", { start: 7, end: 9 }], ["bytes=-30", { start: 0, end: 9 }],
    ["bytes=7-99", { start: 7, end: 9 }],
    ["bytes=0-18446744073709551615", { start: 0, end: 9 }],
    ["bytes=-18446744073709551615", { start: 0, end: 9 }],
    ["bytes=18446744073709551615-", "invalid"],
    ["bytes=10-", "invalid"],
    ["bytes=5-4", "invalid"], ["bytes=-0", "invalid"],
    ["bytes=-", null], ["bytes=0-1,4-5", null], [undefined, null],
  ])("handles %s", (range, expected) => { expect(parseRange(range, 10)).toEqual(expected); });
});
