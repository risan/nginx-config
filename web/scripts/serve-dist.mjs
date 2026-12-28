// Serves dist/ the way Cloudflare Workers static assets would: public/_headers rules applied,
// `force-trailing-slash` redirects and the `404-page` fallback. The browser tests run against it.
//   node scripts/serve-dist.mjs [--port 4173]
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_PORT = 4173
const HOST = '127.0.0.1'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.c': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.xz': 'application/x-xz',
  '.mp4': 'video/mp4',
}

/**
 * @typedef {{ matches: (pathname: string) => boolean, headers: [string, string][] }} HeaderRule
 */

/** @param {string} pattern */
function patternToMatcher(pattern) {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  const expression = new RegExp(`^${source}$`)

  return (/** @type {string} */ pathname) => expression.test(pathname)
}

/**
 * Parses a Cloudflare `_headers` file: an unindented line starts a rule for a URL pattern, and
 * the indented `Name: value` lines under it are its headers.
 * @param {string} text
 * @returns {HeaderRule[]}
 */
export function parseHeadersFile(text) {
  /** @type {HeaderRule[]} */
  const rules = []

  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.trim().startsWith('#')) {
      continue
    }

    if (!/^\s/.test(line)) {
      rules.push({ matches: patternToMatcher(line.trim()), headers: [] })
      continue
    }

    const separator = line.indexOf(':')

    if (separator === -1 || rules.length === 0) {
      continue
    }

    rules[rules.length - 1].headers.push([
      line.slice(0, separator).trim().toLowerCase(),
      line.slice(separator + 1).trim(),
    ])
  }

  return rules
}

/**
 * Headers Cloudflare would add for a path: matching rules merge, and repeats are comma-joined.
 * @param {HeaderRule[]} rules
 * @param {string} pathname
 * @returns {Record<string, string>}
 */
export function headersFor(rules, pathname) {
  /** @type {Record<string, string>} */
  const merged = {}

  for (const rule of rules) {
    if (!rule.matches(pathname)) {
      continue
    }

    for (const [name, value] of rule.headers) {
      merged[name] = name in merged ? `${merged[name]}, ${value}` : value
    }
  }

  return merged
}

/**
 * @param {string} root
 * @param {string} pathname
 * @returns {string | null} an absolute file path inside root, or null
 */
function fileInside(root, pathname) {
  const candidate = normalize(join(root, pathname))

  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return null
  }

  return existsSync(candidate) && statSync(candidate).isFile() ? candidate : null
}

/**
 * @param {{ root: string, headersFile: string, port?: number }} options
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export function startServer({ root, headersFile, port = DEFAULT_PORT }) {
  const absoluteRoot = resolve(root)
  const rules = parseHeadersFile(readFileSync(headersFile, 'utf8'))

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${HOST}`)
    let pathname

    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      pathname = '/'
    }

    const headers = headersFor(rules, pathname)
    const isHead = request.method === 'HEAD'

    /**
     * @param {number} status
     * @param {string | null} file
     * @param {Record<string, string>} extra
     */
    const send = (status, file, extra = {}) => {
      const responseHeaders = { ...headers, ...extra }

      if (file === null) {
        response.writeHead(status, responseHeaders)
        response.end()
        return
      }

      responseHeaders['content-type'] =
        MIME_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
      responseHeaders['content-length'] = String(statSync(file).size)
      response.writeHead(status, responseHeaders)

      if (isHead) {
        response.end()
        return
      }

      createReadStream(file).pipe(response)
    }

    const exact = pathname.endsWith('/') ? null : fileInside(absoluteRoot, pathname)

    if (exact !== null) {
      send(200, exact)
      return
    }

    const directoryIndex = fileInside(
      absoluteRoot,
      pathname.endsWith('/') ? `${pathname}index.html` : `${pathname}/index.html`,
    )

    if (directoryIndex !== null) {
      if (!pathname.endsWith('/')) {
        send(307, null, { location: `${pathname}/${url.search}` })
        return
      }

      send(200, directoryIndex)
      return
    }

    const notFound = fileInside(absoluteRoot, '/404.html')

    send(404, notFound)
  })

  return new Promise((resolveStart, rejectStart) => {
    server.once('error', rejectStart)
    server.listen(port, HOST, () => {
      const address = server.address()

      resolveStart({
        port: typeof address === 'object' && address !== null ? address.port : port,
        close: () =>
          new Promise((resolveClose) => {
            server.closeAllConnections()
            server.close(() => resolveClose(undefined))
          }),
      })
    })
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const portIndex = process.argv.indexOf('--port')
  const port = portIndex === -1 ? DEFAULT_PORT : Number(process.argv[portIndex + 1])

  if (!existsSync(resolve('dist', 'index.html'))) {
    console.error('dist/index.html is missing. Run `npm run build` first.')
    process.exit(1)
  }

  const started = await startServer({
    root: 'dist',
    headersFile: join('public', '_headers'),
    port,
  })

  console.log(`Serving dist/ on http://${HOST}:${started.port}`)
}
