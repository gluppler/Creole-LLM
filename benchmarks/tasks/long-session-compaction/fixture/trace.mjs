import { createHash } from 'node:crypto'

const page = Number(process.argv[2])
if (!Number.isInteger(page) || page < 1 || page > 128) throw Error('Use node trace.mjs <page 1-128>')
for (let i = 0; i < 200; i++) {
  const id = createHash('sha256').update(page + '/' + i).digest('hex')
  const latency = parseInt(id.slice(0, 4), 16) % 1000
  console.log(id.slice(0, 32), latency, i % 5 ? 'live' : 'test')
}
