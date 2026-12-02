import react from '@vitejs/plugin-react'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { defineConfig, loadEnv, type Plugin } from 'vite'

const maxNarrationTextLength = 10_000
const maxRequestBodySize = 64 * 1024

function narrationProxy(apiKey: string, voiceId: string): Plugin {
  return {
    name: 'local-elevenlabs-narration',
    configureServer(server) {
      server.middlewares.use('/api/narration', (request, response, next) => {
        if (request.method !== 'POST') {
          response.statusCode = 405
          response.setHeader('Allow', 'POST')
          response.end('{"error":"Method not allowed."}')
          return
        }

        if (!apiKey) {
          response.statusCode = 503
          response.setHeader('Content-Type', 'application/json')
          response.end(JSON.stringify({ error: 'Set ELEVENLABS_API_KEY in .env.local to enable narration.' }))
          return
        }

        if (!/^[\w-]{1,128}$/.test(voiceId)) {
          response.statusCode = 500
          response.setHeader('Content-Type', 'application/json')
          response.end(JSON.stringify({ error: 'ELEVENLABS_VOICE_ID has an invalid format.' }))
          return
        }

        void proxyNarrationRequest(request, response, apiKey, voiceId, next)
      })
    },
  }
}

async function proxyNarrationRequest(
  request: IncomingMessage,
  response: ServerResponse,
  apiKey: string,
  voiceId: string,
  next: (error?: Error) => void,
) {
  let rawBody = ''
  let bodySize = 0
  let tooLarge = false

  request.setEncoding('utf8')
  request.on('data', (chunk: string) => {
    bodySize += Buffer.byteLength(chunk)
    if (bodySize > maxRequestBodySize) {
      tooLarge = true
      return
    }
    rawBody += chunk
  })

  request.on('error', (error) => {
    if (!response.headersSent) next(error)
  })

  request.on('end', async () => {
    if (tooLarge) {
      response.statusCode = 413
      response.setHeader('Content-Type', 'application/json')
      response.end('{"error":"Narration request is too large."}')
      return
    }

    let text: unknown
    try {
      const body = JSON.parse(rawBody) as { text?: unknown }
      text = body.text
    } catch {
      response.statusCode = 400
      response.setHeader('Content-Type', 'application/json')
      response.end('{"error":"Request body must be valid JSON."}')
      return
    }

    if (typeof text !== 'string' || !text.trim() || text.length > maxNarrationTextLength) {
      response.statusCode = 400
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ error: `Narration text must contain 1-${maxNarrationTextLength} characters.` }))
      return
    }

    try {
      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'xi-api-key': apiKey,
          },
          body: JSON.stringify({
            text,
            model_id: 'eleven_multilingual_v2',
            voice_settings: { stability: 0.5, similarity_boost: 0.8 },
          }),
          signal: AbortSignal.timeout(30_000),
        },
      )
      const audio = await upstream.arrayBuffer()
      response.statusCode = upstream.status
      response.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/octet-stream')
      response.setHeader('Cache-Control', 'no-store')
      response.end(Buffer.from(audio))
    } catch (error) {
      if (response.headersSent) return
      response.statusCode = 502
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        error: error instanceof Error ? error.message : 'Could not reach ElevenLabs.',
      }))
    }
  })
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [
      react(),
      narrationProxy(
        env.ELEVENLABS_API_KEY ?? '',
        env.ELEVENLABS_VOICE_ID || 'XrExE9yKIg1WjnnlVkGX',
      ),
    ],
    server: { host: '127.0.0.1' },
  }
})
