/**
 * Minimal Chrome DevTools Protocol driver used by the browser acceptance test.
 * No third-party dependency: Node 24 ships WebSocket and fetch.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** fetch with a hard timeout: an unresponsive headless browser must never
 *  hang a test worker forever (observed with 32-way parallel runs). */
function fetchTimed(url, init = {}, timeoutMs = 10_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

/** Find an installed Chromium-family browser; explicit override wins. */
export function findBrowser() {
  const candidates = [
    process.env.PTASK_BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) || null
}

class Page {
  constructor(socket) {
    this.socket = socket
    this.nextId = 0
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      let message
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (!message.id) return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message || JSON.stringify(message.error)}`))
      else pending.resolve(message.result)
    })
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) pending.reject(new Error('browser target closed'))
      this.pending.clear()
    })
  }

  send(method, params = {}, { timeoutMs = 45000 } = {}) {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      // A CDP call without a response can hang a whole test worker forever
      // (observed with 32-way parallel browser tests); settle loudly instead.
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method} exceeded ${timeoutMs}ms`))
      }, timeoutMs)
      const settle = (settleFn, value) => {
        clearTimeout(timer)
        settleFn(value)
      }
      this.pending.set(id, { resolve: (value) => settle(resolve, value), reject: (error) => settle(reject, error), method })
      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  }

  async evaluate(expression) {
    const response = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.exceptionDetails) {
      const detail = response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'evaluation failed'
      throw new Error(detail)
    }
    return response.result?.value
  }

  async waitFor(expression, { timeout = 8000, interval = 40, label = expression } = {}) {
    const deadline = Date.now() + timeout
    let lastError = null
    for (;;) {
      try {
        const value = await this.evaluate(expression)
        if (value) return value
        lastError = null
      } catch (error) {
        lastError = error
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
      await sleep(interval)
    }
  }

  async goto(url) {
    const response = await this.send('Page.navigate', { url })
    if (response.errorText) throw new Error(`navigation failed: ${response.errorText}`)
    await this.waitFor(
      "document.readyState === 'complete' && (!document.getElementById('loading') || document.getElementById('loading').hidden === true || document.getElementById('error')?.hidden === false)",
      { label: `page settle at ${url}` },
    )
  }

  /** Programmatic click is enough for native anchors and our button handlers. */
  async click(selector) {
    const clicked = await this.evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.click(); return true })()`)
    if (!clicked) throw new Error(`selector not found: ${selector}`)
  }

  async screenshot(file) {
    const { writeFile } = await import('node:fs/promises')
    const result = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await writeFile(file, Buffer.from(result.data, 'base64'))
  }

  async close() {
    try { this.socket.close() } catch { /* already closed */ }
  }
}

/**
 * Launch a dedicated headless browser, or return null when none is installed.
 * Callers decide whether to skip the browser suite in that case.
 */
export async function launchBrowser({ width = 760, height = 1000, language = 'zh-CN' } = {}) {
  const executable = findBrowser()
  if (!executable) return null
  const port = await freePort()
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ptask-browser-'))
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--no-proxy-server',
    'about:blank',
  ]
  const child = spawn(executable, args, { stdio: 'ignore', windowsHide: true })
  let exited = false
  child.once('exit', () => { exited = true })
  const endpoint = `http://127.0.0.1:${port}`
  let ready = false
  const deadline = Date.now() + 12_000
  while (Date.now() < deadline) {
    if (exited) break
    try {
      const response = await fetchTimed(`${endpoint}/json/version`)
      if (response.ok) { ready = true; break }
    } catch { /* still starting */ }
    await sleep(80)
  }
  if (!ready) {
    try { child.kill() } catch { /* ignored */ }
    await rm(profile, { recursive: true, force: true }).catch(() => {})
    throw new Error(`headless browser did not expose CDP at ${endpoint}`)
  }
  const pages = []
  return {
    executable,
    port,
    async newPage() {
      const response = await fetchTimed(`${endpoint}/json/new?about:blank`, { method: 'PUT' })
      if (!response.ok) throw new Error(`cannot create browser target: HTTP ${response.status}`)
      const target = await response.json()
      const socket = new WebSocket(target.webSocketDebuggerUrl)
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('cannot connect to browser target (timeout)')), 10_000)
        socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
        socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('cannot connect to browser target')) }, { once: true })
      })
      const page = new Page(socket)
      pages.push({ page, targetId: target.id })
      await page.send('Page.enable')
      await page.send('Runtime.enable')
      // Pin navigator.language so locale-sensitive page copy is deterministic
      // in tests; the page itself still detects the real browser locale.
      await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `Object.defineProperty(navigator, 'language', { configurable: true, get: () => ${JSON.stringify(language)} });`
          + `Object.defineProperty(navigator, 'languages', { configurable: true, get: () => [${JSON.stringify(language)}] });`,
      })
      await page.setViewport(width, height)
      return page
    },
    async close() {
      for (const entry of pages) {
        await entry.page.close()
        try { await fetchTimed(`${endpoint}/json/close/${entry.targetId}`, {}, 5_000) } catch { /* browser may be gone */ }
      }
      try { child.kill() } catch { /* already exited */ }
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try { await rm(profile, { recursive: true, force: true }); break } catch {
          if (attempt === 19) break
          await sleep(100)
        }
      }
    },
  }
}
