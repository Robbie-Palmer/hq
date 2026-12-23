import { readFileSync } from 'node:fs'
import { installation } from './github.mjs'
import { accepted, current, publish, validate } from './policy.mjs'

const config = name => readFileSync(name, 'utf8').trim()
const input = JSON.parse(readFileSync(0, 'utf8'))
const app = config('app.id')
const api = await installation(app, config('app.pem'))
if (Number.isSafeInteger(input) && input > 0) {
  const id = await current(api, input)
  const [, , , head, base] = id.split(':')
  const status = await accepted(api, input, head, base, app) ? 'accepted' : 'run'
  process.stdout.write(JSON.stringify({ status, app: Number(app), head, base }) + '\n')
} else {
  const record = validate(config('vector.pub'), config('image.id'), input, Date.now())
  await publish(api, record)
  console.log(record.passed ? 'Published finance success' : 'Published finance failure')
  if (!record.passed) process.exitCode = 1
}
