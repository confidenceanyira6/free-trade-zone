export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean)

export function corsHeaders(origin: string | null): Record<string, string> {
  // ALLOWED_ORIGINS should be set in production (comma separated). Unset = any origin (development only).
  const ok = allowed.length === 0 ? '*' : origin && allowed.includes(origin) ? origin : allowed[0]
  return {
    'Access-Control-Allow-Origin': ok,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, idempotency-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
  }
}

export function json(origin: string | null, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' } })
}

export async function readJson(req: Request, maxBytes = 1_000_000): Promise<any> {
  const text = await req.text()
  if (text.length > maxBytes) throw new HttpError(413, 'Request is too large.')
  if (!text) return {}
  try { return JSON.parse(text) } catch { throw new HttpError(400, 'Request body must be valid JSON.') }
}

/** Maps a Postgres / PostgREST error to a safe HTTP error. Our own `raise exception` texts are written for users. */
export function mapPgError(e: { code?: string; message: string }): HttpError {
  const msg = e.message ?? ''
  if (msg === 'ESCROW_NOT_ENABLED') return new HttpError(503, 'Escrow funding is not enabled yet. No payment was started.', 'ESCROW_NOT_ENABLED')
  if (e.code === '42501' || msg === 'not allowed') return new HttpError(403, 'You are not allowed to do that.')
  if (e.code === '23505') return new HttpError(409, 'That already exists.')
  if (e.code === 'P0001') return new HttpError(400, msg)
  if (['23514', '23503', '22P02', '22007', '22003'].includes(e.code ?? '')) return new HttpError(400, 'Some of the information is invalid.')
  console.error('db error', e.code, msg)
  return new HttpError(500, 'Something went wrong. Please try again.')
}
