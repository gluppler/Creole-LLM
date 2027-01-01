import { oracle } from '../files.mjs'

export const { check, mock } = oracle(import.meta.dirname, {
  'retry.json': { retries: 2, delayMs: 250, status: 409 }
}, [], files => files['retry.json']?.delayMs !== 250 || files['retry.json']?.status !== 409)
