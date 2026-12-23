import { appendFileSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { repository } from './github.mjs'
import { accepted, current, inspect, subject } from './policy.mjs'

// Read only the base branch's policy and the event that triggered this run.
// A slow or unavailable signer costs time only on eligible PRs.
const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
const api = repository(process.env.GITHUB_TOKEN)
const app = process.env.FINANCE_SIGNOFF_APP_ID
const expected = subject(pr.number, pr.head.sha, pr.base.sha)
try {
  if (await current(api, pr.number) === expected) {
    for (let attempt = 0; attempt < 24; attempt++) {
      if (await accepted(api, pr.number, pr.head.sha, pr.base.sha, app)) {
        const { id, shared } = await inspect(api, pr.number)
        if (id === expected) {
          appendFileSync(process.env.GITHUB_OUTPUT, `verified=true\nstandalone=${!shared}\n`)
        }
        break
      }
      await delay(10000)
    }
  }
} catch (error) {
  console.log('Using hosted checks.', error.message)
}
