// Escrow gate.
// A collection account (Flutterwave checkout) is NOT escrow. Buyer funds held for days or weeks until delivery is
// confirmed may need a licensed escrow / trust / safeguarding arrangement in each country you serve. Until you have that in
// writing, funding stays OFF. Two independent switches must both be on:
//   1. platform_settings.escrow_enabled = true   (database, checked inside create_payment_intent and fund_escrow)
//   2. ESCROW_PROVIDER_CONFIRMED=true            (function secret, checked here)
export function escrowFundingAllowed(): { ok: true } | { ok: false; reason: string } {
  if (Deno.env.get('ESCROW_PROVIDER_CONFIRMED') !== 'true') {
    return { ok: false, reason: 'No licensed escrow or safeguarded-funds provider has been confirmed for this platform. Funding is disabled.' }
  }
  return { ok: true }
}
