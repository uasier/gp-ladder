import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assetFor,
  latestStable,
  normalizeReleases,
  renderNotes,
  shortSha256,
  sizeLabel,
  usesLocalDownloads,
} from "../site/releases.js";

const asset = (tag: string, name: string) => ({
  name,
  size: 1048576,
  state: "uploaded",
  browser_download_url: `https://github.com/uasier/gp-ladder/releases/download/${tag}/${name}`,
});
const release = (tag: string, options = {}) => ({
  tag_name: tag,
  published_at: "2026-10-19T10:00:00Z",
  assets: [],
  ...options,
});

describe("download version catalog", () => {
  it("excludes drafts, duplicate tags and malformed versions", () => {
    const rows = normalizeReleases([
      release("v0.2.3", { draft: true }),
      release("v0.2.3"),
      release("v0.2.3"),
      release("<script>"),
      null,
    ]);
    expect(rows.map((row) => row.tag_name)).toEqual(["v0.2.3"]);
  });
  it("uses the declared latest stable release even when a maintenance release is newer", () => {
    const rows = normalizeReleases([
      release("v1.0.0"),
      release("v1.1.0-beta.1", {
        prerelease: true,
        published_at: "2026-10-20T10:00:00Z",
      }),
      release("v0.9.9", { published_at: "2026-10-21T10:00:00Z" }),
    ]);
    expect(latestStable(rows, "v1.0.0")?.tag_name).toBe("v1.0.0");
    expect(latestStable(rows, "v1.1.0-beta.1")?.prerelease).toBe(false);
  });
  it("does not label a preview-only catalog as stable", () => {
    expect(latestStable(normalizeReleases([release("v1.0.0-beta.1", { prerelease: true })]))).toBeNull();
  });
  it("rejects local paths with mismatched versions, filenames or traversal", () => {
    const good = asset("v0.2.5", "gp-ladder_0.2.5_aarch64.dmg");
    const [row] = normalizeReleases([release("v0.2.5", { assets: [
      { ...good, browser_download_url: "/downloads/v0.2.4/" + good.name },
      { ...good, browser_download_url: "/downloads/v0.2.5/other.dmg" },
      { ...good, name: "../private.key", browser_download_url: "/downloads/v0.2.5/..%2Fprivate.key" },
      { ...good, browser_download_url: "//evil.test/downloads/v0.2.5/" + good.name },
      { ...good, browser_download_url: "/downloads/v0.2.5/" + good.name },
    ] })], { localDownloads: true });
    expect(row.assets).toHaveLength(1);
    expect(row.assets[0].browser_download_url).toBe("/downloads/v0.2.5/" + good.name);
  });
  it("rewrites downloads to the website cache when requested", () => {
    const [row] = normalizeReleases(
      [release("v0.2.5", { assets: [asset("v0.2.5", "gp-ladder_0.2.5_aarch64.dmg")] })],
      { localDownloads: true },
    );
    expect(row.assets[0].browser_download_url).toBe(
      "/downloads/v0.2.5/gp-ladder_0.2.5_aarch64.dmg",
    );
    expect(
      normalizeReleases({
        releases: [{ ...row, assets: [{ ...row.assets[0], browser_download_url: "/downloads/v0.2.5/gp-ladder_0.2.5_aarch64.dmg" }] }],
      }, { localDownloads: true })[0].assets,
    ).toHaveLength(1);
  });
  it("never substitutes a newer installer for a missing platform in an older release", () => {
    const [row] = normalizeReleases([
      release("v0.2.2", {
        assets: [
          asset("v0.2.2", "gp-ladder_0.2.2_aarch64.dmg"),
          asset("v0.2.3", "gp-ladder_0.2.3_x64-setup.exe"),
        ],
      }),
    ]);
    expect(assetFor(row, "mac-arm")?.name).toBe("gp-ladder_0.2.2_aarch64.dmg");
    expect(assetFor(row, "win")).toBeNull();
    expect(assetFor(row, "android")).toBeNull();
  });
  it("matches Intel and Apple Silicon separately, excluding updater archives", () => {
    const [row] = normalizeReleases([
      release("v0.2.3", {
        assets: [
          asset("v0.2.3", "gp-ladder_0.2.3_aarch64.app.tar.gz"),
          asset("v0.2.3", "gp-ladder_0.2.3_x64.dmg"),
          asset("v0.2.3", "gp-ladder_0.2.3_aarch64.dmg"),
        ],
      }),
    ]);
    expect(assetFor(row, "mac-intel")?.name).toMatch(/_x64\.dmg$/);
    expect(assetFor(row, "mac-arm")?.name).toMatch(/_aarch64\.dmg$/);
  });
  it("rejects off-repository URLs and unfinished uploads", () => {
    const good = asset("v0.2.3", "gp-ladder_0.2.3_aarch64.dmg");
    const [row] = normalizeReleases([
      release("v0.2.3", {
        assets: [
          good,
          { ...good, state: "starter" },
          { ...good, browser_download_url: "javascript:alert(1)" },
          {
            ...good,
            browser_download_url:
              "https://github.com.evil.test/uasier/gp-ladder/releases/download/v0.2.3/a.dmg",
          },
          {
            ...good,
            browser_download_url:
              "https://github.com/other/repo/releases/download/v0.2.3/a.dmg",
          },
        ],
      }),
    ]);
    expect(row.assets).toHaveLength(1);
  });
  it("deduplicates duplicate assets by name", () => {
    const good = asset("v0.2.5", "gp-ladder_0.2.5_aarch64.dmg");
    const [row] = normalizeReleases([
      release("v0.2.5", { assets: [good, { ...good }] }),
    ]);
    expect(row.assets).toHaveLength(1);
  });
  it("requires a real catalog rather than treating API error objects as success", () => {
    expect(() =>
      normalizeReleases({ message: "API rate limit exceeded" }),
    ).toThrow();
  });
  it("detects whether a release manifest uses local mirror paths or direct GitHub URLs", () => {
    const githubPayload = {
      latest: "v0.3.1",
      releases: [
        release("v0.3.1", {
          assets: [asset("v0.3.1", "gp-ladder_0.3.1_aarch64.dmg")],
        }),
      ],
    };
    const localPayload = {
      latest: "v0.3.1",
      releases: [
        release("v0.3.1", {
          assets: [
            {
              ...asset("v0.3.1", "gp-ladder_0.3.1_aarch64.dmg"),
              browser_download_url: "/downloads/v0.3.1/gp-ladder_0.3.1_aarch64.dmg",
            },
          ],
        }),
      ],
    };
    expect(usesLocalDownloads(githubPayload)).toBe(false);
    expect(usesLocalDownloads([release("v0.3.1")])).toBe(false);
    expect(usesLocalDownloads(localPayload)).toBe(true);
    expect(usesLocalDownloads({ localDownloads: true, releases: [] })).toBe(true);
  });
});

