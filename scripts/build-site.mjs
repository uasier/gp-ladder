import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { build as esbuild, transform as esbuildTransform } from "esbuild";
import {
  PLATFORMS,
  assetFor,
  escapeHtml,
  formatShanghaiDate,
  latestStable,
  normalizeReleases,
  shortSha256,
  sizeLabel,
} from "../site/releases.js";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

const root = fileURLToPath(new URL("../", import.meta.url));
function parseFlagArg(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0) {
    const val = argv[idx + 1];
    if (!val || val.startsWith("-")) throw new Error(`${flag} 缺少参数`);
    return val;
  }
  return "";
}
const argv = process.argv.slice(2);
const customOut = parseFlagArg(argv, "--out");
const output = customOut ? path.resolve(customOut) : path.join(root, ".site-dist");
const skipPrecompress = argv.includes("--no-precompress");
const customReleasesApi = parseFlagArg(argv, "--releases-api") || process.env.SITE_RELEASES_API || "";

await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, "screenshots"), { recursive: true });
await cp(path.join(root, "site"), output, { recursive: true });

const screenshotCopies = [];
for (const base of ["lxsz", "zt", "jjzt", "analysis"]) {
  for (const ext of ["jpg", "webp"]) {
    const src = path.join(root, "docs/screenshots", `${base}.${ext}`);
    if (existsSync(src)) {
      screenshotCopies.push(cp(src, path.join(output, "screenshots", `${base}.${ext}`)));
    }
  }
}

await Promise.all([
  ...[
    "og.png",
    "app-icon.png",
    "favicon.png",
    "apple-touch-icon.png",
    "icon-192.png",
    "icon-512.png",
    "robots.txt",
    "sitemap.xml",
    "manifest.webmanifest",
  ]
    .filter((name) => existsSync(path.join(root, "public", name)))
    .map((name) => cp(path.join(root, "public", name), path.join(output, name))),
  ...screenshotCopies,
]);

function replaceExact(source, search, replacement, label) {
  if (!source.includes(search)) {
    throw new Error(`Expected reference ${search} not found in ${label}`);
  }
  return source.replace(search, () => replacement);
}

function replacePatternExact(source, pattern, replacer, label) {
  let matched = false;
  const out = source.replace(pattern, (...args) => {
    matched = true;
    return replacer(...args);
  });
  if (!matched) {
    throw new Error(`Expected pattern ${label} not found in index.html`);
  }
  return out;
}

// 打包并压缩 app.js（内联 releases.js 消除串联 RTT），压缩 styles.css，精简 releases.json 与 JSON-LD
const [rawCss, rawReleasesJson, rawHtml] = await Promise.all([
  readFile(path.join(output, "styles.css"), "utf8"),
  readFile(path.join(output, "releases.json"), "utf8"),
  readFile(path.join(output, "index.html"), "utf8"),
]);

const [minCssResult, bundledJsResult] = await Promise.all([
  esbuildTransform(rawCss, { loader: "css", minify: true }),
  esbuild({
    entryPoints: [path.join(root, "site", "app.js")],
    bundle: true,
    format: "esm",
    target: ["es2022"],
    minify: true,
    write: false,
  }),
]);

// 剔除主页不展示的 .app.tar.gz 更新归档，缩减 releases.json 约 15% 体积
const parsedManifest = JSON.parse(rawReleasesJson);
if (Array.isArray(parsedManifest.releases)) {
  for (const rel of parsedManifest.releases) {
    if (Array.isArray(rel.assets)) {
      rel.assets = rel.assets.filter((a) => !/\.app\.tar\.gz$/i.test(String(a?.name || "")));
    }
  }
}

const minCss = minCssResult.code;
const minAppJs = bundledJsResult.outputFiles[0].text;
const minReleasesJson = JSON.stringify(parsedManifest);

const cssDigest = createHash("sha256").update(minCss).digest("hex").slice(0, 12);
const jsDigest = createHash("sha256").update(minAppJs).digest("hex").slice(0, 12);
const relDigest = createHash("sha256").update(minReleasesJson).digest("hex").slice(0, 12);

