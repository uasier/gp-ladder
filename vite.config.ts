import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"

const host = process.env.TAURI_DEV_HOST
const isTauriApp = Boolean(process.env.TAURI_ENV_PLATFORM)

/**
 * Tauri 桌面/移动端打包时仅内嵌运行必需的 boot.js，剔除约 400 KB 仅用于 Web/SEO 的 OG 图、
 * PWA 图标与爬虫清单，以及 WebView 无用的 OpenGraph / Twitter / JSON-LD 头标签。
 */
function tauriLeanAssets(): Plugin {
  const bootPath = resolve(__dirname, "public/boot.js")
  return {
    name: "gp-tauri-lean-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/boot.js" || req.url?.startsWith("/boot.js?")) {
          res.setHeader("Content-Type", "application/javascript; charset=utf-8")
          res.end(readFileSync(bootPath))
          return
        }
        next()
      })
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "boot.js",
        source: readFileSync(bootPath),
      })
    },
    transformIndexHtml(html) {
      return html
        .replace(
          /\s*<link\b[^>]*rel="(?:canonical|icon|apple-touch-icon|manifest)"[^>]*\/?>/gi,
          "",
        )
        .replace(
          /\s*<meta\b[^>]*property="og:[^"]+"[^>]*\/?>/gi,
          "",
        )
        .replace(
          /\s*<meta\b[^>]*name="(?:twitter:[^"]+|robots|keywords|author)"[^>]*\/?>/gi,
          "",
        )
        .replace(
          /\s*<script\b[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi,
          "",
        )
    },
  }
}

export default defineConfig(async () => ({
  plugins: [react(), ...(isTauriApp ? [tauriLeanAssets()] : [])],
  publicDir: isTauriApp ? false : "public",
  clearScreen: false,
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/") || id.includes("node_modules/scheduler/")) {
            return "vendor-react"
          }
          return undefined
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/src/gp/**", "**/.site-dist/**", "**/.gp-desktop-data/**"],
    },
  },
}))
