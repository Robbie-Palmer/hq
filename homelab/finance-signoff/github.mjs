import { sign } from 'node:crypto'
import { checkName, repo } from './policy.mjs'

export function appManifest(redirectUrl) {
  // GitHub requires a webhook URL even for an explicitly inactive hook.
  // This App publishes checks on demand and has no webhook endpoint.
  return {
    name: 'robbie-palmer-finance-signoff',
    url: `https://github.com/${repo}`,
    redirect_url: redirectUrl,
    public: false,
    default_permissions: { checks: 'write', contents: 'read', pull_requests: 'read' },
    default_events: [],
  }
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function numericId(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid GitHub ID')
  return Number(id)
}

async function request(token, url, body) {
  const result = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  })
  if (!result.ok) throw new Error('GitHub HTTP ' + result.status)
  return result.json()
}

const root = `https://api.github.com/repos/${repo}`
export function repository(token) {
  return {
    pull: number => request(token, `${root}/pulls/${numericId(number)}`),
    files: number => request(token, `${root}/pulls/${numericId(number)}/files?per_page=100`),
    create: body => request(token, `${root}/check-runs`, body),
    runs(head, app) {
      if (typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) throw new Error('Invalid head')
      const url = new URL(`${root}/commits/${encodeURIComponent(head)}/check-runs`)
      url.searchParams.set('app_id', String(numericId(Number(app))))
      url.searchParams.set('check_name', checkName)
      url.searchParams.set('filter', 'latest')
      return request(token, url)
    },
  }
}

export async function installation(app, privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const payload = encode({ alg: 'RS256', typ: 'JWT' }) + '.' +
    encode({ iat: now - 60, exp: now + 480, iss: app })
  const jwt = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url')
  const { id } = await request(jwt, root + '/installation')
  const { token } = await request(jwt, `https://api.github.com/app/installations/${numericId(id)}/access_tokens`, {
    repositories: ['hq'], permissions: { checks: 'write', pull_requests: 'read' },
  })
  return repository(token)
}
