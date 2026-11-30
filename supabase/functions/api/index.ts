import { corsHeaders, HttpError, json, readJson } from '../_shared/http.ts'
import { serviceClient, userClient } from '../_shared/clients.ts'
import { routes } from './routes.ts'

// One router, many small handlers (routes.ts). Every route calls a SECURITY DEFINER database function with the caller's own
// JWT, so authorisation is decided by the database, not by this file.
Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(origin) })
  try {
    const path = new URL(req.url).pathname.replace(/^.*?\/api(?=\/|$)/, '') || '/'
    let match: RegExpExecArray | null = null
    const route = routes.find((r) => r.method === req.method && (match = r.re.exec(path)) !== null)
    if (!route || !match) throw new HttpError(404, 'Not found.')

    const db = userClient(req)
    const { data: u, error: ue } = await db.auth.getUser()
    if (ue || !u?.user) throw new HttpError(401, 'Please sign in.')
    const uid = u.user.id

    const rl = await serviceClient().rpc('rate_limit_hit', { p_key: `u:${uid}`, p_limit: 120, p_window_seconds: 60 })
    if (rl.data === false) throw new HttpError(429, 'Too many requests. Please slow down.')
    if (route.key.includes('/verification/') || route.key.includes('/account/')) {
      const strict = await serviceClient().rpc('rate_limit_hit', { p_key: `sens:${uid}`, p_limit: 5, p_window_seconds: 3600 })
      if (strict.data === false) throw new HttpError(429, 'Too many attempts. Try again later.')
    }

    const body = req.method === 'GET' ? {} : await readJson(req)
    const out = await route.h({
      req, params: (match as RegExpExecArray).groups ?? {}, body, uid, db, admin: serviceClient,
      keyHeader: req.headers.get('idempotency-key'),
    })
    return json(origin, out)
  } catch (e) {
    if (e instanceof HttpError) return json(origin, { message: e.message, code: e.code }, e.status)
    console.error('unhandled', (e as Error)?.message)
    return json(origin, { message: 'Something went wrong. Please try again.' }, 500)
  }
})
