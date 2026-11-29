-- Saage Free Trade Zone, migration 0004: policy hardening found while reading 0001.
-- NOT RUN. Apply after 0003.
--
-- 0001 gave buyers FOR ALL on buyer_agents and assignments. A buyer could therefore write status = 'accepted' and any
-- agent_id themselves (skipping the agent's consent), or set an assignment to 'Approved' (which releases the agent fee).
-- Chat could be edited or deleted after the fact, and location rows could be attached to someone else's transaction.
-- All writes now go through the SECURITY DEFINER functions in 0002/0003, which enforce the rules.

drop policy if exists buyer_agents_buyer on buyer_agents;
create policy buyer_agents_buyer on buyer_agents for select using (buyer_id = auth.uid());

drop policy if exists asg_buyer on assignments;
create policy asg_buyer on assignments for select using (buyer_id = auth.uid());

drop policy if exists loc_owner on party_locations;
create policy loc_owner on party_locations for select using (owner_id = auth.uid());

-- Chat history must not be editable: read and insert only, participants only.
drop policy if exists chat_participants on chat_messages;
drop policy if exists chat_read on chat_messages;
create policy chat_read on chat_messages for select using (can_use_chat(buyer_agent_id) or is_admin());
drop policy if exists chat_insert on chat_messages;
create policy chat_insert on chat_messages for insert to authenticated with check (
  sender_id = auth.uid() and can_use_chat(buyer_agent_id)
  and exists (select 1 from buyer_agents ba where ba.id = buyer_agent_id and ba.status = 'accepted'));

-- Defence in depth: browsers never write these tables directly, whatever a policy says.
do $$ declare t text; begin
  foreach t in array array['transactions','escrow_accounts','wallets','ledger_entries','buyer_agents','assignments','party_locations','fee_proposals',
                           'fee_agreements','disputes','reviews','idempotency_keys','deliveries','delivery_events','payment_intents','payment_records',
                           'payment_webhook_events','transaction_terms','transaction_agreements','transaction_events','refunds','inventory_reservations'] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
    end if;
  end loop;
end $$;

-- Anonymous callers get no RPC access; signed-in users get exactly the functions the API uses.
do $$ declare f text; begin
  foreach f in array array[
    'request_transaction(jsonb)','respond_transaction(uuid,text,jsonb)','cancel_transaction(uuid)','create_payment_intent(uuid,text)',
    'invite_agent(text,text,text)','accept_agent_invitation(text,boolean)','set_agent_active(uuid,boolean)','remove_agent(uuid)',
    'send_chat(uuid,text,text,text)','create_assignment(jsonb)','respond_assignment(uuid,text)','start_assignment(uuid)','submit_report(uuid,jsonb)',
    'decide_report(uuid,text,text)','inspection_decision(uuid,text,text)','get_locations(uuid)','visible_locations(uuid)','save_location(jsonb)',
    'dispatch(uuid,jsonb)','update_delivery(uuid,text,text[])','add_delivery_evidence(uuid,jsonb)','submit_review(jsonb)',
    'open_dispute(uuid,text,text,boolean,text[])','dispute_set_investigating(uuid)','resolve_dispute(uuid,text,text)','admin_set_hold(uuid,boolean,text)',
    'admin_release(uuid,text,text)','admin_release_agent_fee(uuid,text,text)','refund_escrow(uuid,text,text)','confirm_transaction(uuid,text,text)',
    'set_verification_outcome(uuid,text,text)','admin_set_verification(uuid,text)','propose_fee(uuid,numeric,text)','respond_fee(uuid,text,numeric)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
