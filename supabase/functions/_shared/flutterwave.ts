// Flutterwave v3 payment COLLECTION adapter. Collection is not escrow: see escrow.ts.
// Endpoints used (confirm against the current Flutterwave docs before going live):
//   POST /v3/payments                       create a hosted checkout, returns data.link
//   GET  /v3/transactions/:id/verify        verify by Flutterwave transaction id (used by the webhook)
//   GET  /v3/transactions/verify_by_reference?tx_ref=...   verify by our reference (used after the buyer returns)
// Webhooks carry a `verif-hash` header that must equal the secret hash you set in the Flutterwave dashboard.
const BASE = 'https://api.flutterwave.com/v3'

async function flw(path: string, init: RequestInit = {}) {
  const secret = Deno.env.get('FLW_SECRET_KEY')
  if (!secret) throw new Error('FLW_SECRET_KEY is not set')
  const res = await fetch(BASE + path, {
    ...init,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body) throw new Error(`flutterwave ${res.status}`)
  return body
}

export async function initializePayment(i: { txRef: string; amount: number; currency: string; redirectUrl: string; email: string; meta?: Record<string, unknown> }): Promise<string> {
  const body = await flw('/payments', {
    method: 'POST',
    body: JSON.stringify({ tx_ref: i.txRef, amount: i.amount, currency: i.currency, redirect_url: i.redirectUrl, customer: { email: i.email }, meta: i.meta }),
  })
  const link = body?.data?.link
  if (body.status !== 'success' || typeof link !== 'string') throw new Error('flutterwave did not return a checkout link')
  return link
}

export type FlwTx = { id: number; tx_ref: string; flw_ref?: string; status: string; amount: number; currency: string; payment_type?: string; created_at?: string }
const pick = (d: any): FlwTx => ({ id: d.id, tx_ref: d.tx_ref, flw_ref: d.flw_ref, status: d.status, amount: Number(d.amount), currency: d.currency, payment_type: d.payment_type, created_at: d.created_at })

export async function verifyById(id: string | number): Promise<FlwTx | null> {
  const b = await flw(`/transactions/${encodeURIComponent(String(id))}/verify`)
  return b?.data ? pick(b.data) : null
}
export async function verifyByReference(ref: string): Promise<FlwTx | null> {
  const b = await flw(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(ref)}`)
  return b?.data ? pick(b.data) : null
}
