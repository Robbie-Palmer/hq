import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const options = { flag: 'wx', mode: 0o600 }
writeFileSync('vector.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }), options)
writeFileSync('vector.pub', publicKey.export({ type: 'spki', format: 'pem' }), options)
