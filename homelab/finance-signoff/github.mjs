import { sign } from 'node:crypto'
import { repo } from './policy.mjs'

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

async function request(token, path, body) {
  const result = await fetch('https://api.github.com' + path, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  })
  if (!result.ok) throw Error('GitHub HTTP ' + result.status)
  return result.json()
}

const root = '/repos/' + repo
export function repository(token) {
  return (path, body) => request(token, root + path, body)
}

export async function installation(app, privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const payload = encode({ alg: 'RS256', typ: 'JWT' }) + '.' +
    encode({ iat: now - 60, exp: now + 480, iss: app })
  const jwt = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url')
  const { id } = await request(jwt, root + '/installation')
  const { token } = await request(jwt, '/app/installations/' + id + '/access_tokens', {
    repositories: ['hq'], permissions: { checks: 'write', pull_requests: 'read' },
  })
  return repository(token)
}
