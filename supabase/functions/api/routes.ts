import { HttpError, mapPgError } from '../_shared/http.ts'
import { digits, num, oneOf, optStr, str, strArray, uuid } from '../_shared/validate.ts'
import { initializePayment, verifyByReference } from '../_shared/flutterwave.ts'
import { escrowFundingAllowed } from '../_shared/escrow.ts'
import { getVerificationProvider, hmacHex } from '../_shared/verification.ts'
import { Ctx, moneyKey, rpc } from './ctx.ts'

type Handler = (c: Ctx) => Promise<unknown>
export type Route = { method: 'GET' | 'POST'; re: RegExp; key: string; h: Handler }
export const routes: Route[] = []
const R = (method: 'GET' | 'POST', path: string, h: Handler) =>
  routes.push({ method, key: `${method} ${path}`, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '/?$'), h })

const OPEN_TX = ['request_sent', 'negotiating', 'terms_agreed', 'payment_pending', 'escrow_funded', 'inspection_in_progress', 'inspection_report_ready', 'inspection_approved', 'dispatched', 'in_transit', 'arrived']

// ---------------------------------------------------------------- buyer's agents and fee negotiation
R('POST', '/agents/invitations', (c) => rpc(c, 'invite_agent', {
  p_channel: oneOf(c.body.channel, 'channel', ['phone', 'email', 'link'] as const),
  p_contact: c.body.channel === 'link' ? (optStr(c.body.contact, 'contact', 200) ?? '') : str(c.body.contact, 'contact', 3, 200),
  p_name: str(c.body.name, 'name', 1, 120),
}))
R('POST', '/agents/invitations/:token/accept', (c) => rpc(c, 'accept_agent_invitation', { p_token: str(c.params.token, 'token', 8, 100), p_accept: c.body.accept !== false }))
R('POST', '/agents/:id/active', async (c) => { await rpc(c, 'set_agent_active', { p_ba: uuid(c.params.id, 'agent'), p_active: c.body.active === true }); return { ok: true } })
R('POST', '/agents/:id/remove', async (c) => { await rpc(c, 'remove_agent', { p_ba: uuid(c.params.id, 'agent') }); return { ok: true } })
R('POST', '/agents/:id/chat', async (c) => ({ id: await rpc(c, 'send_chat', {
  p_ba: uuid(c.params.id, 'agent'), p_kind: oneOf(c.body.kind, 'kind', ['text', 'image'] as const),
  p_text: c.body.kind === 'image' ? (optStr(c.body.text, 'text', 4000) ?? '') : str(c.body.text, 'text', 1, 4000),
  p_attachment: optStr(c.body.attachmentId, 'attachment', 500),
}) }))
R('POST', '/agents/:id/fee-proposals', async (c) => ({ id: await rpc(c, 'propose_fee', {
  p_buyer_agent: uuid(c.params.id, 'agent'), p_amount: num(c.body.amount, 'amount', { min: 1 }), p_currency: optStr(c.body.currency, 'currency', 3) ?? 'NGN',
}) }))
R('POST', '/fee-proposals/:id/respond', (c) => {
  const action = oneOf(c.body.action, 'action', ['accept', 'reject', 'counter'] as const)
  return rpc(c, 'respond_fee', { p_proposal: uuid(c.params.id, 'proposal'), p_action: action, p_counter: action === 'counter' ? num(c.body.counterAmount, 'counterAmount', { min: 1 }) : null })
})