describe("release notes and sizes", () => {
  it("escapes HTML from GitHub while rendering a readable heading and bullet list", () => {
    const html = renderNotes(
      "## 更新\n- **修复** `<img src=x onerror=alert(1)>`\n<script>alert(1)</script>",
    );
    expect(html).toContain("<h4>更新</h4>");
    expect(html).toContain("<strong>修复</strong>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("</ul>");
  });
  it("does not turn untrusted Markdown links into executable URLs", () => {
    expect(renderNotes("[download](javascript:alert(1))")).not.toContain("<a");
  });
  it("keeps fenced commands literal and closes unfinished fences", () => {
    const html = renderNotes("```sh\n<img src=x>\n- not a list");
    expect(html).toBe(
      "<pre><code>&lt;img src=x&gt;\n- not a list\n</code></pre>",
    );
  });
  it("formats actual asset sizes", () => {
    expect(sizeLabel(6484674)).toBe("6.2 MB");
    expect(sizeLabel(0)).toBe("");
  });
  it("keeps code spans literal without nesting bold tags across backticks", () => {
    const html = renderNotes("  ## 标题\n- `**literal**` 与 `a **b` c **bold**");
    expect(html).toContain("<h4>标题</h4>");
    expect(html).toContain("<code>**literal**</code>");
    expect(html).toContain("<code>a **b</code> c <strong>bold</strong>");
    expect(renderNotes("   \n\t  ")).toBe("<p>暂无更新说明。</p>");
  });
  it("renders nested bullets with sub-item class and formats valid sha256 digests", () => {
    const html = renderNotes("- 顶层要点\n  - 二级说明\n\t- 制表符缩进");
    expect(html).toContain("<li>顶层要点</li>");
    expect(html).toContain('<li class="sub-item">二级说明</li>');
    expect(html).toContain('<li class="sub-item">制表符缩进</li>');

    const hex = "0123456789abcdef".repeat(4);
    expect(shortSha256(`sha256:${hex}`)).toBe("01234567…abcdef");
    expect(shortSha256("sha256:short")).toBe("");
    expect(shortSha256(null)).toBe("");
  });
  it("pre-renders download selectors, digests, sitemap lastmod, and mirror copy cleanly", () => {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const ghOutDir = mkdtempSync(path.join(tmpdir(), "gp-site-gh-test-"));
    const mirrorOutDir = mkdtempSync(path.join(tmpdir(), "gp-site-mirror-test-"));
    try {
      execFileSync(
        process.execPath,
        [path.join(root, "scripts/build-site.mjs"), "--out", ghOutDir, "--no-precompress"],
        { cwd: root, stdio: "pipe" },
      );
      const ghHtml = readFileSync(path.join(ghOutDir, "index.html"), "utf8");
      const ghSitemap = readFileSync(path.join(ghOutDir, "sitemap.xml"), "utf8");
      expect(ghHtml).toContain('<select id="version-select">');
      expect(ghHtml).not.toContain("正在加载版本…");
      expect(ghHtml).toContain("SHA-256");
      expect(ghHtml).toContain("安装包直连 GitHub Releases 提供");
      expect(ghSitemap).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);

      execFileSync(
        process.execPath,
        [
          path.join(root, "scripts/build-site.mjs"),
          "--out",
          mirrorOutDir,
          "--no-precompress",
          "--releases-api",
          "./api/releases",
        ],
        { cwd: root, stdio: "pipe" },
      );
      const mirrorHtml = readFileSync(path.join(mirrorOutDir, "index.html"), "utf8");
      expect(mirrorHtml).toContain('data-releases-api="./api/releases"');
      expect(mirrorHtml).not.toContain("安装包直连 GitHub Releases 提供");
      expect(mirrorHtml).toContain("安装包由镜像站本地缓存提供");
      expect(mirrorHtml).toContain('<select id="version-select" disabled>');
    } finally {
      rmSync(ghOutDir, { recursive: true, force: true });
      rmSync(mirrorOutDir, { recursive: true, force: true });
    }
  });
});
