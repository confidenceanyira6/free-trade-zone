// NIN / BVN / CAC verification provider adapter.
// No provider endpoints are invented here. To connect a provider, implement this interface in a new file, return it from
// getVerificationProvider(), and set VERIFICATION_PROVIDER. Until then every submission goes to under_review and a
// verification officer decides it in the admin console (manual review).
export type IdentityResult = { match: boolean; providerReference: string }
export interface VerificationProvider {
  name: string
  verifyIdentity(i: { nin?: string; bvn?: string; fullName: string }): Promise<IdentityResult>
  verifyBusiness(i: { registrationNumber: string; country: string; businessName: string }): Promise<IdentityResult>
}

export function getVerificationProvider(): VerificationProvider | null {
  return null
}

export async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
