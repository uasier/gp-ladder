import {
  PLATFORMS,
  GITHUB_RELEASES_API,
  usesLocalDownloads,
  normalizeReleases,
  latestStable,
  assetFor,
  sizeLabel,
  shortSha256,
  formatShanghaiDate as dateLabel,
  escapeHtml as esc,
  renderNotes,
} from "./releases.js";

const $ = (selector) => document.querySelector(selector);
const shots = [
  {
    title: "连涨天梯",
    cap: "三栏沉浸式工作台，覆盖全市场连涨与 7 大策略，右侧直看 20 / 45 / 90 / 260 日前复权 K 线与 CYQ 筹码分布峰。",
  },
  {
    title: "涨停天梯",
    cap: "按连板高度排列，清晰标注首封时间、炸板次数、板块热度与早盘干净首板策略。",
  },
  {
    title: "昨日涨停",
    cap: "融入策略页「昨涨今红」，跟踪昨日涨停且今日竞价红盘 2%–8% 标的并支持多维组合筛选。",
  },
  {
    title: "短线分析",
    cap: "DeepSeek 真 SSE 流式复盘结合量价与 CYQ 筹码给出 0–100 短线评分，支持多股档案对比。",
  },
];

async function copyTextWithFallback(text) {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退至 execCommand 适配非 HTTPS 局域网镜像站
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const tablist = $("#showcase-tabs");
const shotTabs = [...tablist.querySelectorAll("[data-shot]")];
const shotFrames = [...document.querySelectorAll(".showcase-stage [data-frame]")];
const showcaseTitle = $("#showcase-title");
const showcaseCap = $("#showcase-cap");

function showShot(index, focus = false) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= shots.length) return;
  for (let position = 0; position < shotTabs.length; position += 1) {
    const tab = shotTabs[position];
    const active = position === i;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active && focus) tab.focus();
  }
  for (let position = 0; position < shotFrames.length; position += 1) {
    const frame = shotFrames[position];
    frame.classList.toggle("is-on", position === i);
    frame.hidden = position !== i;
  }
  showcaseTitle.textContent = shots[i].title;
  showcaseCap.textContent = shots[i].cap;
}

tablist.addEventListener("click", (event) => {
  const tab = event.target.closest("[data-shot]");
  if (tab) showShot(tab.dataset.shot);
});
tablist.addEventListener("keydown", (event) => {
  const active = Number(
    tablist.querySelector('[aria-selected="true"]')?.dataset.shot ?? 0,
  );
  const positions = {
    ArrowRight: (active + 1) % shots.length,
    ArrowLeft: (active + shots.length - 1) % shots.length,
    Home: 0,
    End: shots.length - 1,
  };
  if (!(event.key in positions)) return;
  event.preventDefault();
  showShot(positions[event.key], true);
});

// 移动端预览区支持左右轻扫切换截图，桌面/移动点击支持灯箱放大查看细节
const stageEl = $(".showcase-stage");
const lightbox = $("#shot-lightbox");
const lightboxImg = $("#lightbox-img");
const lightboxCap = $("#lightbox-caption");
const lightboxClose = $("#lightbox-close");
let stageTouch = null;
let lastSwipedAt = 0;
let lightboxOpener = null;

function openLightboxForPanel(panel, opener) {
  const img = panel?.querySelector("img");
  if (!img || !lightbox || typeof lightbox.showModal !== "function") return;
  const active = Number(tablist.querySelector('[aria-selected="true"]')?.dataset.shot ?? 0);
  lightboxOpener = opener instanceof HTMLElement ? opener : null;
  lightboxImg.src = img.currentSrc || img.src;
  lightboxImg.alt = img.alt;
  lightboxCap.textContent = `${shots[active]?.title ?? ""} — ${shots[active]?.cap ?? ""}`;
  lightbox.showModal();
}

