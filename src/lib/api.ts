import { supabase } from './supabase'

/**
 * Integration points for the real backend (Supabase Edge Function `api`, see supabase/functions/api).
 * Set VITE_API_URL=https://<project-ref>.supabase.co/functions/v1/api
 *
 * Rules the backend enforces (the UI only mirrors them):
 *  - every financial action is idempotent: the Idempotency-Key header is a client-generated UUID
 *    and the server returns the original result on a retry instead of paying twice;
 *  - the browser can only REQUEST an action. Escrow balances, reservations, releases, refunds
 *    and ledger entries are calculated and written on the server, never sent from here;
 *  - precise locations are returned only to participants allowed to see them at that moment;
 *  - transaction IDs, assignment IDs and financial references are issued by the server.
 *
 * Until VITE_API_URL is set, every call returns BACKEND_NOT_CONNECTED and changes nothing.
 */
export const API_URL: string | undefined = (import.meta as any).env?.VITE_API_URL
export const backendConnected = !!API_URL

export type ApiResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; code: 'BACKEND_NOT_CONNECTED' | 'HTTP_ERROR' | 'NETWORK' | 'ESCROW_NOT_ENABLED'; message: string }

export const newKey = (): string =>
  globalThis.crypto && 'randomUUID' in globalThis.crypto ? (globalThis.crypto as any).randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, key?: string): Promise<ApiResult<T>> {
  if (!API_URL) return { ok: false, code: 'BACKEND_NOT_CONNECTED', message: 'Backend not connected yet. Nothing was changed on the server.' }
  try {
    const { data } = await supabase.auth.getSession()
    const res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}),
        ...(data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json: any = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, code: json.code === 'ESCROW_NOT_ENABLED' ? 'ESCROW_NOT_ENABLED' : 'HTTP_ERROR', message: json.message ?? `Request failed (${res.status})` }
    return { ok: true, data: json as T }
  } catch {
    return { ok: false, code: 'NETWORK', message: 'Network error. Please try again.' }
  }
}
const post = <T = unknown>(path: string, body: unknown, key: string = newKey()) => call<T>('POST', path, body, key)
const get = <T = unknown>(path: string) => call<T>('GET', path)

export const api = {
  // --- buyer's agents ---
  inviteAgent: (p: { channel: 'phone' | 'email' | 'link'; contact: string; name: string }) => post('/agents/invitations', p),
  acceptInvitation: (token: string, accept = true) => post(`/agents/invitations/${encodeURIComponent(token)}/accept`, { accept }),
  setAgentActive: (agentId: string, active: boolean) => post(`/agents/${agentId}/active`, { active }),
  removeAgent: (agentId: string) => post(`/agents/${agentId}/remove`, {}),

  // --- fee negotiation (private buyer<->agent chat) ---
  sendChat: (agentId: string, p: { kind: 'text' | 'image'; text: string; attachmentId?: string }) => post(`/agents/${agentId}/chat`, p),
  proposeFee: (agentId: string, amount: number, currency?: string) => post(`/agents/${agentId}/fee-proposals`, { amount, currency }),
  respondFee: (proposalId: string, action: 'accept' | 'reject' | 'counter', counterAmount?: number) => post(`/fee-proposals/${proposalId}/respond`, { action, counterAmount }),

  // --- assignments ---
  createAssignment: (p: unknown) => post('/assignments', p),
  respondAssignment: (id: string, action: 'accept' | 'decline') => post(`/assignments/${id}/respond`, { action }),
  startAssignment: (id: string) => post(`/assignments/${id}/start`, {}),
  submitReport: (id: string, p: unknown) => post(`/assignments/${id}/report`, p),
  decideReport: (id: string, action: 'approve' | 'reject' | 'reinspect' | 'clarify' | 'cancel', note?: string) => post(`/assignments/${id}/decision`, { action, note }),
  uploadDeliveryEvidence: (id: string, p: unknown) => post(`/assignments/${id}/delivery-evidence`, p),

  // --- transactions & escrow (all amounts are computed by the server) ---
  requestTransaction: (p: unknown) => post<{ id: string; ref: string }>('/transactions', p),
  respondTransaction: (txId: string, action: 'accept' | 'reject' | 'negotiate', terms?: unknown) => post(`/transactions/${txId}/respond`, { action, terms }),
  /** Returns a hosted checkout link. Fails with ESCROW_NOT_ENABLED until a licensed holding arrangement is confirmed. */
  fundEscrow: (txId: string) => post<{ checkout_url: string; reference: string }>(`/transactions/${txId}/fund`, {}),
  verifyPayment: (txId: string, reference: string) => post<{ status: string }>(`/transactions/${txId}/verify-payment`, { reference }),
  cancelTransaction: (txId: string) => post(`/transactions/${txId}/cancel`, {}),
  inspectionDecision: (txId: string, action: 'approve' | 'reject' | 'reinspect' | 'clarify', note?: string) => post(`/transactions/${txId}/inspection-decision`, { action, note }),
  dispatch: (txId: string, p: unknown) => post(`/transactions/${txId}/dispatch`, p),
  updateDelivery: (txId: string, status: string, evidenceIds?: string[]) => post(`/transactions/${txId}/delivery-status`, { status, evidenceIds }),
  confirm: (txId: string, as: 'buyer' | 'seller' | 'agent') => post(`/transactions/${txId}/confirm`, { as }),
  getLocations: (txId: string) => get(`/transactions/${txId}/locations`), // server returns only what the caller may see

  // --- locations, disputes, reviews ---
  saveLocation: (p: unknown) => post('/locations', p),
  openDispute: (p: unknown) => post('/disputes', p),
  submitReview: (p: unknown) => post('/reviews', p),

  // --- verification and account ---
  submitVerification: (p: { subject: 'identity' | 'business' | 'agent'; nin?: string; bvn?: string; businessName?: string; registrationNumber?: string; country?: string; address?: string; representativeName?: string; documents?: { type: string; path: string }[] }) => post('/verification/submit', p),
  deactivateAccount: () => post('/account/deactivate', {}),
  requestAccountDeletion: () => post('/account/delete-request', {}),

  // --- admin (permissions checked inside the database functions) ---
  admin: {
    freezeTransaction: (txId: string, reason: string) => post(`/admin/transactions/${txId}/freeze`, { reason }),
    unfreezeTransaction: (txId: string, reason: string) => post(`/admin/transactions/${txId}/unfreeze`, { reason }),
    investigateDispute: (id: string) => post(`/admin/disputes/${id}/investigate`, {}),
    resolveDispute: (id: string, outcome: 'refund_buyer' | 'release_to_seller' | 'reject_dispute', note: string) => post(`/admin/disputes/${id}/resolve`, { outcome, note }),
    authorizeRefund: (txId: string, note: string) => post(`/admin/transactions/${txId}/refund`, { note }),
    authorizeRelease: (txId: string, note: string) => post(`/admin/transactions/${txId}/release`, { note }),
    authorizeAgentFee: (assignmentId: string, note: string) => post(`/admin/assignments/${assignmentId}/release-agent-fee`, { note }),
    setVerification: (userId: string, status: 'verified' | 'rejected') => post(`/admin/users/${userId}/verification`, { status }),
  },
}
