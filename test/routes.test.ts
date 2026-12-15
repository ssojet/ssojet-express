import { clearDiscoveryCache, clearJwksCache, SSOJetClient } from '@ssojet/server-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ssojet } from '../src/index.js'
import {
  APP_BASE_URL,
  client,
  completeLogin,
  cookieHeader,
  EXPRESS_VERSIONS,
  findCookie,
  http,
  setCookies,
  TEST_OPTIONS,
} from './helpers.js'
import {
  CLIENT_ID,
  CLIENT_SECRET,
  createMockIdp,
  DOMAIN,
  ISSUER,
  type MockIdp,
  OLD_SESSION_KEY,
  SESSION_KEY,
} from './mock-idp.js'

let mock: MockIdp
let restore: () => void

beforeEach(async () => {
  clearDiscoveryCache()
  clearJwksCache()
  mock = await createMockIdp()
  restore = mock.install()
})
afterEach(() => {
  restore()
  vi.useRealTimers()
})

describe.each(EXPRESS_VERSIONS)('$name', ({ create }) => {
  function buildApp(options = TEST_OPTIONS) {
    const app = create()
    app.use(ssojet(options))
    app.get('/me', (req, res) => {
      res.json({ user: req.ssojet.user, auth: req.ssojet.isAuthenticated })
    })
    app.get('/', (_req, res) => {
      res.send('home')
    })
    return app
  }

  describe('GET /auth/login', () => {
    it('redirects to the IdP authorize endpoint with PKCE, state and nonce', async () => {
      const res = await http(buildApp()).get('/auth/login')
      expect(res.status).toBe(302)
      const url = new URL(res.headers.location as string)
      expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}authorize`)
      expect(url.searchParams.get('response_type')).toBe('code')
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID)
      expect(url.searchParams.get('redirect_uri')).toBe(`${APP_BASE_URL}/auth/callback`)
      expect(url.searchParams.get('scope')).toBe('openid profile email offline_access')
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
      expect(url.searchParams.get('code_challenge')).toBeTruthy()
      expect(url.searchParams.get('state')).toBeTruthy()
      expect(url.searchParams.get('nonce')).toBeTruthy()
    })

    it('sets the transaction cookie with HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=600', async () => {
      const res = await http(buildApp()).get('/auth/login')
      const tx = findCookie(setCookies(res), '__ssojet_tx')
      expect(tx).toBeDefined()
      expect(tx).toContain('HttpOnly')
      expect(tx).toContain('Secure')
      expect(tx).toContain('SameSite=Lax')
      expect(tx).toContain('Path=/')
      expect(tx).toContain('Max-Age=600')
    })

    it('omits Secure when appBaseUrl is http', async () => {
      const app = buildApp({ ...TEST_OPTIONS, appBaseUrl: 'http://localhost:3000' })
      const res = await http(app).get('/auth/login')
      const tx = findCookie(setCookies(res), '__ssojet_tx') as string
      expect(tx).toContain('HttpOnly')
      expect(tx).not.toContain('Secure')
    })

    it('is never cached', async () => {
      const res = await http(buildApp()).get('/auth/login')
      expect(res.headers['cache-control']).toBe('no-store')
    })

    it('stores a valid returnTo in the transaction', async () => {
      const res = await http(buildApp()).get('/auth/login?returnTo=%2Fdashboard%3Ftab%3D2')
      const tx = findCookie(setCookies(res), '__ssojet_tx') as string
      const value = tx.split(';')[0]?.split('=')[1] as string
      const data = await client().readTransaction(decodeURIComponent(value))
      expect(data.returnTo).toBe('/dashboard?tab=2')
    })

    it.each([
      ['absolute URL', 'https://evil.com/'],
      ['protocol-relative', '//evil.com'],
      ['backslash trick', '/\\evil.com'],
      ['javascript scheme', 'javascript:alert(1)'],
      ['control character', '/ok\n//evil.com'],
      ['encoded newline', '/%0d%0a//evil.com'],
      ['tab', '/\t/evil.com'],
      ['no leading slash', 'evil.com'],
    ])('collapses an unsafe returnTo (%s) to /', async (_name, returnTo) => {
      const res = await http(buildApp()).get('/auth/login').query({ returnTo })
      const tx = findCookie(setCookies(res), '__ssojet_tx') as string
      const value = tx.split(';')[0]?.split('=')[1] as string
      const data = await client().readTransaction(decodeURIComponent(value))
      // %0d%0a stays encoded text (a harmless path), everything else is rejected.
      expect(['/', '/%0d%0a//evil.com']).toContain(data.returnTo)
      expect(data.returnTo.startsWith('//')).toBe(false)
    })

    it('ignores a non-string returnTo (array and object forms)', async () => {
      const res = await http(buildApp()).get('/auth/login?returnTo=/a&returnTo=/b')
      const tx = findCookie(setCookies(res), '__ssojet_tx') as string
      const value = tx.split(';')[0]?.split('=')[1] as string
      expect((await client().readTransaction(decodeURIComponent(value))).returnTo).toBe('/')
      const res2 = await http(buildApp()).get('/auth/login?returnTo[x]=/a')
      expect(res2.status).toBe(302)
    })

    it('forwards connection_id, the parameter SSOJet routes on', async () => {
      const res = await http(buildApp()).get('/auth/login?connection_id=conn_123')
      const url = new URL(res.headers.location as string)
      expect(url.searchParams.get('connection_id')).toBe('conn_123')
    })

    it('forwards login_hint, connection, organization and prompt', async () => {
      const res = await http(buildApp()).get(
        '/auth/login?login_hint=ada%40acme.com&connection=acme&organization=org_1&prompt=login',
      )
      const url = new URL(res.headers.location as string)
      expect(url.searchParams.get('login_hint')).toBe('ada@acme.com')
      expect(url.searchParams.get('connection')).toBe('acme')
      expect(url.searchParams.get('organization')).toBe('org_1')
      expect(url.searchParams.get('prompt')).toBe('login')
    })

    it('does not forward parameters outside the allowlist', async () => {
      const res = await http(buildApp()).get(
        '/auth/login?redirect_uri=https://evil.example&foo=1&tenant=t1',
      )
      const url = new URL(res.headers.location as string)
      expect(url.searchParams.get('redirect_uri')).toBe(`${APP_BASE_URL}/auth/callback`)
      expect(url.searchParams.get('foo')).toBeNull()
      expect(url.searchParams.get('tenant')).toBeNull()
    })

    it('ignores repeated or nested forms of a forwarded parameter', async () => {
      const res = await http(buildApp()).get(
        '/auth/login?connection_id=a&connection_id=b&login_hint[x]=y',
      )
      expect(res.status).toBe(302)
      const url = new URL(res.headers.location as string)
      expect(url.searchParams.has('connection_id')).toBe(false)
      expect(url.searchParams.has('login_hint')).toBe(false)
    })

    it('lets static authorizationParams win over a forwarded parameter', async () => {
      const app = buildApp({ ...TEST_OPTIONS, authorizationParams: { connection_id: 'pinned' } })
      const res = await http(app).get('/auth/login?connection_id=visitor&login_hint=a%40b.c')
      const url = new URL(res.headers.location as string)
      expect(url.searchParams.getAll('connection_id')).toEqual(['pinned'])
      expect(url.searchParams.get('login_hint')).toBe('a@b.c')
    })

    it('lets an authorizationParams function win over a forwarded parameter', async () => {
      const app = buildApp({ ...TEST_OPTIONS, authorizationParams: () => ({ prompt: 'login' }) })
      const res = await http(app).get('/auth/login?prompt=none&connection_id=conn_1')
      const url = new URL(res.headers.location as string)
      expect(url.searchParams.get('prompt')).toBe('login')
      expect(url.searchParams.get('connection_id')).toBe('conn_1')
    })

    it('passes static authorizationParams through to the authorize URL', async () => {
      const app = buildApp({
        ...TEST_OPTIONS,
        authorizationParams: { prompt: 'login', foo: 'bar' },
      })
      const url = new URL((await http(app).get('/auth/login')).headers.location as string)
      expect(url.searchParams.get('prompt')).toBe('login')
      expect(url.searchParams.get('foo')).toBe('bar')
    })

    it('passes a per-request authorizationParams function result through', async () => {
      const seen: string[] = []
      const app = buildApp({
        ...TEST_OPTIONS,
        authorizationParams: (req) => {
          seen.push(req.path)
          return { x_custom: 'one' }
        },
      })
      const url = new URL((await http(app).get('/auth/login')).headers.location as string)
      expect(url.searchParams.get('x_custom')).toBe('one')
      expect(seen).toEqual(['/auth/login'])
    })

    it('supports an async authorizationParams function that returns nothing', async () => {
      const app = buildApp({ ...TEST_OPTIONS, authorizationParams: async () => undefined })
      const url = new URL((await http(app).get('/auth/login')).headers.location as string)
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID)
    })

    it('forwards a reserved-parameter ConfigError to the Express error handler', async () => {
      const app = create()
      app.use(ssojet({ ...TEST_OPTIONS, authorizationParams: () => ({ state: 'forced' }) }))
      app.use(
        (
          err: Error,
          _req: unknown,
          res: { status: (n: number) => { json: (b: unknown) => void } },
          _next: unknown,
        ) => {
          res.status(500).json({ handled: err.name })
        },
      )
      const res = await http(app).get('/auth/login')
      expect(res.status).toBe(500)
      expect(res.body).toEqual({ handled: 'ConfigError' })
    })

    it('does not handle non-GET methods', async () => {
      const app = buildApp()
      app.post('/auth/login', (_req, res) => {
        res.status(201).send('app-owned')
      })
      const res = await http(app).post('/auth/login')
      expect(res.status).toBe(201)
      expect(res.text).toBe('app-owned')
    })
  })

  describe('GET /auth/callback', () => {
    it('sets the session cookie, clears the transaction cookie and redirects to returnTo', async () => {
      const { callback } = await completeLogin(buildApp(), mock, '/dashboard')
      expect(callback.status).toBe(302)
      expect(callback.headers.location).toBe('/dashboard')
      expect(callback.headers['cache-control']).toBe('no-store')
      const lines = setCookies(callback)
      const session = findCookie(lines, '__ssojet_session') as string
      expect(session).toBeDefined()
      expect(session).toContain('HttpOnly')
      expect(session).toContain('Secure')
      expect(session).toContain('SameSite=Lax')
      expect(session).toContain('Path=/')
      expect(session).toContain('Max-Age=86400')
      const tx = findCookie(lines, '__ssojet_tx') as string
      expect(tx).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(tx).toContain('HttpOnly')
    })

    it('honours sessionTtlSec for the cookie Max-Age', async () => {
      const app = buildApp({ ...TEST_OPTIONS, sessionTtlSec: 120 })
      const { callback } = await completeLogin(app, mock)
      expect(findCookie(setCookies(callback), '__ssojet_session')).toContain('Max-Age=120')
    })

    it('exchanges the code with PKCE verifier and configured credentials', async () => {
      await completeLogin(buildApp(), mock)
      const [call] = mock.tokenCalls()
      expect(call?.get('grant_type')).toBe('authorization_code')
      expect(call?.get('code')).toBe('auth-code')
      expect(call?.get('code_verifier')).toBeTruthy()
      expect(call?.get('redirect_uri')).toBe(`${APP_BASE_URL}/auth/callback`)
    })

    it('authenticates later requests that carry the session cookie', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/me').set('Cookie', session)
      expect(res.body).toEqual({
        user: expect.objectContaining({ sub: 'user-1', email: 'user@example.com' }),
        auth: true,
      })
    })

    it('rejects a forged state with 400 and no session cookie', async () => {
      const app = buildApp()
      const login = await http(app).get('/auth/login')
      const res = await http(app)
        .get('/auth/callback?code=auth-code&state=forged')
        .set('Cookie', cookieHeader(setCookies(login)))
      expect(res.status).toBe(400)
      expect(res.body).toEqual({ error: 'authentication_failed' })
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
      expect(findCookie(setCookies(res), '__ssojet_tx')).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(mock.tokenCalls()).toHaveLength(0)
    })

    it('rejects a callback with no transaction cookie', async () => {
      const res = await http(buildApp()).get('/auth/callback?code=c&state=s')
      expect(res.status).toBe(400)
      expect(res.body).toEqual({ error: 'authentication_failed' })
    })

    it('rejects a callback with no code', async () => {
      const app = buildApp()
      const login = await http(app).get('/auth/login')
      const state = new URL(login.headers.location as string).searchParams.get('state')
      const res = await http(app)
        .get(`/auth/callback?state=${state}`)
        .set('Cookie', cookieHeader(setCookies(login)))
      expect(res.status).toBe(400)
    })

    it('rejects a garbage transaction cookie', async () => {
      const res = await http(buildApp())
        .get('/auth/callback?code=c&state=s')
        .set('Cookie', '__ssojet_tx=not-a-valid-jwe')
      expect(res.status).toBe(400)
      expect(res.body).toEqual({ error: 'authentication_failed' })
    })

    it('does not echo IdP error text and reports it via onError', async () => {
      const errors: unknown[] = []
      const app = buildApp({ ...TEST_OPTIONS, onError: (e) => errors.push(e) })
      const res = await http(app).get(
        '/auth/callback?error=access_denied&error_description=%3Cscript%3Ealert(1)%3C%2Fscript%3E',
      )
      expect(res.status).toBe(400)
      expect(res.body).toEqual({ error: 'authentication_failed' })
      expect(res.text).not.toContain('script')
      expect(errors).toHaveLength(1)
      expect((errors[0] as Error).name).toBe('CallbackError')
    })

    it('still answers when onError throws', async () => {
      const app = buildApp({
        ...TEST_OPTIONS,
        onError: () => {
          throw new Error('logger down')
        },
      })
      const res = await http(app).get('/auth/callback?error=access_denied')
      expect(res.status).toBe(400)
    })

    it('answers 500 (generic body) when the token endpoint fails', async () => {
      const app = buildApp()
      const login = await http(app).get('/auth/login')
      const authUrl = new URL(login.headers.location as string)
      mock.tokenErrorStatus = 400
      const res = await http(app)
        .get(`/auth/callback?code=c&state=${authUrl.searchParams.get('state')}`)
        .set('Cookie', cookieHeader(setCookies(login)))
      expect(res.status).toBe(500)
      expect(res.body).toEqual({ error: 'authentication_failed' })
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it('rejects an id_token with a wrong nonce', async () => {
      const app = buildApp()
      const login = await http(app).get('/auth/login')
      const state = new URL(login.headers.location as string).searchParams.get('state')
      mock.idTokenOverrides = { nonce: 'attacker-nonce' }
      const res = await http(app)
        .get(`/auth/callback?code=c&state=${state}`)
        .set('Cookie', cookieHeader(setCookies(login)))
      expect(res.status).toBe(500)
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it('splits an oversized session into chunk cookies and reads them back', async () => {
      const app = buildApp()
      const big = 'x'.repeat(1500)
      mock.idTokenOverrides = { pad: big }
      const { callback, session } = await completeLogin(app, mock)
      const lines = setCookies(callback)
      expect(findCookie(lines, '__ssojet_session.0')).toBeDefined()
      expect(findCookie(lines, '__ssojet_session.1')).toBeDefined()
      expect(findCookie(lines, '__ssojet_session')).toBeUndefined()
      for (const l of lines.filter((x) => x.startsWith('__ssojet_session.'))) {
        expect(l).toContain('HttpOnly')
        expect(l).toContain('SameSite=Lax')
      }
      const res = await http(app).get('/me').set('Cookie', session)
      expect(res.body.auth).toBe(true)
      expect((res.body.user as { pad: string }).pad).toHaveLength(1500)
    })

    it('replaces an old single cookie with chunks, and old chunks with a single cookie', async () => {
      const app = buildApp()
      const big = 'x'.repeat(1500)
      mock.idTokenOverrides = { pad: big }
      const first = await completeLogin(app, mock)
      // A later, small login while old chunk cookies are present: chunks must be cleared.
      mock.idTokenOverrides = {}
      const login = await http(app).get('/auth/login')
      const authUrl = new URL(login.headers.location as string)
      mock.idTokenOverrides = { nonce: authUrl.searchParams.get('nonce') }
      const cb = await http(app)
        .get(`/auth/callback?code=c&state=${authUrl.searchParams.get('state')}`)
        .set('Cookie', `${first.session}; ${cookieHeader(setCookies(login))}`)
      const lines = setCookies(cb)
      expect(findCookie(lines, '__ssojet_session')).not.toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(findCookie(lines, '__ssojet_session.0')).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(findCookie(lines, '__ssojet_session.1')).toMatch(/Expires=Thu, 01 Jan 1970/)

      // And the reverse: a single cookie present, then an oversized login.
      const small = cookieHeader(lines)
      mock.idTokenOverrides = { pad: big }
      const login2 = await http(app).get('/auth/login')
      const authUrl2 = new URL(login2.headers.location as string)
      mock.idTokenOverrides = { pad: big, nonce: authUrl2.searchParams.get('nonce') }
      const cb2 = await http(app)
        .get(`/auth/callback?code=c&state=${authUrl2.searchParams.get('state')}`)
        .set('Cookie', `${small}; ${cookieHeader(setCookies(login2))}`)
      const lines2 = setCookies(cb2)
      expect(findCookie(lines2, '__ssojet_session')).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(findCookie(lines2, '__ssojet_session.0')).not.toMatch(/Expires=Thu, 01 Jan 1970/)
    })

    it('clears stale higher-numbered chunks when the new session needs fewer', async () => {
      const app = buildApp()
      const huge = 'y'.repeat(3200)
      mock.idTokenOverrides = { pad: huge }
      const first = await completeLogin(app, mock)
      const firstCount = setCookies(first.callback).filter((l) =>
        l.startsWith('__ssojet_session.'),
      ).length
      expect(firstCount).toBeGreaterThanOrEqual(3)
      const medium = 'x'.repeat(1500)
      const login = await http(app).get('/auth/login')
      const authUrl = new URL(login.headers.location as string)
      mock.idTokenOverrides = { pad: medium, nonce: authUrl.searchParams.get('nonce') }
      const cb = await http(app)
        .get(`/auth/callback?code=c&state=${authUrl.searchParams.get('state')}`)
        .set('Cookie', `${first.session}; ${cookieHeader(setCookies(login))}`)
      const lines = setCookies(cb)
      const stale = lines.filter(
        (l) =>
          l.startsWith(`__ssojet_session.${firstCount - 1}=`) && /Expires=Thu, 01 Jan 1970/.test(l),
      )
      expect(stale).toHaveLength(1)
    })
  })

  describe('GET /auth/logout', () => {
    it('clears the session and transaction cookies and redirects locally by default', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/logout').set('Cookie', session)
      expect(res.status).toBe(302)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
      expect(res.headers['cache-control']).toBe('no-store')
      const lines = setCookies(res)
      expect(findCookie(lines, '__ssojet_session')).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(findCookie(lines, '__ssojet_session')).toContain('HttpOnly')
      expect(findCookie(lines, '__ssojet_tx')).toMatch(/Expires=Thu, 01 Jan 1970/)
    })

    it('honours a safe returnTo', async () => {
      const res = await http(buildApp()).get('/auth/logout?returnTo=%2Fgoodbye')
      expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
    })

    it.each(['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)'])(
      'collapses an unsafe logout returnTo (%s) to /',
      async (returnTo) => {
        const res = await http(buildApp()).get('/auth/logout').query({ returnTo })
        expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
      },
    )

    it('clears chunk cookies that were sent', async () => {
      const app = buildApp()
      const res = await http(app)
        .get('/auth/logout')
        .set('Cookie', '__ssojet_session.0=a; __ssojet_session.1=b; other=keep')
      const lines = setCookies(res)
      expect(findCookie(lines, '__ssojet_session.0')).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(findCookie(lines, '__ssojet_session.1')).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(findCookie(lines, 'other')).toBeUndefined()
    })

    it('works for an anonymous caller', async () => {
      const res = await http(buildApp()).get('/auth/logout')
      expect(res.status).toBe(302)
    })

    it('treats an invalid session cookie as anonymous and still clears it', async () => {
      const res = await http(buildApp()).get('/auth/logout').set('Cookie', '__ssojet_session=junk')
      expect(res.status).toBe(302)
      expect(findCookie(setCookies(res), '__ssojet_session')).toMatch(/Expires=Thu, 01 Jan 1970/)
    })

    it('redirects to the IdP end_session_endpoint with id_token_hint when advertised', async () => {
      mock.supportsEndSession = true
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/logout?returnTo=%2Fbye').set('Cookie', session)
      const url = new URL(res.headers.location as string)
      expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}oidc/logout`)
      expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${APP_BASE_URL}/bye`)
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID)
      expect(url.searchParams.get('id_token_hint')).toBeTruthy()
      expect(findCookie(setCookies(res), '__ssojet_session')).toMatch(/Expires=Thu, 01 Jan 1970/)
    })

    it('sends no id_token_hint for an anonymous caller', async () => {
      mock.supportsEndSession = true
      const res = await http(buildApp()).get('/auth/logout')
      expect(new URL(res.headers.location as string).searchParams.has('id_token_hint')).toBe(false)
    })
  })

  describe('GET /auth/session', () => {
    it('returns the logged-out shape with no cookie', async () => {
      const res = await http(buildApp()).get('/auth/session')
      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toMatch(/application\/json/)
      expect(res.body).toEqual({ isAuthenticated: false, user: null })
    })

    it('is never cached and varies on Cookie', async () => {
      const res = await http(buildApp()).get('/auth/session')
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers.vary).toMatch(/Cookie/)
    })

    it('returns the logged-in shape and no tokens', async () => {
      const app = buildApp()
      mock.tokenResponse = {
        ...mock.tokenResponse,
        access_token: 'SECRET-ACCESS-TOKEN',
        refresh_token: 'SECRET-REFRESH-TOKEN',
      }
      mock.idTokenOverrides = { groups: ['admins'] }
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/session').set('Cookie', session)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        isAuthenticated: true,
        user: {
          sub: 'user-1',
          email: 'user@example.com',
          name: 'Test User',
          claims: expect.objectContaining({
            sub: 'user-1',
            email: 'user@example.com',
            groups: ['admins'],
            iss: ISSUER,
          }),
        },
        expiresAt: expect.any(Number),
      })
      expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'isAuthenticated', 'user'])
      expect(Object.keys(res.body.user).sort()).toEqual(['claims', 'email', 'name', 'sub'])
      const raw = res.text
      expect(raw).not.toContain('SECRET-ACCESS-TOKEN')
      expect(raw).not.toContain('SECRET-REFRESH-TOKEN')
      expect(raw).not.toContain('accessToken')
      expect(raw).not.toContain('refreshToken')
      expect(raw).not.toContain('idToken')
      expect(raw).not.toContain('"nonce"')
      const nowSec = Math.floor(Date.now() / 1000)
      expect(res.body.expiresAt).toBeGreaterThan(nowSec)
      expect(res.body.expiresAt).toBeLessThanOrEqual(nowSec + 3600)
    })

    it('uses null for missing email and name', async () => {
      const app = buildApp()
      mock.idTokenOverrides = { email: undefined, name: undefined }
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/session').set('Cookie', session)
      expect(res.body.user.email).toBeNull()
      expect(res.body.user.name).toBeNull()
    })

    it('returns logged-out for a garbage cookie', async () => {
      const res = await http(buildApp()).get('/auth/session').set('Cookie', '__ssojet_session=junk')
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ isAuthenticated: false, user: null })
    })

    it('returns logged-out for a session sealed with an unknown key', async () => {
      const foreignKey = new SSOJetClient({
        domain: DOMAIN,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        appBaseUrl: APP_BASE_URL,
        sessionSecrets: ['some-other-secret-that-is-32-chars-long!'],
      })
      const sealed = await foreignKey.sealSession({
        user: { sub: 'x', iss: ISSUER },
        accessToken: 'a',
        idToken: 'i',
        expiresAt: Math.floor(Date.now() / 1000) + 100,
      })
      const res = await http(buildApp())
        .get('/auth/session')
        .set('Cookie', `__ssojet_session=${sealed}`)
      expect(res.body).toEqual({ isAuthenticated: false, user: null })
    })

    it('returns logged-out for a session issued for a different tenant', async () => {
      const sealed = await client().sealSession({
        user: { sub: 'x', iss: 'https://other-tenant.auth.ssojet.com/' },
        accessToken: 'a',
        idToken: 'i',
        expiresAt: Math.floor(Date.now() / 1000) + 100,
      })
      const res = await http(buildApp())
        .get('/auth/session')
        .set('Cookie', `__ssojet_session=${sealed}`)
      expect(res.body).toEqual({ isAuthenticated: false, user: null })
    })

    it('returns logged-out once the session cookie has expired', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + 25 * 3600 * 1000)
      const res = await http(app).get('/auth/session').set('Cookie', session)
      expect(res.body).toEqual({ isAuthenticated: false, user: null })
    })

    it('still returns logged-in when only the access token has expired (refreshable session)', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + 2 * 3600 * 1000)
      const res = await http(app).get('/auth/session').set('Cookie', session)
      expect(res.body.isAuthenticated).toBe(true)
      expect(res.body.expiresAt).toBeLessThan(Math.floor(Date.now() / 1000))
    })

    it('accepts a session sealed under a retired key (rotation)', async () => {
      const app = buildApp({ ...TEST_OPTIONS, sessionSecrets: [SESSION_KEY, OLD_SESSION_KEY] })
      const old = client({ ...TEST_OPTIONS, sessionSecrets: [OLD_SESSION_KEY] })
      const sealed = await old.sealSession({
        user: { sub: 'u9', iss: ISSUER },
        accessToken: 'a',
        idToken: 'i',
        expiresAt: Math.floor(Date.now() / 1000) + 100,
      })
      const res = await http(app).get('/auth/session').set('Cookie', `__ssojet_session=${sealed}`)
      expect(res.body.isAuthenticated).toBe(true)
      expect(res.body.user.sub).toBe('u9')
    })

    it('does not handle non-GET methods', async () => {
      const res = await http(buildApp()).post('/auth/session')
      expect(res.status).toBe(404)
    })
  })

  describe('request context', () => {
    it('exposes an anonymous context when there is no cookie', async () => {
      const res = await http(buildApp()).get('/me')
      expect(res.body).toEqual({ user: null, auth: false })
    })

    it('parses quoted and percent-encoded cookie values and ignores malformed ones', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const value = session.split('=')[1] as string
      const res = await http(app)
        .get('/me')
        .set('Cookie', `junk; =x; bad=%E0%A4%A; __ssojet_session="${value}"`)
      expect(res.body.auth).toBe(true)
    })

    it('works when the middleware is mounted in a Router at the root', async () => {
      const app = create()
      const router = create.Router()
      router.use(ssojet(TEST_OPTIONS))
      router.get('/me', (req, res) => {
        res.json({ auth: req.ssojet.isAuthenticated })
      })
      app.use(router)
      const login = await http(app).get('/auth/login')
      expect(login.status).toBe(302)
      expect((await http(app).get('/me')).body).toEqual({ auth: false })
      expect((await http(app).get('/auth/session')).body).toEqual({
        isAuthenticated: false,
        user: null,
      })
    })

    it('leaves non-auth paths to the rest of the app', async () => {
      const res = await http(buildApp()).get('/')
      expect(res.text).toBe('home')
      const missing = await http(buildApp()).get('/auth/other')
      expect(missing.status).toBe(404)
    })
  })

  describe('failure handling', () => {
    it('forwards discovery failures on /auth/login to the Express error handler', async () => {
      restore()
      const original = globalThis.fetch
      globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch
      try {
        clearDiscoveryCache()
        const res = await http(buildApp()).get('/auth/login')
        expect(res.status).toBe(500)
      } finally {
        globalThis.fetch = original
        restore = mock.install()
      }
    })
  })
})
