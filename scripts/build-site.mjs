import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { build as esbuild, transform as esbuildTransform } from "esbuild";
import { PLATFORMS, assetFor, escapeHtml, latestStable, normalizeReleases, sizeLabel } from "../site/releases.js";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, ".site-dist");
const skipPrecompress = process.argv.includes("--no-precompress");
function parseReleasesApiArg(argv) {
  const idx = argv.indexOf("--releases-api");
  if (idx >= 0) {
    const val = argv[idx + 1];
    if (!val || val.startsWith("-")) throw new Error("--releases-api 缺少 URL 参数");
    return val;
  }
  return process.env.SITE_RELEASES_API || "";
}
const customReleasesApi = parseReleasesApiArg(process.argv.slice(2));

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
  html = replacePatternExact(
    html,
    /<span id="latest-version">[^<]*<\/span\s*>/,
    () => `<span id="latest-version">${safeTag} 已发布 · 查看更新</span>`,
    "#latest-version",
  );
  for (const p of PLATFORMS) {
    const asset = assetFor(latest, p.id);
    if (!asset) continue;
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
  html = html.replace("安装包直连 GitHub Releases 提供", "安装包由镜像站本地缓存提供");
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