stageEl?.addEventListener(
  "touchstart",
  (event) => {
    if (event.touches.length !== 1) {
      stageTouch = null;
      return;
    }
    const t = event.touches[0];
    stageTouch = { x: t.clientX, y: t.clientY };
  },
  { passive: true },
);
stageEl?.addEventListener(
  "touchcancel",
  () => {
    stageTouch = null;
  },
  { passive: true },
);
stageEl?.addEventListener(
  "touchend",
  (event) => {
    if (!stageTouch) return;
    const t = event.changedTouches[0];
    const dx = t ? t.clientX - stageTouch.x : 0;
    const dy = t ? t.clientY - stageTouch.y : 0;
    stageTouch = null;
    const active = Number(tablist.querySelector('[aria-selected="true"]')?.dataset.shot ?? 0);
    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      lastSwipedAt = Date.now();
      showShot((active + (dx < 0 ? 1 : -1) + shots.length) % shots.length);
    }
  },
  { passive: true },
);
stageEl?.addEventListener("click", (event) => {
  if (Date.now() - lastSwipedAt < 400) {
    lastSwipedAt = 0;
    return;
  }
  const panel = event.target.closest(".showcase-panel");
  if (!panel || !event.target.closest("img")) return;
  openLightboxForPanel(panel, panel);
});
stageEl?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const panel = event.target.closest(".showcase-panel");
  if (!panel) return;
  event.preventDefault();
  openLightboxForPanel(panel, panel);
});
lightboxClose?.addEventListener("click", () => lightbox?.close());
lightbox?.addEventListener("click", (event) => {
  if (event.target === lightbox) lightbox.close();
});
lightbox?.addEventListener("close", () => {
  if (lightboxOpener?.isConnected) {
    lightboxOpener.focus();
  }
  lightboxOpener = null;
});

const copyMacBtn = $("#copy-macos-cmd");
const macCmdEl = $("#macos-gatekeeper-cmd");
let macCopyTimer = null;
copyMacBtn?.addEventListener("click", async () => {
  const cmd = macCmdEl?.textContent?.trim() || "";
  const ok = await copyTextWithFallback(cmd);
  if (!ok) return;
  if (macCopyTimer != null) window.clearTimeout(macCopyTimer);
  copyMacBtn.textContent = "✓ 已复制命令";
  copyMacBtn.classList.add("is-copied");
  macCopyTimer = window.setTimeout(() => {
    macCopyTimer = null;
    copyMacBtn.textContent = "复制终端命令";
    copyMacBtn.classList.remove("is-copied");
  }, 1800);
});

const menu = $("#site-menu");
const menuToggle = $(".menu-toggle");
function closeMenu() {
  menu.classList.remove("is-open");
  menuToggle.setAttribute("aria-expanded", "false");
  menuToggle.setAttribute("aria-label", "展开导航");
}
menuToggle.addEventListener("click", () => {
  const open = menu.classList.toggle("is-open");
  menuToggle.setAttribute("aria-expanded", String(open));
  menuToggle.setAttribute("aria-label", open ? "收起导航" : "展开导航");
});
menu.addEventListener("click", (event) => {
  if (event.target.closest("a")) closeMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.classList.contains("is-open")) {
    closeMenu();
    menuToggle.focus();
  }
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".nav")) closeMenu();
  if (event.target.closest('a[href="#install-help"]'))
    $("#install-help").open = true;
});
matchMedia("(min-width: 601px)").addEventListener("change", closeMenu);

const ua = navigator.userAgent;
const platform = /Android/i.test(ua)
  ? "android"
  : /Windows/i.test(ua)
    ? "windows"
    : /Macintosh/i.test(ua) && navigator.maxTouchPoints < 2
      ? "mac"
      : "other";

function detectMacArchSync() {
  if (platform !== "mac") return null;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (gl) {
      try {
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "") : "";
        if (/Apple M\d|Apple GPU/i.test(renderer)) return "arm64";
        if (/Intel|AMD|Radeon|NVIDIA/i.test(renderer)) return "x64";
      } finally {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    }
  } catch {
    // 浏览器禁用 WebGL 时保持双卡推荐
  }
  return null;
}

