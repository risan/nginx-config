// Packs dist/ with `cf deploy --dry-run` and runs the package in Cloudflare's own local runtime, so
// cloudflare.config.ts, _headers and _redirects apply like in production. The browser tests run against it.
//   node scripts/serve-dist.mjs [--port 4173]
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

const { values } = parseArgs({ options: { port: { type: 'string', default: '4173' } } })
const directory = '.cloudflare/output/v1/workers/default'

execFileSync('npm', ['run', '--silent', 'cf:deploy', '--', '--dry-run'], {
  env: { ...process.env, CF_SEND_TELEMETRY: 'false' },
  stdio: ['ignore', 'ignore', 'inherit'],
})

const config = JSON.parse(readFileSync(`${directory}/worker.config.json`, 'utf8'))

const miniflare = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: 'export default {}',
    compatibilityDate: config.compatibilityDate,
    assets: {
      directory: `${directory}/assets`,
      routerConfig: { has_user_worker: false },
      assetConfig: {
        html_handling: config.assets.htmlHandling,
        not_found_handling: config.assets.notFoundHandling,
      },
    },
    host: '127.0.0.1',
    port: Number(values.port),
    cf: false,
  }),
)

console.log(`Serving dist/ on ${await miniflare.ready}`)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await miniflare.dispose()
    process.exit(0)
  })
}
