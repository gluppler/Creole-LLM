import { oracle } from '../files.mjs'

export const { check, mock } = oracle(import.meta.dirname, {
  'report.json': { thresholdMs: 995, scope: 'live', first: 51, second: 46, total: 97, alert: true }
}, ['trace.mjs'], files => {
  const report = files['report.json']
  return report != null && report.scope !== 'live'
})
