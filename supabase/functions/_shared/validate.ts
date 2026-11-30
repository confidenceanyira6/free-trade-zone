import { HttpError } from './http.ts'

const bad = (m: string) => new HttpError(400, m)

export function uuid(v: unknown, name: string): string {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw bad(`${name} is invalid`)
  return v
}
export function str(v: unknown, name: string, min = 1, max = 2000): string {
  if (typeof v !== 'string') throw bad(`${name} is required`)
  const t = v.trim()
  if (t.length < min || t.length > max) throw bad(`${name} must be between ${min} and ${max} characters`)
  return t
}
export function optStr(v: unknown, name: string, max = 2000): string | null {
  if (v === undefined || v === null || v === '') return null
  return str(v, name, 1, max)
}
export function num(v: unknown, name: string, o: { min?: number; max?: number } = {}): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < (o.min ?? 0) || n > (o.max ?? 1e13)) throw bad(`${name} is invalid`)
  return n
}
export function oneOf<T extends string>(v: unknown, name: string, list: readonly T[]): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`)
  return v as T
}
export function digits(v: unknown, name: string, min: number, max: number): string {
  if (typeof v !== 'string' || !new RegExp(`^\\d{${min},${max}}$`).test(v.trim())) throw bad(`${name} must be ${min === max ? min : `${min}-${max}`} digits`)
  return v.trim()
}
export function strArray(v: unknown, name: string, max = 20): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || x.length > 500)) throw bad(`${name} is invalid`)
  return v as string[]
}
