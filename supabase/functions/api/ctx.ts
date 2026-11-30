import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { HttpError, mapPgError } from '../_shared/http.ts'

export type Ctx = {
  req: Request
  params: Record<string, string>
  body: any
  uid: string
  keyHeader: string | null
  db: SupabaseClient            // acts as the user
  admin: () => SupabaseClient   // service role, use sparingly
}

export async function rpc<T = any>(c: Ctx, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await c.db.rpc(fn, args)
  if (error) throw mapPgError(error)
  return data as T
}

/** Money actions must carry an Idempotency-Key. The key is namespaced per user so nobody can collide with another user's key. */
export function moneyKey(c: Ctx, scope: string): string {
  if (!c.keyHeader || c.keyHeader.length < 8 || c.keyHeader.length > 100) throw new HttpError(400, 'Idempotency-Key header is required for this action.')
  return `${c.uid}:${scope}:${c.keyHeader}`
}