function applyPreferredCards(macArch) {
  document.querySelectorAll("[data-platform]").forEach((card) => {
    const isPlat = card.dataset.platform === platform;
    const archMatch = !macArch || !card.dataset.arch || card.dataset.arch === macArch;
    card.classList.toggle("preferred", isPlat && archMatch);
  });
}

applyPreferredCards(detectMacArchSync());
if (platform === "mac" && navigator.userAgentData?.getHighEntropyValues) {
  navigator.userAgentData
    .getHighEntropyValues(["architecture"])
    .then((info) => {
      const arch = String(info?.architecture || "").toLowerCase();
      if (arch === "arm") applyPreferredCards("arm64");
      else if (arch === "x86") applyPreferredCards("x64");
    })
    .catch(() => {});
}
const labels = {
  mac: "下载 macOS 版",
  windows: "下载 Windows 版",
  android: "下载 Android 版",
  other: "免费下载",
};
$("#hero-download span").textContent = labels[platform];
$("#year").textContent = new Date().getFullYear();

function openAnchoredHelp() {
  if (location.hash === "#install-help") $("#install-help").open = true;
}
addEventListener("hashchange", openAnchoredHelp);
openAnchoredHelp();

let releases = [];
let releaseByTag = new Map();
let latest = null;
const selector = $("#version-select");
const status = $("#release-status");
const releaseDateEl = $("#release-date");
const historyEl = $("#release-history");
const platformEls = PLATFORMS.map((p) => ({
  platform: p,
  link: $(`#dl-${p.id}`),
  filename: $(`[data-file="${p.id}"]`),
  meta: $(`[data-meta="${p.id}"]`),
  digest: $(`[data-digest="${p.id}"]`),
}));

const digestTimers = new WeakMap();

for (const { digest } of platformEls) {
  digest?.addEventListener("click", async () => {
    const hex = digest.dataset.sha256;
    if (!hex) return;
    const ok = await copyTextWithFallback(hex);
    if (!ok) return;
    const existing = digestTimers.get(digest);
    if (existing != null) window.clearTimeout(existing);
    digest.textContent = "✓ 已复制 SHA-256";
    digest.classList.add("is-copied");
    const timerId = window.setTimeout(() => {
      digestTimers.delete(digest);
      if (digest.dataset.label) digest.textContent = digest.dataset.label;
      digest.classList.remove("is-copied");
    }, 1500);
    digestTimers.set(digest, timerId);
  });
}

const resolveDownloadHref = (url) => {
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
};

function selectRelease(tag) {
  const release = releaseByTag.get(tag);
  if (!release) return;
  const published = dateLabel(release.published_at);
  releaseDateEl.textContent = [
    published ? `${published} 发布` : "",
    release.prerelease ? "预览版" : "",
  ].filter(Boolean).join(" · ");
  for (const { platform: p, link, filename, meta, digest } of platformEls) {
    const asset = assetFor(release, p.id);
    if (asset) {
      link.href = resolveDownloadHref(asset.browser_download_url);
      link.removeAttribute("aria-disabled");
      link.removeAttribute("tabindex");
      link.setAttribute(
        "aria-label",
        `下载 ${release.tag_name} ${p.label} ${sizeLabel(asset.size)}`,
      );
      link.innerHTML = `下载 ${p.extension} <svg class="icon" aria-hidden="true"><use href="#i-download"/></svg>`;
      filename.textContent = asset.name;
      meta.textContent = [sizeLabel(asset.size), p.extension]
        .filter(Boolean)
        .join(" · ");
      const shortHash = shortSha256(asset.digest);
      if (digest) {
        const pending = digestTimers.get(digest);
        if (pending != null) {
          window.clearTimeout(pending);
          digestTimers.delete(digest);
        }
        digest.classList.remove("is-copied");
        if (shortHash) {
          const label = `SHA-256 ${shortHash} · 复制`;
          digest.hidden = false;
          digest.dataset.sha256 = asset.digest.slice(7);
          digest.dataset.label = label;
          digest.title = `点击复制完整 SHA-256：${asset.digest.slice(7)}`;
          digest.textContent = label;
        } else {
          digest.hidden = true;
          delete digest.dataset.sha256;
          delete digest.dataset.label;
        }
      }
    } else {
      link.removeAttribute("href");
      link.setAttribute("aria-disabled", "true");
      link.setAttribute("tabindex", "-1");
      link.setAttribute(
        "aria-label",
        `${release.tag_name} 未提供 ${p.label} 安装包`,
      );
      link.textContent = "此版本未提供";
      filename.textContent = "可选择其他版本";
      meta.textContent = "暂无安装包";
      if (digest) {
        const pending = digestTimers.get(digest);
        if (pending != null) {
          window.clearTimeout(pending);
          digestTimers.delete(digest);
        }
        digest.classList.remove("is-copied");
        digest.hidden = true;
        delete digest.dataset.sha256;
        delete digest.dataset.label;
      }
    }
  }
}
let pendingSelection = "";
selector.addEventListener("focus", () => {
  if (!releases.length) void loadReleases();
});
selector.addEventListener("pointerdown", () => {
  if (!releases.length) void loadReleases();
});
selector.addEventListener("change", () => {
  if (!releaseByTag.size) {
    pendingSelection = selector.value;
    void loadReleases();
    return;
  }
  selectRelease(selector.value);
});

