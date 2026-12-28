import { defineConfig } from 'cf/config'

// Static files only, without a Worker script. Workers Builds deploys main with `npm run cf:deploy`.
export default defineConfig({
  worker: {
    name: 'nginx-config',
    compatibilityDate: '2026-10-01',
    domains: ['nginx-config.risanb.com'],
    workersDev: true,
    assets: { notFoundHandling: '404-page' },
  },
})
