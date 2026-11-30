import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'
import { backendConnected } from './api'
import { DEMO_PRODUCTS, DemoProduct } from './demo'

/**
 * Live data layer. When VITE_API_URL is set the marketplace reads the real `marketplace_products` view (public, no private
 * coordinates, server-side filtering and pagination). When it is not set the existing sample data is used, so nothing breaks.
 */
export type LiveProduct = DemoProduct & { currency: string; sellerId?: string; sellerTier?: string; image?: string; description?: string; live: boolean }

export function money(n: number, currency = 'NGN'): string {
  try {
    return new Intl.NumberFormat(currency === 'NGN' ? 'en-NG' : 'en', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n)
  } catch {
    return `${currency} ${Number(n).toLocaleString()}`
  }
}

const imageUrl = (paths?: string[] | null) => (paths && paths[0] ? supabase.storage.from('product-images').getPublicUrl(paths[0]).data.publicUrl : undefined)

function fromRow(r: any): LiveProduct {
  const min = Number(r.min_qty)
  return {
    id: r.id, name: r.name, kind: r.kind, bulk: `${min.toLocaleString()} ${r.unit}+`, unit: r.unit, price: Number(r.price), minQty: min,
    stock: Number(r.available_qty), step: Number(r.step_qty), seller: r.seller_name ?? 'Supplier', origin: r.origin_country ?? '', active: true,
    currency: r.currency, sellerId: r.seller_id, sellerTier: r.seller_tier, image: imageUrl(r.image_paths), description: r.description ?? undefined, live: true,
  }
}
const fromDemo = (p: DemoProduct): LiveProduct => ({ ...p, currency: 'NGN', live: false })

const PAGE = 20
const clean = (s: string) => s.replace(/[%_,()\\]/g, ' ').trim()

export function useProducts(q: string, kind: string) {
  const [rows, setRows] = useState<LiveProduct[]>([])
  const [loading, setLoading] = useState(backendConnected)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [more, setMore] = useState(false)
  const [term, setTerm] = useState(q)

  useEffect(() => { const t = setTimeout(() => setTerm(q), 300); return () => clearTimeout(t) }, [q])
  useEffect(() => { setPage(0) }, [term, kind])

  useEffect(() => {
    if (!backendConnected) return
    let cancelled = false
    setLoading(true); setError(null)
    let query = supabase.from('marketplace_products').select('*').order('created_at', { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1)
    if (kind) query = query.eq('kind', kind)
    if (clean(term)) query = query.ilike('name', `%${clean(term)}%`)
    query.then(({ data, error: e }) => {
      if (cancelled) return
      setLoading(false)
      if (e) { setError('Could not load products. Please try again.'); return }
      const next = (data ?? []).map(fromRow)
      setRows((prev) => (page === 0 ? next : [...prev, ...next]))
      setMore(next.length === PAGE)
    })
    return () => { cancelled = true }
  }, [term, kind, page])

  const loadMore = useCallback(() => setPage((p) => p + 1), [])

  if (!backendConnected) {
    const t = q.trim().toLowerCase()
    return { rows: DEMO_PRODUCTS.filter((p) => (!kind || p.kind === kind) && (!t || p.name.toLowerCase().includes(t))).map(fromDemo), loading: false, error: null as string | null, more: false, loadMore }
  }
  return { rows, loading, error, more, loadMore }
}

export function useProduct(id: string | undefined) {
  const [p, setP] = useState<LiveProduct | null | undefined>(backendConnected ? undefined : id ? (DEMO_PRODUCTS.find((x) => x.id === id) ? fromDemo(DEMO_PRODUCTS.find((x) => x.id === id)!) : null) : null)
  const [rating, setRating] = useState<{ avg: number; n: number } | null>(null)
  useEffect(() => {
    if (!backendConnected || !id) return
    let cancelled = false
    supabase.from('marketplace_products').select('*').eq('id', id).maybeSingle().then(async ({ data }) => {
      if (cancelled) return
      if (!data) { setP(null); return }
      setP(fromRow(data))
      const r = await supabase.from('profile_ratings').select('avg_stars,reviews').eq('target_id', data.seller_id).maybeSingle()
      if (!cancelled && r.data) setRating({ avg: Number(r.data.avg_stars), n: Number(r.data.reviews) })
    })
    return () => { cancelled = true }
  }, [id])
  return { product: p, rating }
}
