// Invoked on the Pi through a temporary SSH local forward. GitHub returns
// the App credentials directly to this process. Only the App ID leaves it.
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { repo } from './policy.mjs'

// IPv4 loopback only. The Mac and Pi endpoints are joined by encrypted SSH.
const origin = 'http://127.0.0.1:19342'
const address = new URL(origin).host
const manifest = {
  name: 'robbie-palmer-finance-signoff',
  url: 'https://github.com/' + repo,
  redirect_url: origin + '/registered',
  public: false,
  hook_attributes: { active: false },
  default_permissions: { checks: 'write', contents: 'read', pull_requests: 'read' },
  default_events: [],
}

process.chdir('/opt/finance-signoff')
if (existsSync('app.pem') || existsSync('app.id')) throw new Error('App already provisioned')
const start = '/' + randomBytes(24).toString('hex')
const state = randomBytes(32).toString('hex')
let busy = false

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; form-action https://github.com")
  if (busy || req.method !== 'GET' || req.headers.host !== address) return res.writeHead(403).end()
  if (req.url === start) {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<form method="POST" action="https://github.com/settings/apps/new?state=' + state +
      '"><input type="hidden" name="manifest" value="' +
      JSON.stringify(manifest).replaceAll('"', '&quot;') +
      '"><button>Create private Personal Finance sign-off App</button></form>')
  }
  const url = new URL(origin + req.url)
  const code = url.searchParams.get('code')
  if (url.pathname !== '/registered' || url.searchParams.get('state') !== state || !code ||
      !/^[a-zA-Z0-9_-]+$/.test(code)) return res.writeHead(403).end()
  busy = true
  try {
    const response = await fetch('https://api.github.com/app-manifests/' + code + '/conversions',
      { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error('GitHub declined the manifest exchange')
    const app = await response.json()
    if (app.owner.login !== 'Robbie-Palmer' || !Number.isSafeInteger(app.id) ||
        !/^[a-z0-9-]+$/.test(app.slug) || !app.pem) throw new Error('Unexpected App identity')
    const options = { flag: 'wx', mode: 0o600 }
    writeFileSync('app.pem', app.pem, options)
    writeFileSync('app.id', String(app.id), options)
    const install = 'https://github.com/apps/' + app.slug + '/installations/new'
    console.log('App', app.id, 'registered. Install only on', repo, install)
    res.writeHead(303, { Location: install }).end()
  } catch {
    process.exitCode = 1
    res.writeHead(500).end('Registration failed. Check the App owner and regenerate its key if needed.')
  } finally {
    server.close()
  }
})
server.listen(19342, '127.0.0.1', () => console.log(origin + start))
setTimeout(() => server.close(), 3600000).unref()
