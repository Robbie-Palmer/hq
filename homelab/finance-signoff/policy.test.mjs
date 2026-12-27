import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { waitForSignoff } from './verify.mjs'
import { appManifest, repository } from './github.mjs'
import { accepted, checkName, current, eligible, publish, repo, requested, seal, subject, validate } from './policy.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const image = 'sha256:' + 'c'.repeat(64)
const now = Date.now()
const record = {
  number: 21, head, base, image, subject: subject(21, head, base),
  passed: true, log: 'd'.repeat(64), finished: now,
}
const good = { name: checkName, app: { id: 42 }, status: 'completed', conclusion: 'success',
  head_sha: head, external_id: record.subject }
const source = 'packages/finance-money/src/parse.ts'
const origin = { full_name: repo }
const pr = {
  number: 21, state: 'open', changed_files: 1,
  head: { repo: origin, sha: head }, base: { repo: origin, sha: base, ref: 'main' },
}
function github(details = pr, files = [{ filename: source }], posted = []) {
  return {
    pull: () => details,
    files: () => files,
    create: body => posted.push(body),
  }
}

await test('private check publisher registers without a webhook configuration', () => {
  const callback = 'http://127.0.0.1:19342/registered'
  const manifest = appManifest(callback)
  assert.equal(manifest.name, 'robbie-palmer-hq-signoff')
  assert.equal(manifest.url, 'https://github.com/Robbie-Palmer/hq')
  assert.equal(manifest.redirect_url, callback)
  assert.equal(manifest.public, false)
  assert.equal(Object.hasOwn(manifest, 'hook_attributes'), false)
  assert.deepEqual(manifest.default_events, [])
  assert.deepEqual(manifest.default_permissions, { checks: 'write', contents: 'read', pull_requests: 'read' })
})

await test('accepts only bounded first-party application paths', () => {
  for (const path of [source, 'ui/personal-finance-app/app/assettracker/page.tsx',
    'ui/personal-finance-app/tests/components/example.test.tsx', 'workers/personal-finance-api/tests/a.test.ts'])
    assert.ok(eligible(path))
  for (const path of ['ui/app/assettracker/page.tsx', 'ui/app/_projects/personal-finance-app/components/example.tsx',
    'ui/finance-site/app/page.tsx', 'ui/tests/finance-site.test.tsx', 'ui/personal-finance-app/playwright.config.ts',
    'ui/personal-finance-app/scripts/check.ts', 'ui/personal-finance-app/domain/../a.ts', 'ui/mise.toml',
    'packages/finance-money/package.json', 'packages/finance-money/vitest.config.ts', 'scripts/run-finance-signoff.sh'])
    assert.ok(!eligible(path))
})

await test('rejects fork, missing files, changes outside scope and renames crossing the boundary', async () => {
  for (const api of [
    github({ ...pr, head: { sha: head, repo: null } }),
    github({ ...pr, head: { sha: head, repo: { full_name: 'fork/hq' } } }),
    github({ ...pr, state: 'closed' }), github({ ...pr, changed_files: 2 }),
    github(pr, [{ filename: source, previous_filename: 'ui/app/page.tsx' }]),
    github(pr, [{ filename: 'pnpm-lock.yaml' }]),
  ]) await assert.rejects(current(api, 21))
})

await test('a signature covers result, subject, expiry and the pinned image', () => {
  const receipt = seal(privateKey, record)
  assert.deepEqual(validate(publicKey, image, receipt, now), record)
  assert.throws(() => validate(publicKey, image, { ...receipt, body: receipt.body.replace('true', 'false') }, now))
  assert.throws(() => validate(generateKeyPairSync('ed25519').publicKey, image, receipt, now))
  assert.throws(() => validate(publicKey, image, receipt, now + 300001))
  assert.throws(() => validate(publicKey, image, receipt, now - 30001))
  for (const change of [{ number: 22 }, { image: 'other' }, { subject: 'other' }, { passed: 'yes' }])
    assert.throws(() => validate(publicKey, image, seal(privateKey, { ...record, ...change }), now))
})

await test('publishes full success or failure, refusing stale heads and bases', async () => {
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

await test('a same-name check from another App or for another base cannot suppress jobs', async () => {
  const check = runs => accepted({ runs: () => ({ check_runs: runs }) }, 21, head, base, '42')
  assert.ok(await check([good]))
  assert.ok(!await check([]))
  assert.ok(!await check([good, good]))
  for (const change of [{ app: { id: 43 } }, { name: 'local-signoff/other-project' },
    { status: 'in_progress' }, { conclusion: 'skipped' },
    { head_sha: base }, { external_id: record.subject.replace('finance-full-v2', 'finance-full-v1') },
    { external_id: subject(21, head, '3'.repeat(40)) }, { conclusion: 'failure' }])
    assert.ok(!await check([{ ...good, ...change }]))
})

await test('rejects revisions that move before the runner fetch or publication', () => {
  assert.equal(requested(record, head, base), record.subject)
  assert.throws(() => requested(record, '1'.repeat(40), base))
  assert.throws(() => requested(record, head, '1'.repeat(40)))
  assert.throws(() => requested({ number: 21 }, head, base))
})

await test('only accepts renames within the current finance source and test roots', async () => {
  const filename = 'ui/personal-finance-app/domain/money.ts'
  const rename = previous_filename => current(github(pr, [{ filename, previous_filename }]), 21)
  assert.equal(await rename(source), record.subject)
  await assert.rejects(rename('ui/app/assettracker/page.tsx'))
  await assert.rejects(rename('packages/ui/src/button.tsx'))
})

await test('rejects untrusted GitHub API path segments before sending requests', () => {
  const api = repository('unused')
  for (const bad of ['../issues', '1?query', -2, 1.5, '21', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => api.pull(bad))
    assert.throws(() => api.files(bad))
  }
  assert.throws(() => api.runs(head + '/..', '42'))
  assert.throws(() => api.runs(head, '42&unexpected'))
})

await test('a hosted request immediately requires hosted checks even with a valid App result', async () => {
  const marker = '<!-- finance-ci: hosted -->'
  const api = github()
  api.runs = () => ({ check_runs: [good] })
  for (const body of [undefined, null, '', 'Mention ' + marker, marker + ' example', '<!-- finance-ci: local -->']) {
    assert.equal(await waitForSignoff(api, { ...pr, body }, '42', assert.fail), true)
  }
  for (const body of [marker, 'Summary\r\n  ' + marker + '  \r\nTests']) {
    assert.equal(await waitForSignoff(api, { ...pr, body }, '42', assert.fail), false)
    assert.equal(await waitForSignoff({}, { ...pr, body }, '42', assert.fail), false)
  }
})

await test('checks the full sign-off window without waiting longer or accepting stale evidence', async () => {
  for (const [ready, moved, verified, elapsed] of [
    [0, false, true, 0],
    [239000, false, true, 240000],
    [239000, true, false, 240000],
    [241000, false, false, 240000],
  ]) {
    let waited = 0
    const api = github()
    api.runs = () => ({ check_runs: waited >= ready ? [good] : [] })
    const pause = ms => {
      waited += ms
      if (moved) api.pull = () => ({ ...pr, base: { ...pr.base, sha: '1'.repeat(40) } })
    }
    assert.equal(await waitForSignoff(api, pr, '42', pause), verified)
    assert.equal(waited, elapsed)
  }
})
