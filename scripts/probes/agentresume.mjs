// Run with node --import tsx scripts/probes/agentresume.mjs. No model call unless --live.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { blankResumeState } from '../../src/config/initialResumeData.ts'

const [mode = '--offline', provider, entry, executable] = process.argv.slice(2)
const offline = mode === '--offline'
if (!offline && (!['--live', '--session'].includes(mode) || !['codex', 'claude'].includes(provider) || !entry)) {
  throw new Error('Usage: --offline | (--session|--live) (codex|claude) <adapter.js> [cli executable]')
}

const id = randomUUID()
const parent = resolve(tmpdir())
const dir = mkdtempSync(join(parent, 'AgentResume 测试 '))
const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\agentresume-' + id : join(dir, 'app.sock')
const mcp = fileURLToPath(new URL('./agentresume-mcp.mjs', import.meta.url))
const file = join(dir, 'resume.json')
const note = join(dir, 'review.md')
const now = new Date().toISOString()
const initial = {
  ...blankResumeState, title: '测试简历', templateId: 'classic',
  id, createdAt: now, updatedAt: now,
  projects: ['甲', '乙'].map(name => ({
    id: randomUUID(), name, role: '测试', date: '', description: '<p>初稿</p>', visible: true,
  })),
  menuSections: [...blankResumeState.menuSections,
    { id: 'projects', title: '项目经历', enabled: true, order: 1 }],
}
const target = { projectId: initial.projects[1].id, description: '完成演示 ' + randomUUID().slice(0, 8) }
const expected = structuredClone(initial)
expected.projects[1].description = '<p>' + target.description + '</p>'
const read = () => JSON.parse(readFileSync(file, 'utf8'))
let saves = 0

// Only this process owns the fixture. Accept exactly one change and no target path.
const host = createServer(socket => {
  socket.on('error', () => socket.destroy())
  socket.setTimeout(5000, () => socket.destroy())
  createInterface({ input: socket }).once('line', line => {
    try {
      const patch = JSON.parse(line)
      const resume = read()
      if (saves || !isDeepStrictEqual(patch, target) || !isDeepStrictEqual(resume, initial)) {
        return socket.end('rejected')
      }
      const project = resume.projects.find(item => item.id === patch.projectId)
      project.description = '<p>' + patch.description + '</p>'
      const staging = join(dir, id + '.tmp')
      writeFileSync(staging, JSON.stringify(resume), { flag: 'wx' })
      renameSync(staging, file)
      saves++
      socket.end('saved')
    } catch {
      socket.end('failed')
    }
  })
})

// Minimal line-oriented client for this experiment. Never log model output or credentials.
function client(child) {
  let seq = 0
  let replayed = false
  let updates = 0
  const pending = new Map()
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const fail = () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(new Error('adapter terminated'))
    }
    pending.clear()
  }
  child.once('error', fail)
  child.once('exit', fail)
  child.stdin.on('error', fail)
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    const { id, method, params } = msg
    if (id === undefined) {
      if (method === 'session/update') updates++
      if (method === 'session/update' && params.update?.sessionUpdate === 'user_message_chunk'
        && params.update.content?.text?.includes('review.md')) replayed = true
      return
    }
    if (!method) {
      const item = pending.get(id)
      if (!item) return
      clearTimeout(item.timer)
      pending.delete(id)
      if (msg.error) {
        const reason = String(msg.error.message).match(/auth|login|timeout|network|trust|permission|model|version|spawn|initializ|unsupported/i)?.[0]
        item.reject(new Error(item.method + ' RPC ' + msg.error.code + ' ' + (reason ?? 'error')))
      } else item.resolve(msg.result)
    } else if (method === 'session/request_permission') {
      const call = params.toolCall
      const allowed = /agentresume.*commit-resume/i.test(call.title)
        && isDeepStrictEqual(call.rawInput, target)
      const once = allowed && params.options.find(o => o.kind === 'allow_once')
      console.log('permission', call.kind, once ? 'allow_once' : 'cancelled')
      const outcome = once ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' }
      send({ id, result: { outcome } })
    } else if (method === 'fs/read_text_file' && [file, note].includes(resolve(dir, params.path))) {
      send({ id, result: { content: readFileSync(resolve(dir, params.path), 'utf8') } })
    } else send({ id, error: { code: -32601, message: 'Unsupported by probe' } })
  })
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        if (method === 'session/prompt') {
          send({ method: 'session/cancel', params: { sessionId: params.sessionId } })
        }
        reject(new Error(method + ' timed out, updates=' + updates + ', writes=' + saves))
      }, method === 'session/prompt' ? 180000 : 90000)
      timer.unref()
      pending.set(id, { method, resolve, reject, timer })
      send({ id, method, params })
    })
  }
  return { call, notify: method => send({ method, params: {} }), hasReplay: () => replayed }
}

