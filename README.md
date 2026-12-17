<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://ssojet.com/images/logo-white.png">
    <source media="(prefers-color-scheme: light)" srcset="https://ssojet.com/images/logo-black.png">
    <img alt="SSOJet" src="https://ssojet.com/images/logo-black.png" width="220">
  </picture>

# @ssojet/express

**Enterprise SSO and OpenID Connect (OIDC) login middleware for Express**

Add SSOJet login, encrypted cookie sessions and route protection to an Express 4 or 5 app in a few lines.

<p>
  <a href="https://www.npmjs.com/package/@ssojet/express"><img src="https://img.shields.io/npm/v/%40ssojet%2Fexpress" alt="Release"></a>
  <a href="https://www.npmjs.com/package/@ssojet/express"><img src="https://img.shields.io/npm/dw/%40ssojet%2Fexpress" alt="Downloads"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
</p>

📚 [Documentation](#documentation) - ✨ [Features](#features) - 🚀 [Getting Started](#quick-start) - 💻 [API Reference](#api) - 💬 [Feedback](#reporting-issues)

</div>

---

`@ssojet/express` is the official **SSOJet login SDK for Express**. It is a thin
adapter on [`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js), the
framework-free OIDC engine behind every SSOJet SDK. It adds the Express parts:
middleware, routes, cookies, `req.ssojet`, and route guards.

## Documentation

- [Quick Start](#quick-start): working login in about five minutes.
- [EXAMPLES.md](./EXAMPLES.md): short, copy-paste recipes (guards, roles, API calls, React, CommonJS).
- [SSOJet docs](https://ssojet.com/docs): product documentation.
- [CHANGELOG](./CHANGELOG.md), [SECURITY](./SECURITY.md), [CONTRIBUTING](./CONTRIBUTING.md).

## Features

- OpenID Connect Authorization Code flow with PKCE, state and nonce
- Encrypted, cookie-based sessions: no session store to run
- Four routes served for you: `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/session`
- `req.ssojet` with the verified user, fully typed
- Route guards: `requiresAuth()`, `claimEquals()`, `claimIncludes()`
- Automatic access token refresh with `getAccessToken()`
- Open-redirect protection on `returnTo`
- Session key rotation
- Express 4 and Express 5, ESM and CommonJS, TypeScript types included

## Why SSOJet?

Authentication should not take hundreds of lines of OAuth code. This package
handles login, the callback, session cookies, token refresh and route
protection, so your team can focus on the product while SSOJet handles
enterprise SSO (SAML and OIDC) for your customers.

## Requirements

| | Supported |
|---|---|
| Node.js | 20 or newer |
| Express | 4.22+ and 5.x (both tested in CI) |

## Quick Start

Install:

```bash
npm install @ssojet/express express
```

Configure your environment:

```bash
SSOJET_DOMAIN=your-tenant.auth.ssojet.com
SSOJET_CLIENT_ID=your-client-id
SSOJET_CLIENT_SECRET=your-client-secret
SSOJET_SESSION_ENCRYPTION_KEY=$(openssl rand -base64 32)
APP_BASE_URL=https://your-app.com
```

Register `${APP_BASE_URL}/auth/callback` as an allowed callback URL in your
SSOJet dashboard.

Add the middleware:

```ts
import express from 'express'
import { ssojet, requiresAuth } from '@ssojet/express'

const app = express()

// Reads the environment variables above. `allowGet: false` serves logout as
// a same-origin POST only (see Logout).
app.use(ssojet({ logout: { allowGet: false } }))

app.get('/', (req, res) => {
  res.send(
    req.ssojet.isAuthenticated
      ? `Welcome ${req.ssojet.user?.name}.
         <form method="post" action="/auth/logout"><button>Log out</button></form>`
      : '<a href="/auth/login">Log in</a>',
  )
})

app.get('/profile', requiresAuth(), (req, res) => {
  res.json(req.ssojet.user)
})

app.listen(3000)
```

That is all. Mount `ssojet()` at the **root** of your app, before your routes.

> Local development over plain `http://` works: cookies are marked `Secure`
> only when `APP_BASE_URL` starts with `https:`. Use HTTPS in production.

## How it works

```
Browser ── /auth/login ──▶ Express + @ssojet/express ──▶ SSOJet ──▶ your customer's IdP
                                  ▲                                  (Okta, Entra ID, Google...)
Browser ◀── session cookie ───────┘◀── /auth/callback ◀──────────────┘
```

1. `/auth/login` creates a PKCE login transaction, stores it in a short-lived encrypted cookie and redirects to SSOJet.
2. `/auth/callback` verifies `state`, exchanges the code, verifies the ID token, and seals the session into an encrypted `HttpOnly` cookie.
3. Every later request has `req.ssojet` filled in from that cookie. Nothing is stored on the server.

## API

| Export | Description |
|---|---|
| `ssojet(options?)` | Middleware. Serves the four routes and sets `req.ssojet`. |
| `requiresAuth()` | Guard. Browsers are redirected to login, API clients get `401`. |
| `claimEquals(claim, value)` | Guard. `403` unless the claim strictly equals the value. |
| `claimIncludes(claim, ...values)` | Guard. `403` unless the claim (array or space-separated string) has every value. |
| `getAccessToken(req, res)` | Returns a valid access token, refreshing and re-sealing the cookie if needed. |

### Routes served by `ssojet()`

| Route | Behavior |
|---|---|
| `GET /auth/login?returnTo=/path` | Redirects to SSOJet. `returnTo` must be a same-site path, otherwise it becomes `/`. Also forwards `connection_id`, `login_hint`, `connection`, `organization` and `prompt` (see [Per-customer login](#per-customer-login)). |
| `GET /auth/callback` | Completes login, sets the session cookie, redirects to `returnTo`. Failures return `400` or `500` with `{ "error": "authentication_failed" }`. |
| `POST /auth/logout` | Served when `logout.handlePost` is on (or `logout.allowGet` is `false`); otherwise POST passes through to your app as before. Clears the cookies and redirects (`303`). Same-origin (or trusted-origin) requests only, otherwise `403`. `returnTo` from a form field or the query string. See [Logout](#logout). |
| `GET /auth/logout?returnTo=/path` | **Deprecated.** Clears the cookies and redirects (`302`). On by default; turn it off with `logout: { allowGet: false }`. |
| `GET /auth/session` | Always `200` JSON, never cached, never contains tokens. See below. |

### `GET /auth/session`

Logged in:

```json
{
  "isAuthenticated": true,
  "user": { "sub": "...", "email": "...", "name": "...", "claims": {} },
  "expiresAt": 1730000000
}
```

Logged out:

```json
{ "isAuthenticated": false, "user": null }
```

`email` and `name` are `null` when the ID token has no such claim. `expiresAt`
is the Unix expiry of the access token held in the session. This is the same
contract in every SSOJet adapter, so `@ssojet/react` works with all of them.

### `req.ssojet`

```ts
req.ssojet.user            // verified ID token claims, or null
req.ssojet.isAuthenticated // boolean
req.ssojet.session         // full session including tokens, or null. Server-side only.
```

The type is added to Express's `Request` automatically when you import the package.

### Options

Every option is optional. Missing values are read from the environment.

| Option | Environment variable | Notes |
|---|---|---|
| `domain` | `SSOJET_DOMAIN` | Your SSOJet tenant host. |
| `clientId` | `SSOJET_CLIENT_ID` | |
| `clientSecret` | `SSOJET_CLIENT_SECRET` | Keep it server-side. |
| `appBaseUrl` | `APP_BASE_URL` | Public origin of your app. |
| `sessionSecrets` | `SSOJET_SESSION_ENCRYPTION_KEY` | Array of keys. The first encrypts, all decrypt (rotation). 32+ characters each. |
| `scope` | | Default `openid profile email offline_access`. |
| `authorizationParams` | | Object, or `(req) => object` evaluated per login. Passed to `@ssojet/server-js`; a key set here wins over the same key forwarded from the `/auth/login` query. |
| `clockToleranceSec` | | Default 60. |
| `sessionTtlSec` | | Default 86400 (24 hours). |
| `onError` | | `(error, req) => void`, called when `/auth/callback` fails. Use it to log the cause. |
| `logout` | | `{ allowGet?, warnOnGet?, handlePost?, trustedOrigins? }`. See [Logout](#logout). |

Configuration is validated when `ssojet()` is called, so a missing variable fails at startup, not on the first login.

### Per-customer login

`/auth/login` forwards these query parameters to SSOJet, the same list as `@ssojet/hono`:
`connection_id`, `login_hint`, `connection`, `organization` and `prompt`. Anything else on
the query string is ignored.

- `connection_id` sends the user straight to one customer's identity provider.
- `login_hint` takes the user's email and routes to the organization that owns its domain.

```html
<a href="/auth/login?login_hint=ada%40acme.com&returnTo=/dashboard">Continue with SSO</a>
<a href="/auth/login?connection_id=YOUR_CONNECTION_ID">Sign in with Acme</a>
```

This is what `login({ connectionId, loginHint })` in [`@ssojet/react`](https://github.com/ssojet/ssojet-react) sends.
A value set in `authorizationParams` always wins over the same parameter on the query, so a
visitor cannot change a connection you pinned.

## Cookies

| Cookie | Purpose | Flags |
|---|---|---|
| `__ssojet_session` | Encrypted session (split into `__ssojet_session.0`, `.1`, ... if larger than a browser cookie) | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` on https, `Max-Age` = `sessionTtlSec` |
| `__ssojet_tx` | Login transaction, deleted after the callback | same flags, `Max-Age=600` |

## Supported Runtimes

Node.js 20, 22 and 24 are tested in CI. For Bun, Deno, Workers and other Web
Standards runtimes use [`@ssojet/hono`](https://github.com/ssojet/ssojet-hono).

## Examples

See [EXAMPLES.md](./EXAMPLES.md).

## Troubleshooting

**Invalid callback URL.** `APP_BASE_URL/auth/callback` must match a callback URL registered in the SSOJet dashboard exactly.

**"No login transaction cookie" on callback.** The browser did not send `__ssojet_tx`. Check that the app is opened on the same origin as `APP_BASE_URL`, that cookies are not blocked, and that you are not switching between `localhost` and `127.0.0.1`.

**Session not persisting.** Each key in `sessionSecrets` must be at least 32 characters. Behind a proxy, set `APP_BASE_URL` to the public https URL so cookies get the `Secure` flag.

**`req.ssojet` is undefined.** `ssojet()` must be mounted before the routes that read it.

**Async errors on Express 4.** Express 4 does not catch rejected promises in handlers. Use `try/catch` and call `next(err)` around `getAccessToken()`.

**Login or callback returns 500.** The real cause is hidden from the browser on purpose. Pass `onError` to log it.

## Logout

`/auth/logout` clears the local application session. When SSOJet exposes the
OIDC `end_session_endpoint`, full RP-initiated logout works automatically
without an SDK update.

Log out with a POST form:

```ts
app.use(ssojet({ logout: { allowGet: false } })) // or { handlePost: true } to keep GET too
```

```html
<form method="post" action="/auth/logout">
  <input type="hidden" name="returnTo" value="/goodbye" />
  <button type="submit">Log out</button>
</form>
```

In this release the SDK serves `POST /auth/logout` only when you ask for it,
with `logout.handlePost: true` or `logout.allowGet: false` (which implies it).
Otherwise POST requests pass through to your app exactly as in earlier
versions, so an app that defines its own `POST /auth/logout` keeps it. The
next major version will serve POST by default.

`POST /auth/logout` answers `303 See Other` with the same redirect the GET
route gives. `returnTo` is read from the form field, else from the query
string, and goes through the same open-redirect check as login. No body
parser is needed; if the app already runs `express.urlencoded()`, its parsed
body is used. Form bodies over 4 KB are refused with `413`.

**Cross-site request protection.** The POST route only accepts requests from
your own origin, using standard origin verification (OWASP CSRF Prevention
Cheat Sheet, "Fetch Metadata" and "Verifying Origin With Standard Headers"):

1. `Sec-Fetch-Site: same-origin` or `none` is accepted. `same-site` and
   `cross-site` are accepted only when `Origin` is in `logout.trustedOrigins`.
2. Without it, `Origin` must equal the origin of `APP_BASE_URL` or be in
   `logout.trustedOrigins`.
3. With neither header, `Referer` must be on one of those origins.
4. Otherwise the answer is `403` and the session is left alone.

No CSRF token is needed: browsers set these headers and page scripts cannot
forge them. Behind a proxy, `APP_BASE_URL` must be the public URL users see.

**A browser app on another origin.** If your front end is served from a
different origin than the Express app (for example `https://app.example.com`
calling `https://api.example.com`), list it:

```ts
app.use(
  ssojet({
    logout: { allowGet: false, trustedOrigins: ['https://app.example.com'] },
  }),
)
```

Entries must be exact origins: scheme, host and optional port, with no path or
trailing slash, and `https` except on `localhost`. A bad entry throws at
startup.

Use a real form submit from that origin, not `fetch()`. The session cookie is
`SameSite=Lax`, so a cross-site `fetch()` neither sends nor clears it (and
would also need your own CORS setup). A top-level form POST clears it. A
sibling subdomain of the same site is not affected by this.

### GET logout is deprecated

`GET /auth/logout` still works exactly as before, so existing
`<a href="/auth/logout">` links keep working. It is deprecated because any
other site can log your users out with it (for example with an `<img>` tag).
Set `logout: { warnOnGet: true }` to have the first GET logout in a process
print one `console.warn` as a reminder to migrate. It is off by default, so
your log output does not change.

```ts
app.use(
  ssojet({
    logout: {
      allowGet: false, // GET /auth/logout answers 405 with `Allow: POST`
      // warnOnGet: true, // or keep GET and print a one-time reminder
    },
  }),
)
```

| Option | Default | Effect |
|---|---|---|
| `logout.allowGet` | `true` | Serve `GET /auth/logout`. When `false`, GET answers `405` with `Allow: POST`. |
| `logout.warnOnGet` | `false` | Print a one-time deprecation warning when GET is used. |
| `logout.handlePost` | `false` (`true` when `allowGet` is `false`) | Serve `POST /auth/logout`. When `false`, POST passes through to your app. `allowGet: false` with `handlePost: false` throws at startup. |
| `logout.trustedOrigins` | `[]` | Extra origins allowed to POST to `/auth/logout`. |

**Migrating.** Replace logout links with the form above, then set
`logout: { allowGet: false }`. If your app has its own `POST /auth/logout`
route, remove it first, since the SDK answers that path once POST is on. The
next major version will default `allowGet` to `false` and `handlePost` to
`true`. A deprecated link looks like this and keeps working until then:

```html
<!-- Deprecated: works while logout.allowGet is true (the default in 0.x). -->
<a href="/auth/logout">Log out</a>
```

## Related SDKs

- [`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js): the core engine
- [`@ssojet/hono`](https://github.com/ssojet/ssojet-hono): Hono and Web Standards runtimes

See the [SSOJet GitHub organization](https://github.com/ssojet) for every official SDK.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) and open an issue before large changes.

## Reporting Issues

Found a bug? [Open an issue](https://github.com/ssojet/ssojet-express/issues).
For security problems follow [SECURITY.md](./SECURITY.md) and do not open a public issue.

## About SSOJet

[SSOJet](https://ssojet.com) is a developer-first identity platform that helps B2B SaaS companies add enterprise authentication (SSO, SCIM, directory sync, MFA and more) without rebuilding their login system. Documentation: https://ssojet.com/docs

## License

MIT. See [LICENSE](LICENSE).
