import { sign, verify } from 'node:crypto'

export const repo = 'Robbie-Palmer/hq'
export const checkName = 'local-signoff/personal-finance'
const policy = 'finance-full-v1'
const sha = /^[a-f0-9]{40}$/
const roots = [
  'ui/app/_projects/personal-finance-app/',
  'ui/app/assettracker/',
  'ui/finance-site/app/',
  ...['finance-money', 'finance-portfolio', 'finance-tax-rules', 'finance-imports',
    'personal-finance-contracts', 'personal-finance-data'].map(name => 'packages/' + name + '/'),
  'workers/personal-finance-api/',
]

export function eligible(path) {
  if (path === 'ui/tests/finance-site.test.tsx') return true
  if (!/^[\w./@()[\]-]+\.(tsx?|css)$/.test(path) || path.includes('..')) return false
  return roots.some(root => path.startsWith(root) &&
    (root.startsWith('ui/') || /^(src|tests)\//.test(path.slice(root.length))))
}

export function subject(number, head, base) {
  if (!Number.isSafeInteger(number) || number < 1 || !sha.test(head) || !sha.test(base) || head === base)
    throw Error('Invalid PR or revision')
  return [policy, repo, number, head, base].join(':')
}

export async function current(api, number) {
  const pr = await api('/pulls/' + number)
  if (pr.state !== 'open' || pr.number !== number || pr.base.ref !== 'main' ||
      pr.base.repo.full_name !== repo || pr.head.repo?.full_name !== repo ||
      pr.changed_files < 1 || pr.changed_files > 100) throw Error('Requires hosted checks')
  const files = await api('/pulls/' + number + '/files?per_page=100')
  if (files.length !== pr.changed_files || !files.every(file =>
    eligible(file.filename) && (!file.previous_filename || eligible(file.previous_filename))))
    throw Error('Outside finance scope')
  return subject(number, pr.head.sha, pr.base.sha)
}

export function seal(key, record) {
  const body = JSON.stringify(record)
  return { body, signature: sign(null, Buffer.from(body), key).toString('base64') }
}

export function validate(key, image, receipt, now) {
  if (!verify(null, Buffer.from(receipt.body), key, Buffer.from(receipt.signature, 'base64')))
    throw Error('Invalid Vector signature')
  const record = JSON.parse(receipt.body)
  if (!/^sha256:[a-f0-9]{64}$/.test(image) || record.image !== image ||
      record.subject !== subject(record.number, record.head, record.base) ||
      !Number.isSafeInteger(record.finished) || record.finished > now + 30000 ||
      record.finished < now - 300000 || typeof record.passed !== 'boolean' ||
      !/^[a-f0-9]{64}$/.test(record.log)) throw Error('Invalid or expired evidence')
  return record
}

export async function publish(api, record) {
  if (await current(api, record.number) !== record.subject) throw Error('PR changed during run')
  const result = await api('/check-runs', {
    name: checkName,
    head_sha: record.head,
    external_id: record.subject,
    status: 'completed',
    conclusion: record.passed ? 'success' : 'failure',
    output: {
      title: record.passed ? 'Vector passed full finance sign-off' : 'Vector failed full finance sign-off',
      summary: ['Verified Ed25519 signature on the Pi.', record.subject,
        'Image ' + record.image, 'Log SHA-256 ' + record.log].join('\n\n'),
    },
  })
  return result.html_url
}

export async function accepted(api, number, head, base, app) {
  if (!/^[1-9]\d*$/.test(app)) throw Error('Missing trusted App ID')
  const id = subject(number, head, base)
  const { check_runs: runs } = await api('/commits/' + head + '/check-runs?app_id=' + app +
    '&check_name=' + encodeURIComponent(checkName) + '&filter=latest')
  return runs.length === 1 && String(runs[0].app.id) === app &&
    runs[0].head_sha === head && runs[0].name === checkName && runs[0].external_id === id &&
    runs[0].status === 'completed' && runs[0].conclusion === 'success'
}
