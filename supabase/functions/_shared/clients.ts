import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2'

const url = () => Deno.env.get('SUPABASE_URL')!

/** Acts as the signed-in user: auth.uid() and RLS apply inside the database. */
export function userClient(req: Request): SupabaseClient {
  return createClient(url(), Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/** Service role. Server only. Used for provider callbacks, rate limits and KYC writes, never for user-driven money changes. */
export function serviceClient(): SupabaseClient {
  return createClient(url(), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } })
}