function renderHistoryItemContent(release) {
  const downloads = PLATFORMS.map((p) => {
    const asset = assetFor(release, p.id);
    const hashTip = asset?.digest ? ` · ${asset.digest}` : "";
    return asset
      ? `<a href="${esc(resolveDownloadHref(asset.browser_download_url))}" aria-label="下载 ${esc(release.tag_name)} ${esc(p.label)}" title="${esc(asset.name + hashTip)}"><span>${esc(p.label)}</span><small>${esc(sizeLabel(asset.size))} ↓</small></a>`
      : `<span class="history-missing">${esc(p.label)} · 未提供</span>`;
  }).join("");
  return `<div class="history-notes">${renderNotes(release.body)}</div><div class="history-assets">${downloads}<a class="release-link" href="${esc(release.html_url)}" target="_blank" rel="noopener noreferrer">完整发布说明 ↗</a></div>`;
}

// 折叠的历史版本延迟到展开时再解析 Markdown 笔记与下载链接，显著降低首屏 DOM 节点数
historyEl.addEventListener(
  "toggle",
  (event) => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.open || details.dataset.hydrated === "1") {
      return;
    }
    const idx = Number(details.dataset.releaseIndex);
    const release = releases[idx];
    const body = details.querySelector(".history-content");
    if (release && body) {
      body.innerHTML = renderHistoryItemContent(release);
      details.dataset.hydrated = "1";
    }
  },
  true,
);

function renderHistory() {
  historyEl.innerHTML = releases
    .map((release, idx) => {
      const isLatest = release.tag_name === latest?.tag_name;
      const badge = release.prerelease
        ? '<span class="badge preview">预览版</span>'
        : isLatest
          ? '<span class="badge latest">最新稳定版</span>'
          : "";
      const timeHtml = release.published_at
        ? `<time class="history-date" datetime="${esc(release.published_at)}">${esc(dateLabel(release.published_at))}</time>`
        : "";
      const content = isLatest ? renderHistoryItemContent(release) : "";
      return `<details class="history-item" data-release-index="${idx}" data-hydrated="${isLatest ? "1" : "0"}"${isLatest ? " open" : ""}><summary class="history-head"><span class="history-version">${esc(release.tag_name)}</span>${badge}${timeHtml}</summary><div class="history-content">${content}</div></details>`;
    })
    .join("");
}

