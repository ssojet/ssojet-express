import type { Request, RequestHandler } from 'express'
import { contextOf } from './middleware.js'

function wantsHtml(req: Request): boolean {
  return (req.headers.accept ?? '').includes('text/html')
}

/**
 * Guards a route. Authenticated: next. A browser navigation (GET/HEAD that
 * accepts HTML): redirect to `/auth/login` with `returnTo` set to the current
 * URL. Anything else (API calls, fetch, POST): 401 JSON.
 */
export function requiresAuth(): RequestHandler {
  return (req, res, next) => {
    if (contextOf(req).isAuthenticated) return next()
    if ((req.method === 'GET' || req.method === 'HEAD') && wantsHtml(req)) {
      res.redirect(302, `/auth/login?returnTo=${encodeURIComponent(req.originalUrl)}`)
      return
    }
    res.status(401).json({ error: 'unauthorized' })
  }
}

/** Requires a claim to strictly equal a value. Put it after requiresAuth(). */
export function claimEquals(claim: string, value: unknown): RequestHandler {
  return (req, res, next) => {
    const { user } = contextOf(req)
    if (!user || user[claim] !== value) {
      res.status(403).json({ error: 'forbidden' })
      return
    }
    next()
  }
}

/**
 * Requires a claim to contain every given value. The claim may be an array or
 * a space-separated string (like an OAuth `scope`). Put it after requiresAuth().
 */
export function claimIncludes(claim: string, ...values: unknown[]): RequestHandler {
  return (req, res, next) => {
    const { user } = contextOf(req)
    const actual = user?.[claim]
    const list: unknown[] = Array.isArray(actual)
      ? actual
      : typeof actual === 'string'
        ? actual.split(' ')
        : []
    if (!user || !values.every((v) => list.includes(v))) {
      res.status(403).json({ error: 'forbidden' })
      return
    }
    next()
  }
}
