import { streamText } from 'ai'

const MODEL = 'google/gemini-3.5-flash'
const MAX_MESSAGES = 40
const MAX_TEXT = 20000
const MAX_IMAGES = 4
const MAX_IMAGE_CHARS = 4_000_000
const IMAGE_DATA_URL = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/

function bad(message) {
  return new Response(JSON.stringify({ error: message }), {
    status: 400,
    headers: { 'Content-Type': 'application/json' },
  })
}

function parse(body) {
  if (!body || !Array.isArray(body.messages)) return null
  const raw = body.messages.slice(-MAX_MESSAGES)
  const messages = []
  for (const m of raw) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null
    if (typeof m.content !== 'string' || !m.content.trim()) return null
    messages.push({ role: m.role, content: m.content.slice(0, MAX_TEXT) })
  }
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null

  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : []
  const files = []
  for (const img of images) {
    if (typeof img !== 'string' || img.length > MAX_IMAGE_CHARS) return null
    const match = IMAGE_DATA_URL.exec(img)
    if (!match) return null
    files.push({ type: 'file', mediaType: match[1], data: match[2] })
  }
  if (files.length) {
    const last = messages[messages.length - 1]
    messages[messages.length - 1] = {
      role: 'user',
      content: [{ type: 'text', text: last.content }, ...files],
    }
  }
  return messages
}

export async function POST(request) {
  let body
  try {
    body = await request.json()
  } catch {
    return bad('Invalid JSON')
  }
  const messages = parse(body)
  if (!messages) return bad('Invalid messages')

  const result = streamText({
    model: MODEL,
    messages,
    abortSignal: request.signal,
    onError: () => {},
  })
  const parts = result.fullStream[Symbol.asyncIterator]()

  // Wait for the first text before answering, so a failed model call becomes
  // a real error response instead of an empty 200 stream.
  let first
  try {
    for (;;) {
      const { done, value } = await parts.next()
      if (done) return failed(new Error('Model returned no text'))
      if (value.type === 'error') return failed(value.error)
      if (value.type === 'text-delta' && value.delta) {
        first = value.delta
        break
      }
    }
  } catch (error) {
    return failed(error)
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(first))
    },
    async pull(controller) {
      try {
        const { done, value } = await parts.next()
        if (done) return controller.close()
        if (value.type === 'error') {
          console.error('Chat stream error:', value.error)
          return controller.error(value.error)
        }
        if (value.type === 'text-delta' && value.delta) {
          controller.enqueue(encoder.encode(value.delta))
        }
      } catch (error) {
        controller.error(error)
      }
    },
    cancel() {
      parts.return?.()
    },
  })
  return new Response(stream, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

function failed(error) {
  console.error('Chat model error:', error?.message || error)
  const status = error?.statusCode === 429 ? 429 : 502
  return new Response(JSON.stringify({ error: 'Model unavailable' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