async function offlineTest({ call, notify }) {
  await call('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'probe', version: '1' }, capabilities: {} })
  notify('notifications/initialized')
  const { tools } = await call('tools/list', {})
  assert.deepEqual(tools.map(t => t.name), ['commit-resume'])
  const submit = args => call('tools/call', { name: 'commit-resume', arguments: args })
  for (const invalid of [{ ...target, path: '../other.json' }, { ...target, projectId: initial.projects[0].id }, { ...target, description: 1 }]) {
    assert.equal((await submit(invalid)).isError, true)
    assert.deepEqual(read(), initial)
  }
  assert.equal((await submit(target)).isError, false)
  assert.equal((await submit(target)).isError, true)
}

async function acpTest({ call, hasReplay }, resumeId) {
  const init = await call('initialize', {
    protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true } },
    clientInfo: { name: 'agentresume-probe', version: '0.1' },
  })
  assert.equal(init.protocolVersion, 1)
  const caps = init.agentCapabilities
  const append = !!caps.sessionCapabilities?.systemPrompt
  console.log('%s v1 append=%s load=%s', provider, append, !!caps.loadSession)
  const rules = '仅在本次模拟目录读取 resume.json 和 review.md。只用 agentresume 的 commit-resume 提交，不要直接修改文件，不要使用其他工具写入。'
  const params = {
    cwd: dir, mcpServers: [{ name: 'agentresume', command: process.execPath, args: [mcp, pipe], env: [] }],
    ...(append && { systemPrompt: { mode: 'append', content: [{ type: 'text', text: rules }] } }),
  }
  if (resumeId) {
    assert.ok(caps.loadSession, 'loadSession unavailable')
    await call('session/load', { ...params, sessionId: resumeId })
    assert.ok(hasReplay(), 'no matching user message replayed')
    console.log('PASS, session/load replayed the prompt in a new process')
    return
  }
  const session = await call('session/new', params)
  assert.ok(session.sessionId)
  console.log('session created, config options:', session.configOptions?.map(o => o.id).join(',') ?? 'none')
  if (mode !== '--live') return
  const text = (append ? '' : rules) + '将 review.md 中唯一一行文字原样（纯文本，不加 HTML 或换行）用作 resume.json 第二个项目的描述，保留其他内容。工具调用成功后只回复 OK。'
  const started = Date.now()
  const result = await call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text }] })
  console.log('stopReason:', result.stopReason, 'turn ms:', Date.now() - started)
  return session.sessionId
}

async function checkDesktop(exe) {
  const script = fileURLToPath(new URL('./desktop.cjs', import.meta.url))
  const result = spawnSync(exe, [script, dir, '--user-data-dir=' + join(dir, 'profile')], {
    windowsHide: true, timeout: 60000, encoding: 'utf8',
  })
  if (result.error) throw result.error
  console.log(result.stdout.trim())
  if (result.status !== 0) throw new Error('Electron failed: ' + result.stderr.slice(-800))
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(join(dir, 'probe.pdf'))) }).promise
  try {
    assert.equal(pdf.numPages, 1)
    const page = await pdf.getPage(1)
    assert.ok(Math.abs(page.view[2] - 595) < 2 && Math.abs(page.view[3] - 842) < 2, 'expected A4')
    const { items } = await page.getTextContent()
    const text = items.map(i => i.str).join('').replace(/\s/g, '')
    assert.ok(text.includes(target.description.replace(/\s/g, '')), 'saved text missing from PDF')
    console.log('PASS, local A4 output, 1 page with current project text')
  } finally {
    await pdf.destroy()
  }
}

async function runClient(resumeId) {
  const env = { ...process.env }
  if (executable) env[provider === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'] = resolve(executable)
  if (provider === 'codex') env.CODEX_CONFIG = JSON.stringify({ sandbox_mode: 'read-only' })
  const child = spawn(process.execPath, offline ? [mcp, pipe] : [resolve(entry)], {
    cwd: dir, env, windowsHide: true, stdio: 'pipe',
  })
  const closed = new Promise(done => child.once('close', done))
  try {
    return await (offline ? offlineTest : acpTest)(client(child), resumeId)
  } finally {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 5000)
    await closed
    clearTimeout(timer)
  }
}

try {
  writeFileSync(file, JSON.stringify(initial))
  writeFileSync(note, target.description)
  await new Promise((done, fail) => host.once('error', fail).listen(pipe, done))
  const sessionId = await runClient()
  assert.equal(saves, mode === '--session' ? 0 : 1, 'unexpected number of accepted MCP writes')
  if (sessionId && process.env.AGENTRESUME_PROBE_RELOAD === '1') await runClient(sessionId)
  assert.deepEqual(read(), saves ? expected : initial)
  assert.equal(readFileSync(note, 'utf8'), target.description)
  console.log(mode, 'PASS, accepted writes:', saves)
  if (saves && process.env.AGENTRESUME_PROBE_ELECTRON) {
    await checkDesktop(process.env.AGENTRESUME_PROBE_ELECTRON)
  }
} finally {
  host.close()
  assert.equal(dirname(dir), parent)
  rmSync(dir, { force: true, recursive: true, maxRetries: 6 })
}