// ---------------------------------------------------------------- assignments
R('POST', '/assignments', (c) => rpc(c, 'create_assignment', { p: c.body }))
R('POST', '/assignments/:id/respond', (c) => rpc(c, 'respond_assignment', { p_id: uuid(c.params.id, 'assignment'), p_action: oneOf(c.body.action, 'action', ['accept', 'decline'] as const) }))
R('POST', '/assignments/:id/start', (c) => rpc(c, 'start_assignment', { p_id: uuid(c.params.id, 'assignment') }))
R('POST', '/assignments/:id/report', (c) => rpc(c, 'submit_report', { p_id: uuid(c.params.id, 'assignment'), p: c.body }))
R('POST', '/assignments/:id/decision', (c) => rpc(c, 'decide_report', {
  p_id: uuid(c.params.id, 'assignment'), p_action: oneOf(c.body.action, 'action', ['approve', 'reject', 'reinspect', 'clarify', 'cancel'] as const), p_note: optStr(c.body.note, 'note', 2000),
}))
R('POST', '/assignments/:id/delivery-evidence', (c) => rpc(c, 'add_delivery_evidence', { p_asg: uuid(c.params.id, 'assignment'), p: c.body }))

// ---------------------------------------------------------------- transactions
R('POST', '/transactions', (c) => rpc(c, 'request_transaction', { p: c.body }))
R('POST', '/transactions/:id/respond', (c) => rpc(c, 'respond_transaction', {
  p_tx: uuid(c.params.id, 'transaction'), p_action: oneOf(c.body.action, 'action', ['accept', 'reject', 'negotiate'] as const), p_terms: c.body.terms ?? null,
}))
R('POST', '/transactions/:id/cancel', (c) => rpc(c, 'cancel_transaction', { p_tx: uuid(c.params.id, 'transaction') }))
R('POST', '/transactions/:id/inspection-decision', (c) => rpc(c, 'inspection_decision', {
  p_tx: uuid(c.params.id, 'transaction'), p_action: oneOf(c.body.action, 'action', ['approve', 'reject', 'reinspect', 'clarify'] as const), p_note: optStr(c.body.note, 'note', 2000),
}))
R('POST', '/transactions/:id/dispatch', (c) => rpc(c, 'dispatch', { p_tx: uuid(c.params.id, 'transaction'), p: c.body }))
R('POST', '/transactions/:id/delivery-status', (c) => rpc(c, 'update_delivery', {
  p_tx: uuid(c.params.id, 'transaction'), p_status: oneOf(c.body.status, 'status', ['In Transit', 'Arrived at Destination', 'Failed'] as const), p_evidence: strArray(c.body.evidenceIds, 'evidence'),
}))
R('POST', '/transactions/:id/confirm', (c) => rpc(c, 'confirm_transaction', {
  p_tx: uuid(c.params.id, 'transaction'), p_as: oneOf(c.body.as, 'as', ['buyer', 'seller', 'agent'] as const), p_key: moneyKey(c, 'confirm:' + c.params.id),
}))
R('GET', '/transactions/:id/locations', async (c) => {
  const { data, error } = await c.db.rpc('get_locations', { p_tx: uuid(c.params.id, 'transaction') })
  if (error) throw mapPgError(error)
  return data ?? []
})

// ---------------------------------------------------------------- payment (collection only; escrow gated)
R('POST', '/transactions/:id/fund', async (c) => {
  const gate = escrowFundingAllowed()
  if (!gate.ok) throw new HttpError(503, gate.reason, 'ESCROW_NOT_ENABLED')
  const id = uuid(c.params.id, 'transaction')
  const intent = await rpc<any>(c, 'create_payment_intent', { p_tx: id, p_key: moneyKey(c, 'fund:' + id) })
  if (intent.checkout_url) return { checkout_url: intent.checkout_url, reference: intent.reference }
  const appUrl = Deno.env.get('APP_URL')
  if (!appUrl) throw new HttpError(500, 'APP_URL is not configured.')
  let link: string
  try {
    link = await initializePayment({ txRef: intent.reference, amount: Number(intent.amount), currency: intent.currency, email: intent.buyer_email, redirectUrl: `${appUrl}/transactions/${id}?pay=${intent.reference}`, meta: { transaction_id: id } })
  } catch (e) {
    console.error('payment init failed', (e as Error).message)
    throw new HttpError(502, 'The payment provider could not start the payment. Nothing was charged.')
  }
  const { error } = await c.admin().rpc('attach_payment_link', { p_reference: intent.reference, p_link: link })
  if (error) throw mapPgError(error)
  return { checkout_url: link, reference: intent.reference }
})

