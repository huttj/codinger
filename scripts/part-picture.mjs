#!/usr/bin/env node
// Takes a picture of one part of a page, in light and in dark mode, for the family graph on
// Prolifica. An agent runs it after a publish and looks at the pictures (server/featurepictures.ts).
//
//   node scripts/part-picture.mjs --url <page> --part <data-pid> --out <folder>
//     [--js "<code run in the page first, to open a menu or show a state>"] [--selector "<css>"]
//     [--width 1100] [--pad 16]
//
// It writes <folder>/<part>-light.png and <part>-dark.png, and prints their paths. Needs Chrome or
// Chromium (or CHROME=<its path>).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

const str = { type: 'string' }
const { values: o } = parseArgs({ options: { url: str, part: str, out: str, js: str, selector: str, width: str, pad: str } })
if (!o.url || !o.part || !o.out) { console.error('Give --url, --part and --out.'); process.exit(2) }
const width = Number(o.width) || 1100, pad = Number(o.pad ?? 16)
const MAX = 1024 * 1024   // Prolifica takes 1 MB

const chrome = [process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, 'Google/Chrome/Application/chrome.exe')),
].find((f) => f && fs.existsSync(f))
if (!chrome) { console.error('Found no Chrome. Set CHROME to the path of Chrome or Chromium.'); process.exit(1) }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'part-picture-'))
const child = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--hide-scrollbars', `--window-size=${width},900`, 'about:blank'], { stdio: 'ignore' })
const exited = new Promise((r) => { child.on('exit', r); child.on('error', r) })
let code = 0
try {
  // Chrome writes the port it took into its profile.
  const portFile = path.join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100)
  await sleep(200)
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0]
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, no) => { ws.onopen = r; ws.onerror = no })
  const waiting = new Map(), loaded = []
  let n = 0
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.method === 'Page.loadEventFired') loaded.splice(0).forEach((f) => f())
    const w = waiting.get(m.id); waiting.delete(m.id)
    if (w) m.error ? w.no(new Error(m.error.message)) : w.ok(m.result)
  }
  const cmd = (method, params = {}) => new Promise((ok, no) => { waiting.set(++n, { ok, no }); ws.send(JSON.stringify({ id: n, method, params })) })
  const run = async (expression) => {
    const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(`In the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result.value
  }
  await cmd('Page.enable')
  fs.mkdirSync(o.out, { recursive: true })
  const selector = o.selector ?? `[data-pid=${JSON.stringify(o.part)}]`
  for (const mode of ['light', 'dark']) {
    await cmd('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 2, mobile: false })
    await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    const load = new Promise((r) => loaded.push(r))
    await cmd('Page.navigate', { url: o.url })
    await Promise.race([load, sleep(20_000)])
    await sleep(1500)
    if (o.js) { await run(`(async () => { ${o.js} })()`); await sleep(600) }
    const box = await run(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height, pw: document.documentElement.scrollWidth, ph: document.documentElement.scrollHeight }
    })()`)
    if (!box) {
      const pids = await run(`[...new Set([...document.querySelectorAll('[data-pid]')].map((e) => e.dataset.pid))].slice(0, 60).join(', ')`)
      throw new Error(`The page has no ${selector}. Its data-pid names: ${pids || 'none'}. Use --selector for a part with no name, or --js to open what holds it.`)
    }
    if (!box.w || !box.h) throw new Error(`${selector} is not visible. Use --js to show it.`)
    await sleep(300)
    const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad)
    const clip = { x, y, width: Math.min(box.pw, box.x + box.w + pad) - x, height: Math.min(Math.max(box.ph, box.y + box.h), box.y + box.h + pad) - y }
    // A picture that is too big for Prolifica is taken again, smaller.
    let png
    for (const scale of [1, 0.5, 0.25]) {
      png = Buffer.from((await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...clip, scale } })).data, 'base64')
      if (png.length <= MAX) break
    }
    const file = path.resolve(o.out, `${o.part.replace(/[^\w.-]+/g, '-')}-${mode}.png`)
    fs.writeFileSync(file, png)
    console.log(`${mode}: ${file} (${Math.round(clip.width)}x${Math.round(clip.height)}, ${Math.round(png.length / 1024)} KB${png.length > MAX ? ', TOO BIG: the limit is 1 MB' : ''})`)
  }
  ws.close()
} catch (e) { console.error(e.message); code = 1 }
child.kill()
await Promise.race([exited, sleep(3000)])
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(code)
