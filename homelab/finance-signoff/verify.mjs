import { setTimeout as delay } from 'node:timers/promises'
import { accepted, current, subject } from './policy.mjs'

export async function waitForSignoff(api, pr, app, pause = delay) {
  // Untrusted PR text can only require hosted checks, never satisfy the gate.
  if (pr.body?.split('\n').some(line => line.trim() === '<!-- finance-ci: hosted -->')) {
    console.log('Hosted finance checks requested in the PR description. Skipping the sign-off wait.')
    return false
  }

  const { number, head, base } = pr
  const expected = subject(number, head.sha, base.sha)
  if (await current(api, number) !== expected) return false

  // Check immediately and after every interval, including the last ten seconds.
  for (let attempt = 0; attempt <= 24; attempt++) {
    if (attempt > 0) await pause(10000)
    if (await accepted(api, number, head.sha, base.sha, app)) {
      return await current(api, number) === expected
    }
  }
  return false
}
