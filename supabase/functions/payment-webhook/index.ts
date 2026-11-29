import { serviceClient } from '../_shared/clients.ts'
import { verifyById } from '../_shared/flutterwave.ts'

// Flutterwave -> us. Order of operations, none skippable:
//  1. verif-hash header must match FLW_WEBHOOK_HASH (constant-time compare)
//  2. the event is stored once (unique provider + event id): duplicates are acknowledged, never paid twice
//  3. we IGNORE the amount in the webhook body and ask Flutterwave's API for the real transaction
//  4. the database function checks reference, amount and currency, then funds escrow atomically
const ok = (b: unknown = { ok: true }, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } })

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let d = 0
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]
  return d === 0
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return ok({ message: 'method not allowed' }, 405)
  const secret = Deno.env.get('FLW_WEBHOOK_HASH')
  const sig = req.headers.get('verif-hash') ?? ''
  if (!secret || !safeEqual(sig, secret)) return ok({ message: 'invalid signature' }, 401)

  const raw = await req.text()
  if (raw.length > 200_000) return ok({ message: 'too large' }, 413)
  let evt: any
  try { evt = JSON.parse(raw) } catch { return ok({ message: 'bad json' }, 400) }

  const data = evt?.data ?? {}
  const eventType = String(evt?.event ?? evt?.type ?? '')
  if (!data.id) return ok({ message: 'no transaction id' }, 400)
  const eventId = `${eventType}:${data.id}`

  const db = serviceClient()
  const slim = { event: eventType, id: data.id, tx_ref: data.tx_ref, status: data.status }   // do not persist customer or card details
  const ins = await db.from('payment_webhook_events').insert({ provider: 'flutterwave', event_id: eventId, event_type: eventType, payload: slim })
  if (ins.error) {
    if (ins.error.code !== '23505') { console.error('webhook store failed', ins.error.code); return ok({ message: 'try again' }, 500) }
    const { data: prior } = await db.from('payment_webhook_events').select('status').eq('provider', 'flutterwave').eq('event_id', eventId).maybeSingle()
    if (prior && (prior.status === 'processed' || prior.status === 'ignored')) return ok({ duplicate: true })
  }
  const mark = (status: string, error?: string) => db.from('payment_webhook_events').update({ status, error: error ?? null, processed_at: new Date().toISOString() }).eq('provider', 'flutterwave').eq('event_id', eventId)

  if (eventType !== 'charge.completed') { await mark('ignored'); return ok({ ignored: true }) }

  try {
    const v = await verifyById(data.id)
    if (!v || v.status !== 'successful') { await mark('ignored', `provider status ${v?.status ?? 'unknown'}`); return ok({ ignored: true }) }
    const { data: res, error } = await db.rpc('record_verified_payment', { p_reference: v.tx_ref, p_provider_ref: String(v.id), p_amount: v.amount, p_currency: v.currency, p_raw: v })
    if (error) { await mark('failed', error.message.slice(0, 300)); return ok({ message: 'processing failed' }, 500) }   // 500 so Flutterwave retries
    await mark(res?.ok ? 'processed' : 'failed', res?.ok ? undefined : String(res?.reason ?? 'rejected'))
    return ok({ ok: true })
  } catch (e) {
    console.error('webhook error', (e as Error).message)
    await mark('failed', 'verification call failed')
    return ok({ message: 'try again' }, 500)
  }
})