async function fetchJson(url, timeout = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

let loadingReleases = false;
async function loadReleases() {
  if (loadingReleases) return;
  loadingReleases = true;
  selector.setAttribute("aria-busy", "true");
  const isGithubPages = location.hostname.endsWith(".github.io");
  const configuredApi = document.body.dataset.releasesApi || "./releases.json";
  const sources = [];
  const pushSource = (url, kind) => {
    if (url && !sources.some((item) => item.url === url)) {
      sources.push({ url, kind });
    }
  };
  if (isGithubPages || /\.json(?:\?|$)/.test(configuredApi)) {
    const localJson =
      configuredApi.startsWith(".") || configuredApi.startsWith("/") ? configuredApi : "./releases.json";
    pushSource(localJson, "static");
    pushSource(GITHUB_RELEASES_API, "github");
  } else {
    pushSource(configuredApi, "mirror");
    pushSource("./releases.json", "static");
  }
  try {
    for (const [index, source] of sources.entries()) {
      try {
        const payload = await fetchJson(source.url);
        const localDownloads = usesLocalDownloads(payload);
        releases = normalizeReleases(payload, { localDownloads });
        if (!releases.length) throw new Error("No published releases");
        releaseByTag = new Map(releases.map((row) => [row.tag_name, row]));
        latest = latestStable(releases, payload?.latest);
        const selected =
          (pendingSelection && releaseByTag.get(pendingSelection)) || latest || releases[0];
        pendingSelection = "";
        selector.innerHTML = releases
          .map(
            (release) =>
              `<option value="${esc(release.tag_name)}">${esc(release.tag_name)}${release.prerelease ? " · 预览版" : release.tag_name === latest?.tag_name ? " · 最新稳定版" : ""}</option>`,
          )
          .join("");
        selector.disabled = false;
        selector.value = selected.tag_name;
        $("#latest-version").textContent = latest
          ? `${latest.tag_name} 已发布 · 查看更新`
          : `${selected.tag_name} · 预览版`;
        selectRelease(selected.tag_name);
        renderHistory();
        const usedFallback = index > 0 && source.kind === "static";
        const isStale = Boolean(payload?.stale);
        status.classList.toggle("is-warning", usedFallback || isStale);
        status.textContent = usedFallback || isStale
          ? `显示已缓存的版本${payload?.updatedAt ? `（${dateLabel(payload.updatedAt)}）` : ""}。安装包由 ${localDownloads ? "官网服务器" : "GitHub Releases"} 提供。`
          : "";
        return;
      } catch (error) {
        if (source.kind === "mirror" && error?.status === 503) break;
      }
    }
    const hasPrerendered = platformEls.some(({ link }) => Boolean(link?.getAttribute("href")));
    status.classList.add("is-warning");
    status.innerHTML = hasPrerendered
      ? '版本列表实时更新失败，下方保留预渲染的最新直链。 <button type="button" id="retry-releases" class="text-link">重试</button>'
      : '暂时无法获取版本，请稍后重试。 <button type="button" id="retry-releases" class="text-link">重试</button>';
    $("#retry-releases")?.addEventListener("click", () => {
      status.classList.remove("is-warning");
      status.textContent = "正在重新获取版本列表…";
      void loadReleases();
    });
    historyEl.innerHTML = '<p class="history-empty">更新记录暂不可用，请稍后重试。</p>';
    if (hasPrerendered) {
      const preselected = selector.querySelector("option[selected]");
      if (preselected) selector.value = preselected.value;
      pendingSelection = "";
      selector.disabled = true;
    } else {
      selector.innerHTML = "<option>版本列表暂不可用</option>";
      selector.disabled = true;
      for (const { link, digest } of platformEls) {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
        link.setAttribute("tabindex", "-1");
        link.textContent = "暂不可用";
        if (digest) digest.hidden = true;
      }
    }
  } finally {
    loadingReleases = false;
    selector.removeAttribute("aria-busy");
  }
}
const hasPrerenderedLinks = platformEls.some(({ link }) => Boolean(link?.getAttribute("href")));
if (hasPrerenderedLinks) {
  const defer = window.requestIdleCallback
    ? (fn) => window.requestIdleCallback(fn, { timeout: 1200 })
    : (fn) => window.setTimeout(fn, 250);
  defer(() => {
    void loadReleases();
  });
} else {
  void loadReleases();
}
