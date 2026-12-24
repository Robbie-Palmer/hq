import { appendFileSync, readFileSync } from 'node:fs'
import { repository } from './github.mjs'
import { waitForSignoff } from './verify.mjs'

// Read only the base branch's policy and the event that triggered this run.
// A slow or unavailable signer costs time only on eligible PRs.
const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
const api = repository(process.env.GITHUB_TOKEN)
const app = process.env.HQ_SIGNOFF_APP_ID
try {
  if (await waitForSignoff(api, pr, app)) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'verified=true\n')
  }
} catch (error) {
  console.log('Using hosted checks.', error.message)
}
