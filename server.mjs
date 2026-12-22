import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { Readable } from 'node:stream'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const envFile = join(root, '.env.development.local')
if (existsSync(envFile)) process.loadEnvFile(envFile)

const { POST: chat } = await import('./api/chat.mjs')
const port = Number(process.env.PORT) || 3000
const MAX_BODY = 20 * 1024 * 1024

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

async function handleChat(req, res) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) {
      res.writeHead(413).end('Too large')
      return
    }
    chunks.push(chunk)
  }
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  try {
    const response = await chat(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.concat(chunks),
        signal: abort.signal,
      }),
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) Readable.fromWeb(response.body).pipe(res)
    else res.end()
  } catch (error) {
    console.error('Chat error:', error)
    if (!res.headersSent) res.writeHead(500).end('Chat failed')
  }
}

createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)

  if (pathname === '/api/chat') {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end('Method not allowed')
      return
    }
    await handleChat(req, res)
    return
  }

  const relative = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '')
  const filePath = join(root, relative)

  if (
    !filePath.startsWith(root) ||
    relative.includes('.env') ||
    relative.startsWith('/.git') ||
    relative.startsWith('/node_modules') ||
    relative.startsWith('/api')
  ) {
    res.writeHead(404).end('Not found')
    return
  }

  try {
    const body = await readFile(filePath)
    res.writeHead(200, {
      'Content-Type': types[extname(filePath)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    })
    res.end(body)
  } catch {
    res.writeHead(404).end('Not found')
  }
}).listen(port, '0.0.0.0', () => {
  console.log(`Serving on http://localhost:${port}`)
})
