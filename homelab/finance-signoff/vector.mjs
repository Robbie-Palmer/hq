import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, renameSync } from 'node:fs'
import { eligible, repo, seal, requested, subject } from './policy.mjs'

const config = name => readFileSync(name, 'utf8').trim()
const git = (...args) => execFileSync('/run/current-system/sw/bin/git', ['-C', 'mirror', ...args], {
  encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
})
const input = JSON.parse(readFileSync(0, 'utf8'))
const { number } = input
subject(number, input.head, input.base)
const image = config('image.id')
if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Missing image pin')
git('fetch', '--no-tags', '--depth=128', 'https://github.com/' + repo + '.git',
  '+refs/heads/main:refs/signoff/main', '+refs/pull/' + number + '/head:refs/signoff/head')
const head = git('rev-parse', 'refs/signoff/head').trim()
const base = git('rev-parse', 'refs/signoff/main').trim()
const id = requested(input, head, base)
git('merge-base', '--is-ancestor', base, head)
const changes = git('diff', '--no-renames', '--raw', '-z', base, head).split('\0')
changes.pop()
if (!changes.length || changes.length > 200) throw new Error('Requires hosted checks')
for (let i = 0; i < changes.length; i += 2) {
  if (!/^:(100644|000000) (100644|000000) /.test(changes[i]) || !eligible(changes[i + 1]))
    throw new Error('Outside finance scope')
}
const inputs = execFileSync('/run/current-system/sw/bin/bash', ['inputs.sh', 'mirror', base], { encoding: 'utf8' }).trim()
if (inputs !== config('inputs.sha256')) throw new Error('Rebuild the trusted dependency image')

const fd = openSync('latest.log', 'w', 0o600)
const run = spawnSync('/run/current-system/sw/bin/bash', ['run.sh', 'mirror', head, image], {
  stdio: ['ignore', fd, fd],
})
closeSync(fd)
if (run.error) throw run.error
const log = createHash('sha256').update(readFileSync('latest.log')).digest('hex')
renameSync('latest.log', 'last-run.log')
const receipt = seal(config('vector.pem'), {
  number, head, base, subject: id, image, log, passed: run.status === 0, finished: Date.now(),
})
console.log(JSON.stringify(receipt))