// Buyer came back from checkout. We never trust the redirect: ask Flutterwave, then let the database decide.
R('POST', '/transactions/:id/verify-payment', async (c) => {
  const id = uuid(c.params.id, 'transaction')
  const ref = str(c.body.reference, 'reference', 5, 100)
  const { data: pi } = await c.db.from('payment_intents').select('reference,status').eq('reference', ref).eq('transaction_id', id).maybeSingle()
  if (!pi) throw new HttpError(404, 'Payment not found.')
  if (pi.status === 'verified') return { status: 'verified' }
  let v
  try { v = await verifyByReference(ref) } catch (e) { console.error('verify failed', (e as Error).message); throw new HttpError(502, 'Could not reach the payment provider. Try again shortly.') }
  if (!v || v.status !== 'successful' || v.tx_ref !== ref) return { status: v?.status ?? 'pending' }
  const { data, error } = await c.admin().rpc('record_verified_payment', { p_reference: ref, p_provider_ref: String(v.id), p_amount: v.amount, p_currency: v.currency, p_raw: v })
  if (error) throw mapPgError(error)
  return { status: data?.ok ? 'verified' : 'rejected', detail: data?.reason ?? null }
})

// ---------------------------------------------------------------- locations, disputes, reviews
R('POST', '/locations', async (c) => ({ id: await rpc(c, 'save_location', { p: c.body }) }))
R('POST', '/disputes', async (c) => ({ id: await rpc(c, 'open_dispute', {
  p_tx: uuid(c.body.transactionId ?? c.body.txId, 'transaction'), p_type: str(c.body.type, 'type', 3, 100), p_text: str(c.body.text, 'description', 10, 4000),
  p_refund: c.body.refund === true, p_evidence: strArray(c.body.evidence ?? c.body.evidenceIds, 'evidence'),
}) }))
R('POST', '/reviews', async (c) => ({ id: await rpc(c, 'submit_review', { p: c.body }) }))

// ---------------------------------------------------------------- identity and business verification (manual review unless a provider is connected)
R('POST', '/verification/submit', async (c) => {
  const pepper = Deno.env.get('VERIFICATION_HASH_PEPPER')
  if (!pepper) throw new HttpError(503, 'Verification is not configured yet.')
  const subject = oneOf(c.body.subject, 'subject', ['identity', 'business', 'agent'] as const)
  const a = c.admin()
  const rec: Record<string, unknown> = { user_id: c.uid, subject, status: 'under_review', provider: 'manual' }
  let nin = '', bvn = ''
  if (subject !== 'business') {
    nin = digits(c.body.nin, 'NIN', 11, 11)
    rec.nin_hash = await hmacHex(pepper, 'nin:' + nin); rec.nin_last4 = nin.slice(-4)
    if (subject === 'identity') { bvn = digits(c.body.bvn, 'BVN', 11, 11); rec.bvn_hash = await hmacHex(pepper, 'bvn:' + bvn); rec.bvn_last4 = bvn.slice(-4) }
  }
  const docs = Array.isArray(c.body.documents) ? c.body.documents.slice(0, 10) : []
  for (const d of docs) { if (typeof d?.path !== 'string' || !d.path.startsWith(c.uid + '/')) throw new HttpError(400, 'Document path is invalid.') }
  const { data: vr, error } = await a.from('verification_records').insert(rec).select('id').single()
  if (error) { if (error.code === '23505') throw new HttpError(409, 'This identity is already linked to an account.'); throw mapPgError(error) }
  if (subject === 'business') {
    const { error: be } = await a.from('business_verifications').insert({
      record_id: vr.id, user_id: c.uid, business_name: str(c.body.businessName, 'business name', 2, 200), registration_country: optStr(c.body.country, 'country', 2) ?? 'NG',
      registration_number: str(c.body.registrationNumber, 'registration number', 3, 50), business_address: optStr(c.body.address, 'address', 500), representative_name: optStr(c.body.representativeName, 'representative', 200),
    })
    if (be) throw mapPgError(be)
  }
  if (docs.length) await a.from('verification_documents').insert(docs.map((d: any) => ({ record_id: vr.id, owner_id: c.uid, doc_type: String(d.type ?? 'document').slice(0, 50), storage_path: d.path })))
  const provider = getVerificationProvider()
  if (provider) { /* call the adapter here and write identity_checks; raw NIN/BVN must never be logged or stored */ }
  await a.from('verification_events').insert({ record_id: vr.id, actor_id: c.uid, from_status: null, to_status: 'under_review', note: 'submitted' })
  if (subject !== 'business') await a.from('profiles').update({ verification_status: 'under_review' }).eq('id', c.uid).neq('verification_status', 'verified')
  return { id: vr.id, status: 'under_review' }
})

