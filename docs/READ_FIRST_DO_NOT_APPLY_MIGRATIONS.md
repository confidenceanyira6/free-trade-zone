# Read first: do NOT apply migrations 0001-0004 to project pzwuarejywtnkyereufc

Inspected on 2026-12-01. The live project already contains a different, working B2B marketplace schema (45 tables, 37 functions, RLS on every table, 0 rows of data):
companies, products (company_id, available_quantity, category_id), orders, quotations, rfqs, rfq_responses, payments, refunds, shipments, freight_quotes,
customs_documents, disputes (order_id), reviews (company ratings), notifications, platform_settings, exchange_rates, product_categories, admin_users,
conversations/messages, plus an existing `on_auth_user_created` trigger and storage buckets.

Migrations 0001-0004 were written for a different model (profiles.role, transactions, buyer_agents, assignments, escrow_accounts) and use the same names as
existing tables with different columns (profiles, products, disputes, reviews, refunds, notifications, platform_settings, exchange_rates, product_categories,
admin_users). Applying them would fail partway or replace the existing signup trigger. Nothing from this repo has been applied to the database.

Next step (needs the owner's decision): keep the existing schema as the core (companies, orders, quotations, RFQs, payments, shipments) and add only the Saage-specific
layer on top: buyer-owned agents, agent fee agreements, assignments and inspection reports, location privacy, and escrow allocations linked to `orders`.
The Edge Functions, tests and frontend client in this repo will then be adapted to those tables. See docs/BACKEND_STATUS.md for the rules the new layer must keep.
