import { oracle } from '../files.mjs'

export const { check, mock } = oracle(import.meta.dirname, {
  'api.delta.json': { api: { health: '/ready', retries: 2 } },
  'web.delta.json': { web: { health: '/live', port: 443 } },
  'merged.json': {
    api: { health: '/ready', port: 8080, retries: 2 },
    web: { health: '/live', port: 443, retries: 3 },
    worker: { queue: 'jobs', retries: 1 }
  }
}, ['base.json'])
