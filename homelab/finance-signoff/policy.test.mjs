import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { accepted, checkName, current, eligible, publish, repo, seal, subject, validate } from './policy.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const image = 'sha256:' + 'c'.repeat(64)
const now = Date.now()
const record = {
  number: 21, head, base, image, subject: subject(21, head, base),
  passed: true, log: 'd'.repeat(64), finished: now,
}
const source = 'packages/finance-money/src/parse.ts'
const origin = { full_name: repo }
const pr = {
  number: 21, state: 'open', changed_files: 1,
  head: { repo: origin, sha: head }, base: { repo: origin, sha: base, ref: 'main' },
}
function github(details = pr, files = [{ filename: source }], posted = []) {
  return async (path, body) => {
    if (path === '/pulls/21') return details
    if (path === '/pulls/21/files?per_page=100') return files
    assert.equal(path, '/check-runs')
    posted.push(body)
    return { html_url: 'check' }
  }
}

test('accepts only bounded first-party application paths', () => {
  for (const path of [source, 'ui/app/assettracker/page.tsx', 'workers/personal-finance-api/tests/a.test.ts'])
    assert.ok(eligible(path))
  for (const path of ['ui/app/assettracker2/a.ts', 'ui/app/assettracker/../a.ts', 'ui/mise.toml',
    'packages/finance-money/package.json', 'packages/finance-money/vitest.config.ts', 'scripts/run-finance-signoff.sh'])
    assert.ok(!eligible(path))
})

test('rejects fork, missing files, changes outside scope and renames crossing the boundary', async () => {
  for (const api of [
    github({ ...pr, head: { sha: head, repo: null } }),
    github({ ...pr, head: { sha: head, repo: { full_name: 'fork/hq' } } }),
    github({ ...pr, state: 'closed' }), github({ ...pr, changed_files: 2 }),
    github(pr, [{ filename: source, previous_filename: 'ui/app/page.tsx' }]),
    github(pr, [{ filename: 'pnpm-lock.yaml' }]),
  ]) await assert.rejects(current(api, 21))
})

test('a signature covers result, subject, expiry and the pinned image', () => {
  const receipt = seal(privateKey, record)
  assert.deepEqual(validate(publicKey, image, receipt, now), record)
  assert.throws(() => validate(publicKey, image, { ...receipt, body: receipt.body.replace('true', 'false') }, now))
  assert.throws(() => validate(generateKeyPairSync('ed25519').publicKey, image, receipt, now))
  assert.throws(() => validate(publicKey, image, receipt, now + 300001))
  assert.throws(() => validate(publicKey, image, receipt, now - 30001))
  for (const change of [{ number: 22 }, { image: 'other' }, { subject: 'other' }, { passed: 'yes' }])
    assert.throws(() => validate(publicKey, image, seal(privateKey, { ...record, ...change }), now))
})

test('publishes full success or failure, refusing stale heads and bases', async () => {
  const posted = []
  const api = github(pr, undefined, posted)
  for (const key of ['head', 'base']) {
    const moved = { ...pr, [key]: { ...pr[key], sha: '1'.repeat(40) } }
    await assert.rejects(publish(github(moved, undefined, posted), record))
  }
  assert.equal(posted.length, 0)
  for (const passed of [true, false]) await publish(api, { ...record, passed })
  assert.deepEqual(posted.map(run => run.conclusion), ['success', 'failure'])
  assert.equal(posted[0].head_sha, head)
  assert.equal(posted[0].external_id, record.subject)
})

test('a same-name check from another App or for another base cannot suppress jobs', async () => {
  const good = { name: checkName, app: { id: 42 }, status: 'completed', conclusion: 'success',
    head_sha: head, external_id: record.subject }
  const check = runs => accepted(async () => ({ check_runs: runs }), 21, head, base, '42')
  assert.ok(await check([good]))
  assert.ok(!await check([]))
  assert.ok(!await check([good, good]))
  for (const change of [{ app: { id: 43 } }, { status: 'in_progress' }, { conclusion: 'skipped' },
    { head_sha: base }, { external_id: subject(21, head, '3'.repeat(40)) }, { conclusion: 'failure' }])
    assert.ok(!await check([{ ...good, ...change }]))
})