// ---------------------------------------------------------------- account
async function closeAccount(c: Ctx, status: 'deactivated' | 'deletion_requested') {
  const a = c.admin()
  const { count } = await a.from('transactions').select('id', { count: 'exact', head: true }).or(`buyer_id.eq.${c.uid},seller_id.eq.${c.uid}`).in('status', OPEN_TX)
  if (count) throw new HttpError(409, 'Finish or cancel your open transactions first.')
  const { error } = await a.from('profiles').update({ account_status: status }).eq('id', c.uid)
  if (error) throw mapPgError(error)
  return { ok: true, status }
}
R('POST', '/account/deactivate', (c) => closeAccount(c, 'deactivated'))
R('POST', '/account/delete-request', (c) => closeAccount(c, 'deletion_requested'))   // actual erasure follows your retention policy; financial records are kept

// ---------------------------------------------------------------- admin (permission checks live in the database functions)
const reason = (c: Ctx) => str(c.body.reason ?? c.body.note, 'reason', 5, 2000)
R('POST', '/admin/transactions/:id/freeze', async (c) => { await rpc(c, 'admin_set_hold', { p_tx: uuid(c.params.id, 'transaction'), p_hold: true, p_reason: reason(c) }); return { ok: true } })
R('POST', '/admin/transactions/:id/unfreeze', async (c) => { await rpc(c, 'admin_set_hold', { p_tx: uuid(c.params.id, 'transaction'), p_hold: false, p_reason: reason(c) }); return { ok: true } })
R('POST', '/admin/disputes/:id/investigate', async (c) => { await rpc(c, 'dispute_set_investigating', { p_id: uuid(c.params.id, 'dispute') }); return { ok: true } })
R('POST', '/admin/disputes/:id/resolve', (c) => rpc(c, 'resolve_dispute', {
  p_id: uuid(c.params.id, 'dispute'), p_outcome: oneOf(c.body.outcome, 'outcome', ['refund_buyer', 'release_to_seller', 'reject_dispute'] as const), p_note: reason(c),
}))
R('POST', '/admin/transactions/:id/refund', (c) => rpc(c, 'refund_escrow', { p_tx: uuid(c.params.id, 'transaction'), p_key: moneyKey(c, 'refund:' + c.params.id), p_note: reason(c) }))
R('POST', '/admin/transactions/:id/release', (c) => rpc(c, 'admin_release', { p_tx: uuid(c.params.id, 'transaction'), p_key: moneyKey(c, 'release:' + c.params.id), p_note: reason(c) }))
R('POST', '/admin/assignments/:id/release-agent-fee', (c) => rpc(c, 'admin_release_agent_fee', { p_asg: uuid(c.params.id, 'assignment'), p_key: moneyKey(c, 'agentfee:' + c.params.id), p_note: reason(c) }))
R('POST', '/admin/users/:id/verification', async (c) => { await rpc(c, 'admin_set_verification', { p_user: uuid(c.params.id, 'user'), p_status: oneOf(c.body.status, 'status', ['verified', 'rejected'] as const) }); return { ok: true } })
