import { clearDiscoveryCache, clearJwksCache, TokenError } from '@ssojet/server-js'
import type { RequestHandler } from 'express'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getAccessToken, requiresAuth, ssojet } from '../src/index.js'
import {
  completeLogin,
  cookieHeader,
  EXPRESS_VERSIONS,
  findCookie,
  http,
  setCookies,
  TEST_OPTIONS,
} from './helpers.js'
import { createMockIdp, type MockIdp } from './mock-idp.js'

let mock: MockIdp
let restore: () => void

beforeEach(async () => {
  clearDiscoveryCache()
  clearJwksCache()
  mock = await createMockIdp()
  restore = mock.install()
})
afterEach(() => restore())

describe.each(EXPRESS_VERSIONS)('getAccessToken() on $name', ({ create }) => {
  function buildApp() {
    const app = create()
    app.use(ssojet(TEST_OPTIONS))
    const route: RequestHandler = async (req, res, next) => {
      try {
        const token = await getAccessToken(req, res)
        res.json({ token, current: req.ssojet.session?.accessToken })
      } catch (err) {
        next(err)
      }
    }
    app.get('/token', requiresAuth(), route)
    app.get('/token-unguarded', route)
    app.get('/late', requiresAuth(), async (req, res) => {
      res.write('started')
      try {
        await getAccessToken(req, res)
        res.end('ok')
      } catch (err) {
        res.end((err as Error).name)
      }
    })
    app.use(
      (
        err: Error,
        _req: unknown,
        res: { status: (n: number) => { json: (b: unknown) => void } },
        _next: unknown,
      ) => {
        res.status(500).json({ error: err.name })
      },
    )
    return app
  }

  it('returns the current token without refreshing or touching cookies', async () => {
    const app = buildApp()
    const { session } = await completeLogin(app, mock)
    const before = mock.tokenCalls().length
    const res = await http(app).get('/token').set('Cookie', session)
    expect(res.body).toEqual({ token: 'at-1', current: 'at-1' })
    expect(mock.tokenCalls()).toHaveLength(before)
    expect(setCookies(res)).toHaveLength(0)
  })

  it('refreshes an expiring token and rewrites the session cookie', async () => {
    const app = buildApp()
    mock.tokenResponse = { ...mock.tokenResponse, expires_in: 30 } // inside the 60s skew
    const { session } = await completeLogin(app, mock)
    mock.tokenResponse = {
      access_token: 'at-2',
      refresh_token: 'rt-2',
      token_type: 'Bearer',
      expires_in: 3600,
    }
    const res = await http(app).get('/token').set('Cookie', session)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ token: 'at-2', current: 'at-2' })

    const refreshCall = mock.tokenCalls().at(-1)
    expect(refreshCall?.get('grant_type')).toBe('refresh_token')
    expect(refreshCall?.get('refresh_token')).toBe('rt-1')

    const cookie = findCookie(setCookies(res), '__ssojet_session') as string
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('SameSite=Lax')

    // The rotated cookie works and no longer needs a refresh.
    const calls = mock.tokenCalls().length
    const next = await http(app)
      .get('/token')
      .set('Cookie', cookieHeader(setCookies(res)))
    expect(next.body.token).toBe('at-2')
    expect(mock.tokenCalls()).toHaveLength(calls)
  })

  it('reports TokenError when the access token expired and there is no refresh token', async () => {
    const app = buildApp()
    mock.tokenResponse = { access_token: 'at-1', token_type: 'Bearer', expires_in: 30 }
    const { session } = await completeLogin(app, mock)
    const res = await http(app).get('/token').set('Cookie', session)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'TokenError' })
  })

  it('reports an error when the refresh request fails', async () => {
    const app = buildApp()
    mock.tokenResponse = { ...mock.tokenResponse, expires_in: 30 }
    const { session } = await completeLogin(app, mock)
    mock.tokenErrorStatus = 400
    const res = await http(app).get('/token').set('Cookie', session)
    expect(res.status).toBe(500)
    expect(setCookies(res)).toHaveLength(0)
  })

  it('throws TokenError when there is no authenticated session', async () => {
    const res = await http(buildApp()).get('/token-unguarded')
    expect(res.body).toEqual({ error: 'TokenError' })
  })

  it('throws when ssojet() did not run for this request', async () => {
    const app = create()
    app.get('/x', async (req, res) => {
      req.ssojet = {
        user: { sub: 'u' },
        isAuthenticated: true,
        session: { user: { sub: 'u' }, accessToken: 'a', idToken: 'i', expiresAt: 1 },
      }
      try {
        await getAccessToken(req, res)
        res.json({})
      } catch (err) {
        res.json({ message: (err as Error).message })
      }
    })
    const res = await http(app).get('/x')
    expect(res.body.message).toMatch(/ssojet\(\) middleware must run/)
  })

  it('refuses to refresh once headers are sent, rather than losing rotated tokens', async () => {
    const app = buildApp()
    mock.tokenResponse = { ...mock.tokenResponse, expires_in: 30 }
    const { session } = await completeLogin(app, mock)
    const res = await http(app).get('/late').set('Cookie', session)
    expect(res.text).toBe('startedTokenError')
  })

  it('exports TokenError compatible with instanceof checks', async () => {
    expect(new TokenError('x')).toBeInstanceOf(Error)
  })
})
