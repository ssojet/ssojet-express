import type { SessionData, SSOJetConfigInput, UserClaims } from '@ssojet/server-js'
import type { Request } from 'express'

/** Value placed on `req.ssojet` for every request that passes through `ssojet()`. */
export interface SSOJetRequestContext {
  /** The verified ID token claims, or null when the request is not authenticated. */
  user: UserClaims | null
  isAuthenticated: boolean
  /**
   * The full decrypted session (includes tokens), or null. Server-side only:
   * never serialize this into a response.
   */
  session: SessionData | null
}

/** Static authorization parameters, or a function computing them per login request. */
export type AuthorizationParamsOption =
  | Record<string, string>
  | ((
      req: Request,
    ) => Record<string, string> | undefined | Promise<Record<string, string> | undefined>)

/**
 * Options for `ssojet()`. Every field is optional; anything omitted is read
 * from the environment (`SSOJET_DOMAIN`, `SSOJET_CLIENT_ID`,
 * `SSOJET_CLIENT_SECRET`, `APP_BASE_URL`, `SSOJET_SESSION_ENCRYPTION_KEY`).
 * Explicit options always win.
 */
export interface SsojetOptions {
  domain?: string
  clientId?: string
  clientSecret?: string
  /** Public origin of this app, e.g. "https://myapp.com". Callback is `<appBaseUrl>/auth/callback`. */
  appBaseUrl?: string
  /** One or more session encryption keys. Decryption tries each; encryption uses the first. */
  sessionSecrets?: string[]
  scope?: string
  /**
   * Extra parameters appended to the authorization request. Pass an object for
   * static values, or a function to compute them per login request. A key set
   * here wins over the same key forwarded from the `/auth/login` query
   * (`connection_id`, `login_hint`, `connection`, `organization`, `prompt`).
   * Reserved OIDC parameters are rejected by @ssojet/server-js.
   */
  authorizationParams?: AuthorizationParamsOption
  clockToleranceSec?: number
  sessionTtlSec?: number
  /**
   * Called when `/auth/callback` fails. The HTTP response is always the generic
   * `{ "error": "authentication_failed" }`; use this hook to log the real cause.
   * The error can embed attacker-controlled IdP text: never render it as HTML.
   */
  onError?: (error: unknown, req: Request) => void
  /** How `/auth/logout` may be called. See {@link LogoutOptions}. */
  logout?: LogoutOptions
}

/** Options for `/auth/logout`. */
export interface LogoutOptions {
  /**
   * Serve `GET /auth/logout` as well. Defaults to `true` so existing logout
   * links keep working. A GET logout can be triggered by another site (for
   * example with an `<img>` tag), so set this to `false` once the app logs out
   * with a POST form; GET then answers `405` with `Allow: POST`.
   * The next major version will default this to `false`.
   */
  allowGet?: boolean
  /**
   * Print a one-time deprecation warning (per process) the first time
   * `GET /auth/logout` is used. Defaults to `false`, so log output is
   * unchanged for existing apps. Set `true` to be reminded to migrate.
   */
  warnOnGet?: boolean
  /**
   * Serve `POST /auth/logout` (same-origin requests only, `303` redirect).
   * Defaults to `false` in this release, so an app that defines its own
   * `POST /auth/logout` keeps it; when `false`, POST requests pass through to
   * the app as before. Defaults to `true` when `allowGet` is `false`.
   * The next major version will default this to `true`.
   */
  handlePost?: boolean
  /**
   * Extra origins allowed to POST to `/auth/logout`, besides the origin of
   * `appBaseUrl`. For a browser app served from another origin, e.g.
   * `['https://app.example.com']`. Each entry must be a bare origin
   * (`scheme://host[:port]`, no path or trailing slash) using https, except on
   * localhost; anything else throws at startup.
   */
  trustedOrigins?: string[]
}

/** Shape of the `/auth/session` JSON response. It never contains tokens. */
export type SessionResponse =
  | {
      isAuthenticated: true
      user: {
        sub: string
        email: string | null
        name: string | null
        claims: Record<string, unknown>
      }
      /** Unix seconds. Expiry of the access token held in the session. */
      expiresAt: number
    }
  | { isAuthenticated: false; user: null }

export type { SSOJetConfigInput }

declare global {
  // Express publishes its request augmentation point as a global namespace.
  namespace Express {
    interface Request {
      /** Set by `ssojet()`. Always present on requests that passed through it. */
      ssojet: SSOJetRequestContext
    }
  }
}
