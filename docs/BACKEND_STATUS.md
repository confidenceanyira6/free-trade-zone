# Saage backend: status, deployment and API

Branch: `backend/phase-1-security-foundation`. Project: `pzwuarejywtnkyereufc` (free trade zone).

**Honest status: everything below is WRITTEN. Nothing is TESTED or DEPLOYED.** My Supabase tools could list projects and Edge Functions (none exist yet) but every SQL call failed with `password authentication failed for user "postgres"`, so I could not inspect your live tables, apply migrations, or run the tests. Fix: Supabase dashboard > Project Settings > Database > reset the database password, then reconnect the Supabase connector. After that I can run `supabase/preflight.sql`, apply the migrations to a branch database, and run `supabase/tests/flow.sql`.

## What is in the repo
| Path | What |
|---|---|
| `supabase/preflight.sql` | Read-only: lists existing tables, columns, policies, functions, buckets. Run first. |
| `migrations/0002_security_foundation.sql` | Profile lockdown, signup trigger (matches the frontend's `saage_role` metadata), `companies`, admin roles/permissions/audit log, verification tables and limits, currencies, immutable agent-fee agreements |
| `migrations/0003_marketplace_flow_payments.sql` | Products and inventory reservation, negotiation and immutable agreements, payments (provider-verified only), assignments, deliveries, location privacy with access log, disputes, refunds, reviews, storage buckets and policies, realtime |
| `migrations/0004_policy_hardening.sql` | Closes holes in the 0001 draft (see below), revokes direct table writes, grants RPCs to signed-in users only |
| `functions/api` | One router, small handlers (`routes.ts`). Every route calls a database function with the caller's JWT |
| `functions/payment-webhook` | Flutterwave webhook: signature check, dedupe, re-verify with Flutterwave, then database |
| `functions/_shared` | http, clients, validation, Flutterwave adapter, escrow gate, verification adapter |
| `supabase/tests/flow.sql` | Rolled-back SQL test of the money, security and flow rules |
| `src/lib/api.ts`, `src/lib/live.ts` | Frontend client and live data layer |

## Problems found in your 0001 draft (fixed in 0002-0004)
1. `profiles` had no RLS: anyone could make themselves admin.
2. Buyers had `FOR ALL` on `buyer_agents`: a buyer could force-accept any agent. Buyers had `FOR ALL` on `assignments`: a buyer could set `Approved` and trigger the agent payout. Chat and locations were also writable. Now read-only to clients.
3. `refund_escrow` could pay the agent twice (after `release_agent_fee` had already paid). Fixed.
4. `fund_escrow` never compared the amount the provider collected with the total. Now it needs a provider-verified payment for the exact total.
5. `post_ledger` / `credit_wallet` were callable by clients. Revoked.
6. Seller could not see the delivery destination when inspection was optional. Fixed in `visible_locations`.
7. Opening a dispute worked on any status. Now only on funded, incomplete transactions.

## Escrow: not enabled, on purpose
Flutterwave checkout collects payments. I did not find or assume a Flutterwave product that holds buyer funds until delivery, and holding funds for a marketplace may need a licence in each country. Funding is blocked by two switches that must both be turned on: `platform_settings.escrow_enabled` (database) and the `ESCROW_PROVIDER_CONFIRMED` secret. The wallets/ledger are an internal accounting record, not protected customer money. Get written confirmation from your provider and legal advice first.

## Deploy (staging first)
1. Reset the DB password (above). Run `supabase/preflight.sql` and compare with the migrations.
2. `supabase link --project-ref pzwuarejywtnkyereufc`, then `supabase db push` (or apply 0002, 0003, 0004 in order).
3. Run `supabase/tests/flow.sql` in the SQL editor. It must end with `ALL TESTS PASSED`. Fix anything that fails before continuing.
4. Create the first admin in the SQL editor: `insert into admin_users(user_id, admin_role) values ('<auth user id>', 'super_admin');`
5. Secrets: `supabase secrets set FLW_SECRET_KEY=... FLW_WEBHOOK_HASH=... APP_URL=https://your-app ALLOWED_ORIGINS=https://your-app VERIFICATION_HASH_PEPPER=<long random>`
6. `supabase functions deploy api` and `supabase functions deploy payment-webhook`.
7. In Flutterwave set the webhook URL to `https://pzwuarejywtnkyereufc.supabase.co/functions/v1/payment-webhook` and the secret hash to your `FLW_WEBHOOK_HASH`.
8. Frontend: set `VITE_API_URL=https://pzwuarejywtnkyereufc.supabase.co/functions/v1/api`.
9. Set real values in `verification_limits` and `platform_settings` (`platform_fee_pct`).

## API (all POST unless noted; all need a signed-in user; money actions need an `Idempotency-Key` header)
| Route | Does |
|---|---|
| `/agents/invitations`, `/agents/invitations/:token/accept` | Buyer invites; agent accepts |
| `/agents/:id/active`, `/remove`, `/chat`, `/fee-proposals` | Manage agent, chat, propose fee |
| `/fee-proposals/:id/respond` | accept / reject / counter (only the other party). Accept creates an immutable agreement |
| `/assignments` + `/:id/respond`, `/start`, `/report`, `/decision`, `/delivery-evidence` | Assignment lifecycle. Approving a report releases the agent fee once |
| `/transactions` + `/:id/respond`, `/cancel`, `/inspection-decision`, `/dispatch`, `/delivery-status`, `/confirm` | Transaction state machine, enforced in SQL |
| `/transactions/:id/fund`, `/verify-payment` | Hosted checkout (disabled until escrow is enabled) and server-side verification |
| GET `/transactions/:id/locations` | Only what the caller may see now; logged |
| `/locations`, `/disputes`, `/reviews` | Save location, open dispute (hold only), review |
| `/verification/submit` | Stores hashes only; goes to manual review (no KYC provider is connected) |
| `/account/deactivate`, `/account/delete-request` | Refused while transactions are open |
| `/admin/...` freeze, unfreeze, investigate, resolve, refund, release, release-agent-fee, verification | Permission checked in the database, every action audited |

Sign-up, login, logout, password reset, email verification and sessions use Supabase Auth directly. Phone verification needs an SMS provider configured in Supabase Auth.

## Frontend wiring
Done: `api.ts` (all routes), Marketplace and ProductDetail read real products and send a real transaction request when `VITE_API_URL` is set (sample data otherwise). **Not yet wired** (still sample or on-device data): Transactions, Escrow, Agents and chat, Assignments, Trust (notifications, disputes, reviews, locations), Wallet, Admin, Account/Verification, SellerPages (listing create/edit). Each needs its list reads swapped to the views and RLS-protected tables (`buyer_agents`, `agent_stats`, `agent_tasks`, `transactions`, `escrow_accounts`, `notifications`, `disputes`, `reviews`) and its buttons already point at `api.*`. I did not edit those pages because I could not typecheck or run them.

## Checklist against your brief
| Item | State |
|---|---|
| Auth, roles, profiles, admin roles, audit log | Written |
| Verification tables, hashing, limits, partial tier for small sellers | Written. No KYC provider connected (manual review) |
| Buyer-owned agents, fee negotiation, assignments, reports | Written |
| Products, units, inventory reservation | Written |
| Transaction negotiation, immutable agreement | Written |
| Locations privacy and access log | Written |
| Payments: init, verify, webhook, dedupe, idempotency | Written, needs Flutterwave credentials. Escrow disabled |
| Delivery, double confirmation, release | Written |
| Disputes, refunds (full), agent fee preserved | Written |
| Reviews | Written (no responses or reports yet) |
| Storage buckets and policies, realtime | Written |
| **Not built** | RFQ tables; buyer-seller messaging beyond terms negotiation; withdrawals and bank payouts; partial refunds; exchange-rate conversion and customs documents (tables for currencies and rates exist); multiple agents' fees on one transaction; agent availability and service-area tables; device/session tables; push notifications; notification preferences; commission reports; standalone (pre-purchase) inspection payment; review responses and reports |

## Tests (`supabase/tests/flow.sql`)
Covers your tests 3 to 13 and 15 to 24 at database level (role escalation, unverified buyer, seller limits, fee 70,000 to 50,000, funding 5,150,000 split 5,000,000 / 100,000 / 50,000, duplicate payment, stranger access, location privacy, inspection gate, double confirmation, seller net 4,972,500 at 2.5%, no second release, failed delivery dispute, admin refund, agent keeps 50,000). Not covered: provider KYC (1, 2), agent delivery evidence upload (14), Edge Function code, the webhook signature path, and the frontend. Never run.
