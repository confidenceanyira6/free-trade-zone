-- Backend test script for STAGING. Paste into the Supabase SQL editor. Everything runs inside one transaction and is rolled back.
-- NOT RUN yet (my database connection failed). A passing run prints 'ALL TESTS PASSED'; any failure aborts with the test name.
-- Covers your tests 3-13, 15-24 at the database level. Not covered: the provider KYC call (1, 2) and agent delivery evidence (14).
begin;

create or replace function test_as(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function test_reset() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function expect_fail(q text, label text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'TEST FAILED (should have been refused): %', label;
end $$;

do $$
declare
  b uuid := '00000000-0000-0000-0000-0000000000b1'; s uuid := '00000000-0000-0000-0000-0000000000c1'; a uuid := '00000000-0000-0000-0000-0000000000a1';
  adm uuid := '00000000-0000-0000-0000-0000000000d1'; x uuid := '00000000-0000-0000-0000-0000000000e1'; u2 uuid := '00000000-0000-0000-0000-0000000000f1';
  s2 uuid := '00000000-0000-0000-0000-0000000000f2'; adm_try uuid := '00000000-0000-0000-0000-0000000000f3';
  prod uuid; prod2 uuid; r jsonb; txid uuid; tx2 uuid; ba uuid; tok text; fp uuid; fp2 uuid; asg uuid; pay jsonb; ref text; w numeric; n int; dsp uuid;
begin
  insert into auth.users(id, aud, role, email, raw_user_meta_data) values
    (b, 'authenticated', 'authenticated', 'buyer@test.local', '{"saage_role":"buyer","full_name":"Buyer T"}'),
    (s, 'authenticated', 'authenticated', 'seller@test.local', '{"saage_role":"seller","business_name":"Seller Co"}'),
    (a, 'authenticated', 'authenticated', 'agent@test.local', '{"saage_role":"agent","full_name":"Agent T"}'),
    (adm, 'authenticated', 'authenticated', 'admin@test.local', '{"saage_role":"buyer"}'),
    (x, 'authenticated', 'authenticated', 'stranger@test.local', '{"saage_role":"buyer"}'),
    (u2, 'authenticated', 'authenticated', 'unverified@test.local', '{"saage_role":"buyer"}'),
    (s2, 'authenticated', 'authenticated', 'small@test.local', '{"saage_role":"seller"}'),
    (adm_try, 'authenticated', 'authenticated', 'sneaky@test.local', '{"saage_role":"admin"}');
  insert into admin_users(user_id, admin_role) values (adm, 'super_admin');
  -- stand-in for an approved identity check; real verification goes through verification_records + a verification officer
  update profiles set verification_status = 'verified', verification_tier = 'full' where id in (b, s, a, x);
  update profiles set verification_status = 'verified', verification_tier = 'partial' where id = s2;
  update platform_settings set value = 'true' where key = 'escrow_enabled';

  -- TEST 23: nobody can become admin, by signup metadata or by editing their profile
  assert (select role from profiles where id = adm_try) = 'buyer', 'TEST 23: signup metadata made an admin';
  perform test_as(b);
  perform expect_fail(format('update profiles set role = %L where id = %L', 'admin', b), 'TEST 23: user changed own role');
  perform expect_fail(format('update profiles set verification_status = %L where id = %L', 'verified', b), 'TEST 23: user changed own verification');
  perform expect_fail(format('insert into admin_users(user_id, admin_role) values (%L, %L)', b, 'super_admin'), 'TEST 23: user inserted into admin_users');
  perform expect_fail(format('update wallets set available = 999999 where user_id = %L', b), 'wallet edited by client');
  perform test_reset();

  -- seller lists 500 m3 of timber (listing needs a verified identity)
  perform test_as(s);
  insert into products(seller_id, kind, name, unit, price, stock_qty, min_qty, status) values (s, 'timber', 'Teak (test)', 'm3', 50000, 500, 10, 'active') returning id into prod;
  perform test_reset();

  -- TEST 24: an unverified buyer cannot start a purchase
  perform test_as(u2);
  perform expect_fail(format('select request_transaction(%L::jsonb)', json_build_object('productId', prod, 'quantity', 10)::text), 'TEST 24: unverified buyer started a purchase');
  perform test_reset();

  -- TEST 3: a partially verified small seller is capped (placeholder limit 5,000,000 per transaction)
  perform test_as(s2);
  insert into products(seller_id, kind, name, unit, price, stock_qty, min_qty, status) values (s2, 'oil', 'Oil (test)', 'L', 6000000, 5, 1, 'active') returning id into prod2;
  perform test_reset();
  perform test_as(b);
  perform expect_fail(format('select request_transaction(%L::jsonb)', json_build_object('productId', prod2, 'quantity', 1)::text), 'TEST 3: partial seller exceeded limit');

  -- TESTS 4-6: invite, accept, negotiate 70,000 -> 50,000
  r := invite_agent('email', 'agent@test.local', 'Agent T'); ba := (r->>'id')::uuid; tok := r->>'token';
  perform test_reset(); perform test_as(a);
  perform accept_agent_invitation(tok, true);
  fp := propose_fee(ba, 70000, 'NGN');
  perform test_reset(); perform test_as(b);
  r := respond_fee(fp, 'counter', 50000); fp2 := (r->>'new_proposal')::uuid;
  perform test_reset(); perform test_as(a);
  perform respond_fee(fp2, 'accept');
  perform test_reset();
  assert (select amount from fee_agreements where proposal_id = fp2) = 50000, 'TEST 6: agreed fee is not 50,000';
  perform expect_fail(format('update fee_agreements set amount = 90000 where proposal_id = %L', fp2), 'TEST 6: accepted fee was editable');

  -- TEST 10/11: request 100 m3 (5,000,000 goods) + 100,000 delivery + 50,000 agent fee, seller accepts, buyer pays
  perform test_as(b);
  r := request_transaction(json_build_object('productId', prod, 'quantity', 100, 'deliveryAllocation', 100000,
        'feeAgreementId', (select id from fee_agreements where proposal_id = fp2), 'destinationPrecise', 'Warehouse 4, Apapa Port Road', 'destinationApprox', 'Apapa, Lagos')::jsonb);
  txid := (r->>'id')::uuid;
  perform test_reset(); perform test_as(s);
  perform respond_transaction(txid, 'accept', null);
  assert (select reserved_qty from products where id = prod) = 100, 'inventory not reserved';
  perform test_reset(); perform test_as(b);
  pay := create_payment_intent(txid, 'k-pay-1'); ref := pay->>'reference';
  assert (pay->>'amount')::numeric = 5150000, 'TEST 11: payment amount is not 5,150,000';
  perform test_reset();

  -- TEST 20: a stranger sees nothing and cannot pay for someone else
  perform test_as(x);
  assert (select count(*) from transactions where id = txid) = 0, 'TEST 20: stranger can read a transaction';
  assert (select count(*) from get_locations(txid)) = 0, 'TEST 20: stranger can read locations';
  perform expect_fail(format('select create_payment_intent(%L, %L)', txid, 'k-x'), 'TEST 20: stranger created a payment');
  perform test_reset();

  -- TESTS 12 and 21: provider-verified payment funds escrow once; a replayed webhook does nothing
  r := record_verified_payment(ref, 'flw-1', 5150000, 'NGN', '{}'::jsonb);
  assert (r->>'ok')::boolean, 'payment was not recorded';
  r := record_verified_payment(ref, 'flw-1', 5150000, 'NGN', '{}'::jsonb);
  assert (r->>'duplicate')::boolean, 'TEST 21: duplicate payment was processed again';
  assert (select count(*) from ledger_entries where transaction_id = txid and ref like '%-FUND') = 1, 'TEST 21: funded twice';
  assert (select goods_reserved from escrow_accounts where transaction_id = txid) = 5000000, 'TEST 12: goods allocation';
  assert (select delivery_reserved from escrow_accounts where transaction_id = txid) = 100000, 'TEST 12: delivery allocation';
  assert (select agent_reserved from escrow_accounts where transaction_id = txid) = 50000, 'TEST 12: agent allocation';

  -- location privacy: before inspection approval the seller only sees the approximate destination
  perform test_as(s);
  assert (select location from get_locations(txid) where kind = 'delivery') = 'Apapa, Lagos', 'seller saw the precise destination too early';
  perform test_reset(); perform test_as(b);
  assert (select location from get_locations(txid) where kind = 'delivery') = 'Warehouse 4, Apapa Port Road', 'owner cannot see own location';
  perform test_reset();

  -- TESTS 7-9: assignment, report, approval. The seller cannot dispatch until the inspection is approved.
  perform test_as(b);
  r := create_assignment(json_build_object('agentId', ba, 'transactionId', txid, 'kind', 'Inspect goods', 'desc', 'Inspect timber quality and quantity', 'seller', 'Seller Co', 'goods', 'Teak 100 m3', 'location', 'Ikorodu, Lagos')::jsonb);
  asg := (r->>'id')::uuid;
  perform test_reset(); perform test_as(a);
  perform respond_assignment(asg, 'accept'); perform start_assignment(asg);
  perform submit_report(asg, json_build_object('recommendation', 'approve', 'goodsExist', true, 'photos', json_build_array(asg::text || '/p1.jpg'), 'videos', '[]'::json, 'docs', '[]'::json)::jsonb);
  perform test_reset(); perform test_as(s);
  perform expect_fail(format('select dispatch(%L, %L::jsonb)', txid, '{"method":"truck"}'), 'seller dispatched before inspection approval');
  perform test_reset(); perform test_as(b);
  perform decide_report(asg, 'approve', null);
  perform test_reset();
  assert (select available from wallets where user_id = a) = 50000, 'TEST 17: agent did not receive 50,000';

  -- TESTS 13, 15, 16: dispatch, arrival, double confirmation releases funds once
  perform test_as(s);
  perform dispatch(txid, '{"method":"truck","carrier":"Test Haulage","driverName":"D"}'::jsonb);
  perform update_delivery(txid, 'In Transit', '{}'); perform update_delivery(txid, 'Arrived at Destination', '{}');
  perform test_reset(); perform test_as(b);
  perform confirm_transaction(txid, 'buyer', 'c-b-1');
  assert (select status from transactions where id = txid) <> 'completed', 'released after only one confirmation';
  perform test_reset(); perform test_as(s);
  perform confirm_transaction(txid, 'seller', 'c-s-1');
  perform test_reset();
  assert (select status from transactions where id = txid) = 'completed', 'not completed after both confirmations';
  assert (select available from wallets where user_id = s) = 4972500, 'TEST 16: seller net is not 5,100,000 less 2.5%';
  assert (select available from wallets where user_id = a) = 50000, 'agent paid twice';
  perform expect_fail(format('select release_escrow(%L, %L)', txid, 'again-1'), 'escrow released a second time');
  assert (select stock_qty from products where id = prod) = 400 and (select reserved_qty from products where id = prod) = 0, 'inventory not committed';

  -- TESTS 18, 19, 22: second trade, delivery fails, dispute freezes funds, admin refunds, agent keeps the approved inspection fee
  perform test_as(a); fp := propose_fee(ba, 50000, 'NGN');
  perform test_reset(); perform test_as(b); perform respond_fee(fp, 'accept');
  r := request_transaction(json_build_object('productId', prod, 'quantity', 100, 'deliveryAllocation', 100000,
        'feeAgreementId', (select id from fee_agreements where proposal_id = fp))::jsonb);
  tx2 := (r->>'id')::uuid;
  perform test_reset(); perform test_as(s); perform respond_transaction(tx2, 'accept', null);
  perform test_reset(); perform test_as(b); pay := create_payment_intent(tx2, 'k-pay-2'); perform test_reset();
  perform record_verified_payment(pay->>'reference', 'flw-2', 5150000, 'NGN', '{}'::jsonb);
  perform test_as(b);
  r := create_assignment(json_build_object('agentId', ba, 'transactionId', tx2, 'kind', 'Inspect', 'desc', 'Inspect timber again', 'seller', 'Seller Co', 'goods', 'Teak', 'location', 'Ikorodu')::jsonb);
  asg := (r->>'id')::uuid;
  perform test_reset(); perform test_as(a);
  perform respond_assignment(asg, 'accept'); perform start_assignment(asg);
  perform submit_report(asg, json_build_object('recommendation', 'approve', 'photos', '[]'::json, 'videos', '[]'::json, 'docs', '[]'::json)::jsonb);
  perform test_reset(); perform test_as(b); perform decide_report(asg, 'approve', null);
  perform test_reset(); perform test_as(s);
  perform dispatch(tx2, '{"method":"truck"}'::jsonb); perform update_delivery(tx2, 'Failed', '{}');
  perform test_reset(); perform test_as(b);
  dsp := open_dispute(tx2, 'Delivery failure', 'The goods never arrived at the site.', true, '{}');
  perform test_reset();
  assert (select hold from transactions where id = tx2), 'TEST 18: dispute did not freeze the transaction';
  assert (select status from transactions where id = tx2) <> 'refunded', 'dispute refunded automatically';
  perform test_as(adm);
  perform expect_fail(format('select refund_escrow(%L, %L, %L)', tx2, 'r-early', 'too early'), 'refund before dispute resolution');
  perform resolve_dispute(dsp, 'refund_buyer', 'Delivery failed; evidence reviewed');
  perform refund_escrow(tx2, 'r-1', 'Delivery failed');
  perform test_reset();
  assert (select status from transactions where id = tx2) = 'refunded', 'TEST 19: not refunded';
  assert (select available from wallets where user_id = b) = 5100000, 'TEST 19: buyer refund is not goods + delivery';
  assert (select available from wallets where user_id = a) = 100000, 'TEST 22: agent lost the approved inspection fee';
  assert (select reserved_qty from products where id = prod) = 0 and (select stock_qty from products where id = prod) = 400, 'refunded inventory not released';

  raise notice 'ALL TESTS PASSED';
end $$;

rollback;
