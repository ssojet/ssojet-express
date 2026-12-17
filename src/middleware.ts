import { CallbackError, ConfigError, type SessionData, SSOJetClient } from '@ssojet/server-js'
import type { Request, RequestHandler, Response } from 'express'
import { resolveConfigInput } from './config.js'
import {
  clearSessionCookie,
  clearTransactionCookie,
  readSessionCookie,
  readTransactionCookie,
  writeSessionCookie,
  writeTransactionCookie,
} from './cookies.js'
import {
  BodyTooLargeError,
  isAllowedLogoutRequest,
  isFormContentType,
  MAX_LOGOUT_BODY_BYTES,
  parseTrustedOrigins,
  readLimitedBody,
  returnToFromForm,
  warnGetLogoutOnce,
} from './logout.js'
import type { SessionResponse, SSOJetRequestContext, SsojetOptions } from './types.js'

const LOGIN_PATH = '/auth/login'
const CALLBACK_PATH = '/auth/callback'
const LOGOUT_PATH = '/auth/logout'
const SESSION_PATH = '/auth/session'
/**
 * Query params forwarded from /auth/login to SSOJet, the same list as
 * @ssojet/hono. `connection_id` sends the user straight to one customer's
 * identity provider and `login_hint` routes by email domain; these are what
 * `login({ connectionId, loginHint })` in @ssojet/react sends. `connection`
 * and `organization` are kept so existing links pass them through unchanged.
 * Anything else on the query string is ignored.
 */
const FORWARDED_LOGIN_PARAMS = [
  'connection_id',
  'connection',
  'organization',
  'login_hint',
  'prompt',
] as const

interface Runtime {
  client: SSOJetClient
  secure: boolean
}

/**
 * Per-request runtime, keyed by the Request object (the same instance flows
 * through every middleware and Router for one request). A WeakMap keeps the
 * client off the public `req.ssojet` value, so it can never be serialized.
 */
const runtimeByRequest = new WeakMap<Request, Runtime>()

/** The runtime `ssojet()` attached to this request. Throws if it did not run. */
export function runtimeFor(req: Request): Runtime {
  const runtime = runtimeByRequest.get(req)
  if (!runtime) {
    throw new Error('ssojet() middleware must run before getAccessToken()')
  }
  return runtime
}

export const ANONYMOUS: SSOJetRequestContext = Object.freeze({
  user: null,
  isAuthenticated: false,
  session: null,
})

/** The request context, or anonymous if `ssojet()` has not run (fails closed). */
export function contextOf(req: Request): SSOJetRequestContext {
  return req.ssojet ?? ANONYMOUS
}

