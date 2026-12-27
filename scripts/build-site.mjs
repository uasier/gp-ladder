import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { build as esbuild, transform as esbuildTransform } from "esbuild";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, ".site-dist");
await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, "screenshots"), { recursive: true });
await cp(path.join(root, "site"), output, { recursive: true });

await Promise.all([
  ...[
    "og.png",
    "app-icon.png",
    "favicon.png",
    "apple-touch-icon.png",
    "robots.txt",
    "sitemap.xml",
    "manifest.webmanifest",
  ].map((name) => cp(path.join(root, "public", name), path.join(output, name))),
  ...["lxsz.jpg", "zt.jpg", "jjzt.jpg", "analysis.jpg"].map((name) =>
    cp(path.join(root, "docs/screenshots", name), path.join(output, "screenshots", name)),
  ),
]);

function replaceExact(source, search, replacement, label) {
  if (!source.includes(search)) {
    throw new Error(`Expected reference ${search} not found in ${label}`);
  }
  return source.replace(search, replacement);
}

// 打包并压缩 app.js（内联 releases.js 消除串联 RTT），压缩 styles.css，压缩 releases.json 与 JSON-LD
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

const minCss = minCssResult.code;
const minAppJs = bundledJsResult.outputFiles[0].text;
const minReleasesJson = JSON.stringify(JSON.parse(rawReleasesJson));

const cssDigest = createHash("sha256").update(minCss).digest("hex").slice(0, 12);
const jsDigest = createHash("sha256").update(minAppJs).digest("hex").slice(0, 12);

let html = rawHtml.replace(
  /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
  (_, jsonBlock) => `<script type="application/ld+json">${JSON.stringify(JSON.parse(jsonBlock))}</script>`,
);
html = replaceExact(html, "./styles.css\"", `./styles.css?v=${cssDigest}"`, "index.html");
html = replaceExact(html, "./app.js\"", `./app.js?v=${jsDigest}"`, "index.html");

await Promise.all([
  writeFile(path.join(output, "styles.css"), minCss),
  writeFile(path.join(output, "app.js"), minAppJs),
  writeFile(path.join(output, "releases.json"), minReleasesJson),
  writeFile(path.join(output, "index.html"), html),
]);

// 预压缩文本资源为 .br / .gz sidecar，供 Node 镜像服务与 Nginx gzip_static 零 CPU 直出
const precompressTargets = [
  "index.html",
  "styles.css",
  "app.js",
  "releases.js",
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

console.log(`Website assembled: ${output}`);
