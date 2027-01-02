export const REPO = "https://github.com/uasier/gp-ladder";
export const PLATFORMS = [
  {
    id: "mac-arm",
    platform: "mac",
    label: "macOS · Apple Silicon",
    extension: "DMG",
    pattern: /_aarch64\.dmg$/i,
  },
  {
    id: "mac-intel",
    platform: "mac",
    label: "macOS · Intel",
    extension: "DMG",
    pattern: /_x64\.dmg$/i,
  },
  {
    id: "win",
    platform: "windows",
    label: "Windows · 64 位",
    extension: "EXE",
    pattern: /_x64-setup\.exe$/i,
  },
  {
    id: "android",
    platform: "android",
    label: "Android · ARM64",
    extension: "APK",
    pattern: /_aarch64\.apk$/i,
  },
];

export const DEFAULT_REPO_SLUG = "uasier/gp-ladder";
export const PAGES_ORIGIN = "https://uasier.github.io/gp-ladder";
export const GITHUB_RELEASES_API =
  "https://api.github.com/repos/uasier/gp-ladder/releases?per_page=30";

export function usesLocalDownloads(payload) {
  if (!payload || Array.isArray(payload)) return false;
  if (typeof payload.localDownloads === "boolean") return payload.localDownloads;
  const rows = Array.isArray(payload.releases) ? payload.releases : [];
  for (const row of rows) {
    const assets = Array.isArray(row?.assets) ? row.assets : [];
    for (const asset of assets) {
      if (String(asset?.browser_download_url || "").startsWith("/downloads/")) {
        return true;
      }
    }
  }
  return false;
}

export function isSafeTag(tag) {
  return typeof tag === "string" && /^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(tag);
}

export function isSafeAssetName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 &&
    !name.startsWith(".") && !/[\\/\x00-\x1f\x7f]/.test(name);
}

export function localDownloadUrl(tag, name) {
  return `/downloads/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
}

export function normalizeReleases(payload, options = {}) {
  const rows = Array.isArray(payload) ? payload : payload?.releases;
  if (!Array.isArray(rows)) throw new Error("Invalid release response");
  const repoSlug =
    typeof options.repo === "string" && /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(options.repo.trim())
      ? options.repo.trim()
      : DEFAULT_REPO_SLUG;
  const repoUrl = `https://github.com/${repoSlug}`;
  const seen = new Set();
  return rows
    .filter((row) => {
      if (
        !row ||
        row.draft ||
        !isSafeTag(row.tag_name) ||
        seen.has(row.tag_name)
      )
        return false;
      seen.add(row.tag_name);
      return true;
    })
    .map((row) => {
      const seenAssets = new Set();
      return {
      tag_name: row.tag_name,
      name: String(row.name || row.tag_name),
      body: String(row.body || ""),
      published_at: row.published_at || "",
      prerelease: Boolean(row.prerelease),
      html_url: `${repoUrl}/releases/tag/${encodeURIComponent(row.tag_name)}`,
      assets: (Array.isArray(row.assets) ? row.assets : [])
        .filter((asset) => {
          if (!asset || !isSafeAssetName(asset.name) || (asset.state && asset.state !== "uploaded"))
            return false;
          if (seenAssets.has(asset.name)) return false;
          const sourceUrl = String(asset.browser_download_url || "");
          const valid =
            (options.localDownloads && sourceUrl === localDownloadUrl(row.tag_name, asset.name)) ||
            (() => {
              try {
                const url = new URL(sourceUrl);
                return url.origin === "https://github.com" && !url.username && !url.password &&
                  !url.search && !url.hash && decodeURIComponent(url.pathname) ===
                    `/${repoSlug}/releases/download/${row.tag_name}/${asset.name}`;
              } catch {
                return false;
              }
            })();
          if (!valid) return false;
          seenAssets.add(asset.name);
          return true;
        })
        .map((asset) => ({
          name: asset.name,
          browser_download_url: options.localDownloads
            ? localDownloadUrl(row.tag_name, asset.name)
            : asset.browser_download_url,
          size: Number(asset.size) || 0,
          digest: /^sha256:[a-f\d]{64}$/.test(asset.digest || "") ? asset.digest : null,
        })),
      };
    })
    .sort(
      (a, b) =>
        (Date.parse(b.published_at) || 0) - (Date.parse(a.published_at) || 0),
    );
}

export function latestStable(releases, preferredTag) {
  return (
    releases.find((row) => row.tag_name === preferredTag && !row.prerelease) ||
    releases.find((row) => !row.prerelease) ||
    null
  );
}

export function assetFor(release, platformId) {
  const platform = PLATFORMS.find((item) => item.id === platformId);
  return platform
    ? release.assets.find((asset) => platform.pattern.test(asset.name)) || null
    : null;
}

export function sizeLabel(bytes) {
  return bytes > 0 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : "";
}

export function shortSha256(digest) {
  if (typeof digest !== "string" || !digest.startsWith("sha256:")) return "";
  const hex = digest.slice(7);
  return hex.length === 64 ? `${hex.slice(0, 8)}…${hex.slice(-6)}` : "";
}

const shanghaiDateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Shanghai",
});

export function formatShanghaiDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : shanghaiDateFormatter.format(date);
}

export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
}

function formatInlineNote(raw) {
  const parts = String(raw).split(/(`[^`]+`)/g);
  return parts
    .map((part) => {
      if (part.length >= 2 && part.startsWith("`") && part.endsWith("`")) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      return escapeHtml(part).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    })
    .join("");
}

// Release notes are untrusted Markdown. Render text, headings, lists and code only.
export function renderNotes(text) {
  const source = String(text ?? "").trim() || "暂无更新说明。";
  let inList = false;
  let inCode = false;
  let html = "";
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (inList) {
        html += "</ul>";
        inList = false;
      }
      html += inCode ? "</code></pre>" : "<pre><code>";
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      html += `${escapeHtml(line)}\n`;
      continue;
    }
    const bulletMatch = line.match(/^(\s*)[-*]\s+/);
    const bullet = Boolean(bulletMatch);
    if (inList && !bullet) {
      html += "</ul>";
      inList = false;
    }
    if (bullet && !inList) {
      html += "<ul>";
      inList = true;
    }
    const heading = /^\s*#{1,6}\s+/.test(line);
    const content = formatInlineNote(line.replace(/^\s*(?:#{1,6}\s+|[-*]\s+)/, ""));
    if (bullet) {
      const indent = bulletMatch[1].replace(/\t/g, "  ").length;
      html += indent >= 2 ? `<li class="sub-item">${content}</li>` : `<li>${content}</li>`;
    } else if (heading) html += `<h4>${content}</h4>`;
    else if (line.trim()) html += `<p>${content}</p>`;
  }
  return html + (inList ? "</ul>" : "") + (inCode ? "</code></pre>" : "");
}
