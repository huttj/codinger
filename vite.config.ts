import { build, defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

const web = path.resolve(import.meta.dirname, 'web')

// Scripts that must be one file with a fixed name: the service worker, and the two of an artifact's
// frame (web/src/sw/). The hub serves the frame's two on the artifacts host (remote/src/index.ts).
const ALONE = { 'sw.js': 'main.ts', 'frame.js': 'frame.ts', 'frame-sw.js': 'frameworker.ts' }
const alone = async (name: keyof typeof ALONE, write: boolean) => await build({
  configFile: false, root: web, logLevel: 'warn', publicDir: false,
  build: { write, emptyOutDir: false, outDir: path.resolve(import.meta.dirname, 'dist'), lib: { entry: path.join(web, 'src/sw', ALONE[name]), formats: ['iife'], name: 'codinger', fileName: () => name } },
})
const aloneFiles = (): Plugin => ({
  name: 'codinger-alone',
  configureServer(s) {
    s.middlewares.use((req, res, next) => {
      const name = (req.url ?? '').slice(1).replace(/\?.*/, '') as keyof typeof ALONE
      if (!Object.hasOwn(ALONE, name)) return next()
      alone(name, false).then((r) => { const o = (Array.isArray(r) ? r[0] : r) as { output: { code: string }[] }; res.setHeader('content-type', 'text/javascript'); res.end(o.output[0].code) }, next)
    })
  },
  async closeBundle() { for (const n of Object.keys(ALONE) as (keyof typeof ALONE)[]) await alone(n, true) },
})

export default defineConfig({
  root: web,
  plugins: [react(), aloneFiles()],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'), emptyOutDir: true,
    // Codinger, and a published transcript (web.codinger.app/s/<id>).
    rollupOptions: { input: { main: path.join(web, 'index.html'), share: path.join(web, 'share.html') } },
  },
  // The page's files load from where the page came from: the root, or /m/<machine>/ when the hub
  // passes a machine's own page through (web.codinger.app/m/<machine>/, to test a build on a
  // phone with no deploy). The HTML keeps root paths, which that machine rewrites (server/index.ts,
  // serveStatic), with window.__base for the files that scripts load; CSS loads its own relative.
  experimental: {
    renderBuiltUrl(file, { hostType }) {
      if (hostType === 'js') return { runtime: `(window.__base||'/')+${JSON.stringify(file)}` }
      if (hostType === 'css') return { relative: true }
      return '/' + file
    },
  },
})
