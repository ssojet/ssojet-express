# Design notes: @ssojet/express

Written in one-shot local mode. Decisions below were made from real data, not
guesses. Section 3 lists what needs a human decision before anything outward-facing.

## 1. Facts used (checked 2026-12-10)

| Fact | Source |
|---|---|
| Express `latest` = 5.3.0, `latest-4` = 4.22.3, both `eol: false` | `npm view express dist-tags`, endoflife.date API |
| Express 5 needs Node >= 18 | `npm view express engines.node` |
| `@ssojet/server-js` latest = 0.2.0 (ESM + CJS) | `npm view @ssojet/server-js dist-tags` |
| `@ssojet/express` is free on npm (E404) | `npm view @ssojet/express` |
| `ssojet/ssojet-express` does not exist on GitHub (404) | `gh api repos/ssojet/ssojet-express` |
| vite 8 / rolldown 1.4 (pulled by vitest 4.1.12) need Node >= 20.19 | `pnpm-lock.yaml` engines. Node 20.18 silently skips the native binding. CI uses current 20.x. |

## 2. Decisions and reasons

| Topic | Decision | Reason |
|---|---|---|
| Express versions | Peer `^4.22.0 \|\| ^5.0.0`. Every route/guard/cookie test runs against both (`express` 5.3.0 and `express4` alias 4.22.3). | Both lines are supported upstream. 4.22 is the oldest version actually tested. |
| Node | `engines >=20`; CI 20, 22, 24 | Brief. Express 5 needs 18, server-js 20. |
| Layout | Single package, repo root is the package | Brief default. |
| User on `req` | `req.ssojet = { user, isAuthenticated, session }`, typed through `declare global { namespace Express { interface Request } }` | Same shape as the Hono adapter's `c.var.ssojet`. Global merging is how Express typings are extended, and it works with Express 4 and 5 types. Verified from a packed tarball with `tsc`. |
| Not done | `res.locals.user` | Not requested. Easy to add later. |
| Sessions/cookies | No session store. server-js seals the session into a cookie. Names `__ssojet_session` (+ `.N` chunks) and `__ssojet_tx`, identical to Hono. Flags: HttpOnly, SameSite=Lax, Path=/, Secure iff `appBaseUrl` is https. | Brief + Hono parity. |
| Cookie parsing | Small built-in parser, no `cookie-parser` and no `cookie` dependency. Writes use Express `res.cookie` / `res.clearCookie`. | Zero extra runtime dependencies. Works whether or not the app uses cookie-parser. |
| Router | Mount `ssojet()` at the app root (or a Router mounted at root). Routes match on the mount-relative `req.path`. Guards work in any Router, and `returnTo` uses `req.originalUrl`. | The callback URL is always `<appBaseUrl>/auth/callback` in server-js, so mounting under a prefix cannot work. |
| Methods | Auth routes handle `GET` only. Other methods fall through to the app. | Brief contract. |
| Config | Validated when `ssojet()` is called (fail at startup). One client per `ssojet()` call (no module-global cache). Env fallbacks: `SSOJET_DOMAIN`, `SSOJET_CLIENT_ID`, `SSOJET_CLIENT_SECRET`, `APP_BASE_URL`, `SSOJET_SESSION_ENCRYPTION_KEY` (same as Hono). | Better for Express than Hono's per-request lookup. |
| Error handling | Callback failures: `400` for `CallbackError`, else `500`, always `{"error":"authentication_failed"}` (Hono parity, never echoes IdP text). `onError(err, req)` hook for logging. Login/logout failures (e.g. discovery down) go to `next(err)`. Async errors are always forwarded, so Express 4 works. | Safe default, still debuggable. |
| Guards | `requiresAuth()`: GET/HEAD accepting `text/html` -> 302 to `/auth/login?returnTo=<originalUrl>`; everything else 401 `{"error":"unauthorized"}`. `claimEquals`/`claimIncludes`: 403 `{"error":"forbidden"}`. Fail closed if `ssojet()` never ran. | Hono parity, except non-GET never redirects (a redirect would drop the body). |
| `/auth/session` | `200`, `Cache-Control: no-store`, `Vary: Cookie`. `email`/`name` are `null` when absent. `claims` = verified ID token claims minus `nonce`. Invalid, expired, foreign-tenant or tampered cookies give the logged-out shape. | Contract in `developer-brief-react.md`. No tokens, tested with sentinel token values. |
| `getAccessToken(req, res)` | Same behavior as Hono. Refuses (throws `TokenError`) if a refresh happened after headers were sent, because the rotated refresh token would be lost. | Silent token loss would log users out later. |
| Per-tenant login | `/auth/login` forwards Hono's allow-list (`connection_id`, `connection`, `organization`, `login_hint`, `prompt`); string values only. `authorizationParams` (static object, or `(req) => object`) wins over a forwarded key. | SSOJet routes on `connection_id` and `login_hint`; `@ssojet/react` sends them. Letting the app's value win stops a visitor overriding a pinned connection. |
| Build | tsup, ESM + CJS + `.d.ts`/`.d.cts`. `express` and `@ssojet/server-js` external. server-js already bundles `jose` for CJS, so nothing is bundled here. | publint and attw (node16 profile) are clean. |
| Tooling versions | Same as server-js: Biome 2.6.10, TypeScript ^5.9, tsup ^8.5, vitest ^4.1, pnpm 10.24.0. | Known-good together. Newer majors exist (TypeScript 7, vitest 5, tsup 9); Dependabot will propose them as separate PRs. Not adopted blind in a first release. |
| Tests | vitest + supertest, mock IdP (fetch stub, real RS256 signing), 2 Express versions. | Brief. Branch coverage is 100% at the time of writing. |
| Release | release-please, `release-type: node`, start `0.0.0` -> first `feat` gives 0.1.0 (`bump-minor-pre-major`). `bootstrap-sha` = the initial `chore` commit. Publish job uses OIDC, npm >= 11.5.1, no token. | Lessons 3 in the brief. |