function first(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * The allow-listed login params present on the query. Repeated or nested
 * values (arrays, objects) are ignored, like a repeated `returnTo`.
 */
function forwardedLoginParams(query: Request['query']): Record<string, string> {
  const params: Record<string, string> = {}
  for (const key of FORWARDED_LOGIN_PARAMS) {
    const value = first(query[key])
    if (value !== undefined) params[key] = value
  }
  return params
}

/** Drop the keys the app has already set, so the app's value wins. */
function without(
  params: Record<string, string>,
  taken: Record<string, string> | undefined,
): Record<string, string> {
  if (!taken) return params
  return Object.fromEntries(Object.entries(params).filter(([key]) => !(key in taken)))
}

/**
 * Express middleware serving `/auth/login`, `/auth/callback`, `/auth/logout`
 * (GET unless `logout.allowGet` is false, POST when `logout.handlePost` is
 * true) and `/auth/session`, and exposing `req.ssojet` on every other request.
 *
 * Mount it at the root of the app (or a Router mounted at the root): the
 * callback URL registered with SSOJet is always `<appBaseUrl>/auth/callback`.
 * Configuration is validated immediately, so a bad config fails at startup.
 */
export function ssojet(options: SsojetOptions = {}): RequestHandler {
  const client = new SSOJetClient(resolveConfigInput(options, process.env))
  const runtime: Runtime = { client, secure: client.config.appBaseUrl.startsWith('https:') }
  const appOrigin = new URL(client.config.appBaseUrl).origin
  const allowGetLogout = options.logout?.allowGet ?? true
  const warnOnGetLogout = options.logout?.warnOnGet ?? false
  // Off by default in 0.x so an app's own POST /auth/logout keeps running.
  // Turning GET off without saying otherwise implies the POST route.
  const servePostLogout = options.logout?.handlePost ?? !allowGetLogout
  if (!allowGetLogout && !servePostLogout) {
    throw new ConfigError(
      'logout.allowGet: false with logout.handlePost: false leaves no logout route. ' +
        'Set logout.handlePost to true.',
    )
  }
  const trustedOrigins = parseTrustedOrigins(options.logout?.trustedOrigins)

  async function handle(req: Request, res: Response): Promise<boolean> {
    runtimeByRequest.set(req, runtime)
    if (req.method === 'GET') {
      switch (req.path) {
        case LOGIN_PATH:
          await handleLogin(req, res)
          return true
        case CALLBACK_PATH:
          await handleCallback(req, res)
          return true
        case LOGOUT_PATH:
          if (!allowGetLogout) {
            res.set('Allow', 'POST')
            res.set('Cache-Control', 'no-store')
            res.status(405).json({ error: 'method_not_allowed' })
            return true
          }
          if (warnOnGetLogout) warnGetLogoutOnce()
          await handleLogout(req, res, first(req.query.returnTo), 302)
          return true
        case SESSION_PATH:
          await populateSession(req)
          sendSession(req, res)
          return true
      }
    }
    if (servePostLogout && req.method === 'POST' && req.path === LOGOUT_PATH) {
      await handlePostLogout(req, res)
      return true
    }
    await populateSession(req)
    return false
  }

  /**
   * POST /auth/logout, served when `logout.handlePost` is on. Same-origin (or
   * a trusted origin) only, see logout.ts for the rules; a
   * refused request gets 403 and its cookies are left untouched. `returnTo`
   * comes from a urlencoded form field, else the query string.
   */
  async function handlePostLogout(req: Request, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store')
    if (!isAllowedLogoutRequest(req.headers, appOrigin, trustedOrigins)) {
      res.status(403).json({ error: 'forbidden' })
      return
    }
    let returnTo: string | undefined
    if (isFormContentType(req.headers['content-type'])) {
      if (req.body && typeof req.body === 'object') {
        // The app already ran a body parser such as express.urlencoded().
        returnTo = first((req.body as Record<string, unknown>).returnTo)
      } else if (req.readable) {
        try {
          returnTo = returnToFromForm(await readLimitedBody(req, MAX_LOGOUT_BODY_BYTES))
        } catch (err) {
          if (!(err instanceof BodyTooLargeError)) throw err
          res.set('Connection', 'close')
          res.status(413).json({ error: 'payload_too_large' })
          return
        }
      }
    }
    await handleLogout(req, res, returnTo ?? first(req.query.returnTo), 303)
  }

  async function populateSession(req: Request): Promise<void> {
    let value: SSOJetRequestContext = ANONYMOUS
    const cookie = readSessionCookie(req)
    if (cookie) {
      try {
        const session = await client.readSession(cookie)
        value = { user: session.user, isAuthenticated: true, session }
      } catch {
        // Invalid, expired, tampered or foreign-tenant session: anonymous.
      }
    }
    req.ssojet = value
  }

  async function handleLogin(req: Request, res: Response): Promise<void> {
    const returnTo = first(req.query.returnTo)
    // Precedence, lowest first: forwarded query params, then the app's
    // authorizationParams (static object or per-request function). A visitor
    // can never override a value the app set.
    const configured =
      typeof options.authorizationParams === 'function'
        ? await options.authorizationParams(req)
        : options.authorizationParams
    const params = { ...without(forwardedLoginParams(req.query), configured), ...configured }
    const { authorizationUrl, transactionCookie } = await client.startLogin({
      ...(returnTo ? { returnTo } : {}),
      ...(Object.keys(params).length > 0 ? { authorizationParams: params } : {}),
    })
    writeTransactionCookie(res, transactionCookie, runtime.secure)
    res.set('Cache-Control', 'no-store')
    res.redirect(302, authorizationUrl)
  }

  async function handleCallback(req: Request, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store')
    try {
      const { sessionCookie, returnTo } = await client.handleCallback({
        code: first(req.query.code),
        state: first(req.query.state),
        transactionCookie: readTransactionCookie(req),
        error: first(req.query.error),
        error_description: first(req.query.error_description),
      })
      writeSessionCookie(req, res, sessionCookie, {
        secure: runtime.secure,
        ttlSec: client.config.sessionTtlSec,
      })
      clearTransactionCookie(res, runtime.secure)
      res.redirect(302, returnTo)
    } catch (err) {
      // Never echo IdP-supplied text: error_description is attacker-controllable.
      try {
        options.onError?.(err, req)
      } catch {
        // A throwing logger must not change the response.
      }
      clearTransactionCookie(res, runtime.secure)
      res.status(err instanceof CallbackError ? 400 : 500).json({ error: 'authentication_failed' })
    }
  }

  async function handleLogout(
    req: Request,
    res: Response,
    returnTo: string | undefined,
    status: 302 | 303,
  ): Promise<void> {
    let idToken: string | undefined
    const cookie = readSessionCookie(req)
    if (cookie) {
      try {
        idToken = (await client.readSession(cookie)).idToken
      } catch {
        // Anonymous: still clear whatever cookies are present.
      }
    }
    const { redirectTo } = await client.logout({
      ...(returnTo ? { returnTo } : {}),
      ...(idToken ? { idToken } : {}),
    })
    clearSessionCookie(req, res, runtime.secure)
    clearTransactionCookie(res, runtime.secure)
    res.set('Cache-Control', 'no-store')
    res.redirect(status, redirectTo)
  }

  return (req, res, next) => {
    handle(req, res).then((handled) => {
      if (!handled) next()
    }, next)
  }
}

/** Builds the `/auth/session` body. Contains identity only, never tokens. */
export function toSessionResponse(session: SessionData | null): SessionResponse {
  if (!session) return { isAuthenticated: false, user: null }
  const { nonce: _nonce, ...claims } = session.user
  const { sub, email, name } = session.user
  return {
    isAuthenticated: true,
    user: {
      sub,
      email: typeof email === 'string' ? email : null,
      name: typeof name === 'string' ? name : null,
      claims,
    },
    expiresAt: session.expiresAt,
  }
}

function sendSession(req: Request, res: Response): void {
  res.set('Cache-Control', 'no-store')
  res.set('Vary', 'Cookie')
  res.status(200).json(toSessionResponse(req.ssojet.session))
}
