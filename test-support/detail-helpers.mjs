import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function worldEnv(world, extra = {}) {
  // Keep ordinary fixture CLIs on the direct path; daemon tests spawn their
  // own isolated worker and explicitly stop it before removing the world.
  const env = { ...process.env, HOME: world.home, USERPROFILE: world.home, PTASK_DETAIL_AUTOSTART: '0', PTASK_DAEMON: '0', ...extra }
  delete env.PTASK_PORT
  delete env.PTASK_DETAIL_PORT
  delete env.PTASK_ROOT
  delete env.ptask_ROOT
  delete env.PTASK_DETAIL_NO_OPEN
  Object.assign(env, extra)
  return env
}

export async function makeWorld() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-detail-test-'))
  const home = path.join(base, 'home')
  const projects = path.join(base, 'projects')
  await mkdir(home, { recursive: true })
  await mkdir(projects, { recursive: true })
  return { base, home, projects }
}

export async function cleanupWorld(world) {
  if (!world) return
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { await rm(world.base, { recursive: true, force: true }); return }
    catch (error) {
      if (attempt === 19 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

export function runCli(world, cwd, args, { timeout = 12_000 } = {}) {
  const options = {
    cwd,
    env: worldEnv(world),
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  }
  let result = spawnSync(process.execPath, [BIN, ...args], options)
  // Under heavy parallel test load, Windows can fail to spawn at all (EAGAIN):
  // status null with no signal and no output means the child never ran, so a
  // retry is safe. A timeout/signal kill (signal or output present) is NOT
  // retried — the command may have partially executed, and retrying could
  // double-write (create duplicates, double claims).
  for (let attempt = 0; attempt < 1 && result.status === null && !result.signal && result.error && !result.stdout && !result.stderr; attempt += 1) {
    result = spawnSync(process.execPath, [BIN, ...args], options)
  }
  return result
}

export async function initProject(world, name) {
  const root = path.join(world.projects, name)
  await mkdir(root, { recursive: true })
  const result = runCli(world, root, ['init'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return root
}

export function registryPath(world) {
  return path.join(world.home, '.config', 'ptask', 'config.json')
}

export async function readRegistry(world) {
  return JSON.parse(await readFile(registryPath(world), 'utf8'))
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close((error) => error ? reject(error) : resolve(port))
    })
  })
}

export function request(port, { method = 'GET', path: target = '/api/health', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: target, method, headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => { body += chunk })
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

export async function fetchJson(port, target, init) {
  const response = await fetch(`http://127.0.0.1:${port}${target}`, init)
  const text = await response.text()
  let body = null
  try { body = JSON.parse(text) } catch { body = text }
  return { status: response.status, headers: response.headers, body, text }
}