## 3. Decisions needing user confirmation

Each was resolved conservatively so work could continue. Nothing here blocks local use.

| # | Question | Conservative choice made | Needed from you |
|---|---|---|---|
| 1 | Package and repo names | `@ssojet/express`, `ssojet/ssojet-express` (both verified free) | Confirm, then create the repo (nothing was created or pushed). |
| 2 | Express support range | Express 4.22+ and 5.x | Confirm 4 should be supported at all. Dropping it is a one-line peer change. |
| 3 | Per-tenant login parameter | Resolved: `connection_id` and `login_hint`, forwarded from `/auth/login`. | None. |
| 4 | Public PKCE client | Not applicable here. This is a confidential-client server SDK using `clientSecret`. | Backend answer is needed only for `@ssojet/react` SPA mode. |
| 5 | `expiresAt` meaning | The access token expiry from the session (`session.expiresAt`). The session can stay valid after this passes, because `getAccessToken()` refreshes. | Confirm this is what `@ssojet/react` expects, or whether it should be the session cookie expiry. |
| 6 | `claims` content | All verified ID token claims except `nonce` (includes `iss`, `aud`, `exp`, `iat`). `email`/`name` are `null` when missing. | Confirm shape, especially `null` vs omitted. Should match the Hono adapter once it gets `/auth/session`. |
| 7 | Unauthenticated claim guard status | `claimEquals`/`claimIncludes` return 403 even when anonymous (Hono parity). | Confirm 403 (parity) vs 401. |
| 8 | Logout is a `GET` | `POST /auth/logout` added with same-origin verification (Sec-Fetch-Site, Origin, Referer, plus `logout.trustedOrigins`). Opt-in via `logout.handlePost` (or `allowGet: false`) so an app's own POST route is not shadowed. GET stays on by default and is silent (`logout.warnOnGet: true` prints a one-time deprecation warning); `logout.allowGet: false` turns it off. | Next major: `allowGet` false, `handlePost` true. |
| 9 | CODEOWNERS owner | `* @carter-williamss` (a real account, but a placeholder) | A team handle such as `@ssojet/<team>`. |
| 10 | SECURITY.md contact | GitHub private vulnerability reporting link. No email invented. | Enable "Private vulnerability reporting" in repo settings, or give a security email. |
| 11 | npm first publish | Not touched. Workflow assumes a Trusted Publisher exists for `ssojet/ssojet-express`, `release.yml`. | OPEN QUESTION from the brief: how a package that does not exist on npm yet gets its first version and Trusted Publisher. Read npm docs and decide. |
| 12 | Repo settings | None changed. | Actions > General: allow Actions to create/approve PRs. Optional `RELEASE_PLEASE_TOKEN` so Release PRs trigger CI. |
| 13 | Sample app | Not built. | Run `sample-express.md` next, with SSOJet test credentials. |
