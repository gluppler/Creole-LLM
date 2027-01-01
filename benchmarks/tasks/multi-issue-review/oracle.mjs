import { oracle } from '../files.mjs'

export const { check, mock } = oracle(import.meta.dirname, {
  'api.json': { service: 'api', port: 8080, timeoutMs: 3000, retries: 2, health: '/ready', owner: 'edge', public: true },
  'worker.json': { service: 'worker', port: 9000, timeoutMs: 45000, retries: 0, health: '/live', owner: 'jobs', public: false },
  'web.json': { service: 'web', port: 443, timeoutMs: 5000, retries: 1, health: '/health', owner: 'ui', public: true }
}, ['catalog.json'])