// 将最新稳定版版本徽章与下载链接预渲染进 HTML，消除首屏下载瀑布并改善无 JS 体验；
// 自托管镜像模式（--releases-api ./api/releases）不把直连 GitHub 的下载 href 写死到按钮，等待镜像目录确认缓存就绪。
const isMirrorApi = Boolean(customReleasesApi) && !/\.json(?:\?|$)/i.test(customReleasesApi);
const normalized = normalizeReleases(parsedManifest, { localDownloads: isMirrorApi });
const latest = latestStable(normalized, parsedManifest.latest) || normalized[0] || null;

let html = rawHtml.replace(
  /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
  (_, jsonBlock) => {
    const ld = JSON.parse(jsonBlock);
    if (latest && Array.isArray(ld["@graph"]) && ld["@graph"][0]?.["@type"] === "SoftwareApplication") {
      ld["@graph"][0].softwareVersion = latest.tag_name.replace(/^v/i, "");
      if (latest.published_at) ld["@graph"][0].datePublished = latest.published_at.slice(0, 10);
    }
    return `<script type="application/ld+json">${JSON.stringify(ld)}</script>`;
  },
);

if (latest) {
  const safeTag = escapeHtml(latest.tag_name);
  const pillText = latest.prerelease ? `${safeTag} · 预览版` : `${safeTag} 已发布 · 查看更新`;
  html = replacePatternExact(
    html,
    /<span id="latest-version">[^<]*<\/span\s*>/,
    () => `<span id="latest-version">${pillText}</span>`,
    "#latest-version",
  );
  const optionsHtml = normalized
    .map(
      (rel) =>
        `<option value="${escapeHtml(rel.tag_name)}"${rel.tag_name === latest.tag_name ? " selected" : ""}>${escapeHtml(rel.tag_name)}${rel.prerelease ? " · 预览版" : rel.tag_name === latest.tag_name ? " · 最新稳定版" : ""}</option>`,
    )
    .join("");
  html = replacePatternExact(
    html,
    /<select id="version-select"[^>]*>[\s\S]*?<\/select\s*>/,
    () => `<select id="version-select"${isMirrorApi ? " disabled" : ""}>${optionsHtml}</select>`,
    "#version-select",
  );
  const publishedText = formatShanghaiDate(latest.published_at);
  const releaseDateText = [
    publishedText ? `${publishedText} 发布` : "",
    latest.prerelease ? "预览版" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  html = replacePatternExact(
    html,
    /<span id="release-date">[^<]*<\/span\s*>/,
    () => `<span id="release-date">${escapeHtml(releaseDateText)}</span>`,
    "#release-date",
  );
  if (!isMirrorApi) {
    html = replacePatternExact(
      html,
      /(<p\s+class="release-status"\s+id="release-status"[^>]*>)[\s\S]*?(<\/p>)/,
      (_, open, close) => `${open}${close}`,
      "#release-status",
    );
  }
  for (const p of PLATFORMS) {
    const asset = assetFor(latest, p.id);
    if (!asset) {
      if (!isMirrorApi) {
        html = replacePatternExact(
          html,
          new RegExp(
            `(<a[^>]*id="dl-${p.id}"[^>]*aria-disabled="true"\\s+tabindex="-1"[^>]*>)\\s*正在加载`,
          ),
          (_, open) => `${open}此版本未提供`,
          `#dl-${p.id}`,
        );
        html = replacePatternExact(
          html,
          new RegExp(`(<span class="filename" data-file="${p.id}"[^>]*>)[^<]*(</span\\s*>)`),
          (_, open, close) => `${open}可选择其他版本${close}`,
          `[data-file="${p.id}"]`,
        );
        html = replacePatternExact(
          html,
          new RegExp(`(<span class="package-meta" data-meta="${p.id}"[^>]*>)[^<]*(</span\\s*>)`),
          (_, open, close) => `${open}暂无安装包${close}`,
          `[data-meta="${p.id}"]`,
        );
      }
      continue;
    }
    const safeUrl = escapeHtml(asset.browser_download_url);
    const safeName = escapeHtml(asset.name);
    const safeMeta = escapeHtml([sizeLabel(asset.size), p.extension].filter(Boolean).join(" · "));
    if (!isMirrorApi) {
      html = replacePatternExact(
        html,
        new RegExp(
          `(<a[^>]*id="dl-${p.id}"[^>]*)aria-disabled="true"\\s+tabindex="-1"([^>]*>)\\s*正在加载`,
        ),
        (_, open, tail) => `${open}href="${safeUrl}"${tail}下载 ${escapeHtml(p.extension)}`,
        `#dl-${p.id}`,
      );
      const shortHash = shortSha256(asset.digest);
      if (shortHash) {
        const hex = asset.digest.slice(7);
        const label = `SHA-256 ${shortHash} · 复制`;
        html = replacePatternExact(
          html,
          new RegExp(`<button type="button" class="digest-btn" data-digest="${p.id}" hidden><\\/button>`),
          () =>
            `<button type="button" class="digest-btn" data-digest="${p.id}" data-sha256="${escapeHtml(hex)}" data-label="${escapeHtml(label)}" title="${escapeHtml(`点击复制完整 SHA-256：${hex}`)}">${escapeHtml(label)}</button>`,
          `[data-digest="${p.id}"]`,
        );
      }
    }
    html = replacePatternExact(
      html,
      new RegExp(`(<span class="filename" data-file="${p.id}"[^>]*>)[^<]*(</span\\s*>)`),
      (_, open, close) => `${open}${safeName}${close}`,
      `[data-file="${p.id}"]`,
    );
    html = replacePatternExact(
      html,
      new RegExp(`(<span class="package-meta" data-meta="${p.id}"[^>]*>)[^<]*(</span\\s*>)`),
      (_, open, close) => `${open}${safeMeta}${close}`,
      `[data-meta="${p.id}"]`,
    );
  }
}

if (isMirrorApi && html.includes("安装包直连 GitHub Releases 提供")) {
  html = html.replaceAll("安装包直连 GitHub Releases 提供", "安装包由镜像站本地缓存提供");
}

// 同步更新 sitemap.xml 的 <lastmod> 为最新发布日期
const sitemapPath = path.join(output, "sitemap.xml");
if (latest?.published_at && existsSync(sitemapPath)) {
  const lastmod = latest.published_at.slice(0, 10);
  const rawSitemap = await readFile(sitemapPath, "utf8");
  const updatedSitemap = rawSitemap.includes("<lastmod>")
    ? rawSitemap.replace(/<lastmod>[^<]*<\/lastmod>/, `<lastmod>${escapeHtml(lastmod)}</lastmod>`)
    : rawSitemap.replace(/<\/loc>/, `</loc>\n    <lastmod>${escapeHtml(lastmod)}</lastmod>`);
  await writeFile(sitemapPath, updatedSitemap);
}

html = replaceExact(html, "./styles.css\"", `./styles.css?v=${cssDigest}"`, "index.html");
html = replaceExact(html, "./app.js\"", `./app.js?v=${jsDigest}"`, "index.html");
const targetReleasesApi = customReleasesApi || `./releases.json?v=${relDigest}`;
html = replaceExact(
  html,
  'data-releases-api="./releases.json"',
  `data-releases-api="${escapeHtml(targetReleasesApi)}"`,
  "index.html",
);

await Promise.all([
  writeFile(path.join(output, "styles.css"), minCss),
  writeFile(path.join(output, "app.js"), minAppJs),
  writeFile(path.join(output, "releases.json"), minReleasesJson),
  writeFile(path.join(output, "index.html"), html),
  // app.js 已通过 esbuild 内联 releases.js，删除未被引用的孤立模块文件
  rm(path.join(output, "releases.js"), { force: true }),
]);

// 预压缩文本资源为 .br / .gz sidecar（自托管镜像用；GitHub Pages 传 --no-precompress 跳过）
if (!skipPrecompress) {
  const precompressTargets = [
    "index.html",
    "styles.css",
    "app.js",
    "releases.json",
    "manifest.webmanifest",
    "robots.txt",
    "sitemap.xml",
  ];
  await Promise.all(
    precompressTargets.map(async (rel) => {
      const filePath = path.join(output, rel);
      const buf = await readFile(filePath);
      if (buf.byteLength < 256) return;
      const [gzBuf, brBuf] = await Promise.all([
        gzipAsync(buf, { level: 9 }),
        brotliAsync(buf, {
          params: {
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
          },
        }),
      ]);
      await Promise.all([
        writeFile(`${filePath}.gz`, gzBuf),
        writeFile(`${filePath}.br`, brBuf),
      ]);
    }),
  );
}

console.log(`Website assembled: ${output}${skipPrecompress ? " (no precompress)" : ""}`);
