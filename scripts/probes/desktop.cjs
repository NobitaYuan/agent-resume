// Launched only by agentresume.mjs against a generated fixture and a disposable profile.
const { app, BrowserWindow, protocol, net, session } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')

const dir = process.argv[2]
const client = resolve(__dirname, '../../dist/client')
const base = 'agentresume://local'
protocol.registerSchemesAsPrivileged([{
  scheme: 'agentresume', privileges: { standard: true, secure: true, supportFetchAPI: true },
}])

async function test() {
  const resume = JSON.parse(readFileSync(join(dir, 'resume.json'), 'utf8'))
  const route = '/app/workbench/' + resume.id
  const { default: server } = await import('../../dist/server/server.js')
  await app.whenReady()
  const ses = session.defaultSession
  let blocked = 0
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, callback) => {
    blocked++
    callback({ cancel: true })
  })
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  protocol.handle('agentresume', async req => {
    const url = new URL(req.url)
    const reject = () => new Response(null, { status: 404 })
    if (url.host !== 'local' || req.method !== 'GET') return reject()
    if (url.pathname === '/seed') return new Response('<!doctype html><title>test</title>', {
      headers: { 'Content-Type': 'text/html' },
    })
    if (url.pathname === route) {
      // Use TanStack's fetch handler in-process. This does not open a TCP port.
      return server.fetch(new Request('http://localhost' + route))
    }
    if (!/^\/(assets|fonts|images)\//.test(url.pathname)) return reject()
    const path = resolve(client, '.' + decodeURIComponent(url.pathname))
    if (!path.startsWith(client + sep)) return reject()
    return net.fetch(pathToFileURL(path).href)
  })
  const win = new BrowserWindow({
    show: false, width: 1500, height: 1000,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const page = win.webContents
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  await win.loadURL(base + '/seed')
  // Exercise the real renderer without replacing the upstream persistence layer yet.
  const state = { version: 0, state: { resumes: { [resume.id]: resume }, activeResumeId: resume.id } }
  await page.executeJavaScript('localStorage.setItem("resume-storage", ' + JSON.stringify(JSON.stringify(state)) + ')')
  await win.loadURL(base + route)
  const text = await page.executeJavaScript(`(async () => {
    for (let i = 0; i < 150; i++) {
      const preview = document.querySelector('#resume-preview')
      if (preview?.innerText.includes('完成演示')) {
        await document.fonts.ready
        return preview.innerText
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return ''
  })()`)
  assert.ok(text.includes(resume.projects[1].description.slice(3, -4)), 'preview missing updated project')
  // This isolated print snapshot tests text fidelity, not full template or pagination parity.
  await page.executeJavaScript(`(() => {
    document.body.replaceChildren(document.querySelector('#resume-preview').cloneNode(true))
    document.body.className = ''
  })()`)
  await page.insertCSS('@page {size:A4;margin:0} html,body,#resume-preview{margin:0!important;overflow:visible!important;height:auto!important}')
  const pdf = await page.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true })
  writeFileSync(join(dir, 'probe.pdf'), pdf, { flag: 'wx' })
  console.log('Electron', process.versions.electron, 'workbench OK, blocked HTTP(S) requests:', blocked)
}

test().then(() => app.exit(0), error => {
  console.error(error.message)
  app.exit(1)
})
