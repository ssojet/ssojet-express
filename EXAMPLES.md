# Examples

Short recipes for `@ssojet/express`. Every example assumes the environment
variables from the [README](./README.md#quick-start) are set and that
`ssojet()` is mounted before your routes.

1. [Minimal app](#1-minimal-app)
2. [Protect routes and check roles](#2-protect-routes-and-check-roles)
3. [Call an API with the access token](#3-call-an-api-with-the-access-token)
4. [Use a Router](#4-use-a-router)
5. [Pass extra login parameters](#5-pass-extra-login-parameters)
6. [Rotate session keys](#6-rotate-session-keys)
7. [Single-page app (`/auth/session`)](#7-single-page-app-authsession)
8. [CommonJS](#8-commonjs)
9. [Log failed logins](#9-log-failed-logins)

## 1. Minimal app

```ts
import express from 'express'
import { ssojet } from '@ssojet/express'

const app = express()
app.use(ssojet())

app.get('/', (req, res) => {
  const { isAuthenticated, user } = req.ssojet
  res.send(isAuthenticated ? `Hello ${user?.email}` : '<a href="/auth/login">Log in</a>')
})

app.listen(3000)
```

## 2. Protect routes and check roles

`requiresAuth()` redirects browsers to login and returns `401` JSON to API
clients. `claimEquals()` and `claimIncludes()` return `403` JSON.

```ts
import { claimEquals, claimIncludes, requiresAuth } from '@ssojet/express'

app.get('/dashboard', requiresAuth(), (req, res) => res.send('ok'))

// Only users whose `role` claim is exactly "admin".
app.get('/admin', requiresAuth(), claimEquals('role', 'admin'), (req, res) => res.send('admin'))

// Users whose `groups` claim contains BOTH values.
app.get('/ops', requiresAuth(), claimIncludes('groups', 'eng', 'ops'), (req, res) => res.send('ops'))
```

Claims come from the verified ID token. Which claims your IdP sends (`role`,
`groups`, ...) depends on how it is configured in SSOJet.

## 3. Call an API with the access token

`getAccessToken()` refreshes an expiring token and re-seals the session cookie,
so call it **before** you send the response. Request the `offline_access` scope
(on by default) so a refresh token exists.

```ts
import { getAccessToken, requiresAuth } from '@ssojet/express'

app.get('/api/orders', requiresAuth(), async (req, res, next) => {
  try {
    const token = await getAccessToken(req, res)
    const upstream = await fetch('https://api.example.com/orders', {
      headers: { authorization: `Bearer ${token}` },
    })
    res.status(upstream.status).json(await upstream.json())
  } catch (err) {
    next(err) // required on Express 4, which ignores rejected promises
  }
})
```

## 4. Use a Router

Mount `ssojet()` once at the app root (or in a Router that is itself mounted at
the root). Guards work in any Router, and `returnTo` keeps the full URL.

```ts
import { Router } from 'express'
import { requiresAuth } from '@ssojet/express'

const api = Router()
api.use(requiresAuth())
api.get('/me', (req, res) => res.json(req.ssojet.user))

app.use(ssojet())
app.use('/api/v1', api) // an unauthenticated browser visit to /api/v1/me returns to /api/v1/me after login
```

## 5. Pass extra login parameters

`/auth/login` already forwards `connection_id`, `login_hint`, `connection`,
`organization` and `prompt` from its query string, so
`/auth/login?login_hint=ada%40acme.com` needs no code. For anything else, use
`authorizationParams`: an object for fixed values, or a function to compute them
for each login. A key it sets wins over the same key on the query.

```ts
app.use(
  ssojet({
    authorizationParams: (req) => {
      const value = typeof req.query.hint === 'string' ? req.query.hint : undefined
      return value ? { login_hint: value } : undefined
    },
  }),
)
```

Reserved OIDC parameters (`state`, `nonce`, `redirect_uri`, ...) are rejected.
Check the SSOJet documentation for the parameters your tenant supports.

## 6. Rotate session keys

The first key encrypts, every key can decrypt, so existing sessions survive.

```ts
app.use(
  ssojet({
    sessionSecrets: [process.env.NEW_KEY!, process.env.OLD_KEY!],
  }),
)
```

Drop the old key after `sessionTtlSec` has passed.

## 7. Single-page app (`/auth/session`)

A browser app on another origin asks the backend who is logged in. Allow the
origin and credentials with your CORS setup (for example the `cors` package).

```ts
import cors from 'cors'

app.use(cors({ origin: 'https://spa.example.com', credentials: true }))
app.use(ssojet())
```

```ts
const res = await fetch('https://api.example.com/auth/session', { credentials: 'include' })
const session = await res.json() // { isAuthenticated, user, expiresAt }
```

Log in with `window.location = 'https://api.example.com/auth/login?returnTo=/'`.
Cross-site cookies need the SPA and API on the same site (for example `app.` and
`api.` under one domain), because the cookies are `SameSite=Lax`.

## 8. CommonJS

```js
const express = require('express')
const { ssojet, requiresAuth } = require('@ssojet/express')

const app = express()
app.use(ssojet())
app.get('/me', requiresAuth(), (req, res) => res.json(req.ssojet.user))
app.listen(3000)
```

## 9. Log failed logins

The browser only sees `{ "error": "authentication_failed" }`. Log the cause on
the server. The message can contain text supplied by the IdP, so never render it as HTML.

```ts
app.use(
  ssojet({
    onError: (error, req) => {
      console.error('SSOJet callback failed', req.path, error)
    },
  }),
)
```
