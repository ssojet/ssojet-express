import { chunkValue, joinChunks } from '@ssojet/server-js'
import type { CookieOptions, Request, Response } from 'express'

export const SESSION_COOKIE = '__ssojet_session'
export const TX_COOKIE = '__ssojet_tx'
const TX_MAX_AGE_SEC = 600
const CHUNK_RE = /^__ssojet_session\.(\d+)$/

/** Parses the request Cookie header. First occurrence of a name wins. Never throws. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const name = part.slice(0, eq).trim()
    if (!name || name in out) continue
    let value = part.slice(eq + 1).trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1)
    }
    try {
      out[name] = decodeURIComponent(value)
    } catch {
      out[name] = value
    }
  }
  return out
}

function cookiesOf(req: Request): Record<string, string> {
  return parseCookies(req.headers.cookie)
}

function base(secure: boolean): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', path: '/', secure }
}

function clearOptions(secure: boolean): CookieOptions {
  return base(secure)
}

/** Indices of chunk cookies the browser actually sent. Only those are ever cleared. */
function presentChunkIndices(cookies: Record<string, string>): number[] {
  const out: number[] = []
  for (const name of Object.keys(cookies)) {
    const m = CHUNK_RE.exec(name)
    if (m?.[1] !== undefined) out.push(Number(m[1]))
  }
  return out
}

export function writeSessionCookie(
  req: Request,
  res: Response,
  sealed: string,
  opts: { secure: boolean; ttlSec: number },
): void {
  const cookies = cookiesOf(req)
  const chunks = chunkValue(sealed)
  const present = presentChunkIndices(cookies)
  const maxAge = opts.ttlSec * 1000 // Express takes milliseconds.

  if (chunks.length === 1) {
    res.cookie(SESSION_COOKIE, chunks[0] as string, { ...base(opts.secure), maxAge })
    for (const i of present) res.clearCookie(`${SESSION_COOKIE}.${i}`, clearOptions(opts.secure))
    return
  }

  if (cookies[SESSION_COOKIE] !== undefined) {
    res.clearCookie(SESSION_COOKIE, clearOptions(opts.secure))
  }
  chunks.forEach((chunk, i) => {
    res.cookie(`${SESSION_COOKIE}.${i}`, chunk, { ...base(opts.secure), maxAge })
  })
  for (const i of present) {
    if (i >= chunks.length) res.clearCookie(`${SESSION_COOKIE}.${i}`, clearOptions(opts.secure))
  }
}

export function readSessionCookie(req: Request): string | undefined {
  const cookies = cookiesOf(req)
  const solo = cookies[SESSION_COOKIE]
  if (solo !== undefined) return solo
  const chunks: string[] = []
  for (let i = 0; ; i++) {
    const part = cookies[`${SESSION_COOKIE}.${i}`]
    if (part === undefined) break
    chunks.push(part)
  }
  return chunks.length > 0 ? joinChunks(chunks) : undefined
}

export function clearSessionCookie(req: Request, res: Response, secure: boolean): void {
  res.clearCookie(SESSION_COOKIE, clearOptions(secure))
  for (const i of presentChunkIndices(cookiesOf(req))) {
    res.clearCookie(`${SESSION_COOKIE}.${i}`, clearOptions(secure))
  }
}

export function writeTransactionCookie(res: Response, sealed: string, secure: boolean): void {
  res.cookie(TX_COOKIE, sealed, { ...base(secure), maxAge: TX_MAX_AGE_SEC * 1000 })
}

export function readTransactionCookie(req: Request): string | undefined {
  return cookiesOf(req)[TX_COOKIE]
}

export function clearTransactionCookie(res: Response, secure: boolean): void {
  res.clearCookie(TX_COOKIE, clearOptions(secure))
}
