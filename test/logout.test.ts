import type { IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import { clearDiscoveryCache, clearJwksCache } from '@ssojet/server-js'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigError, ssojet } from '../src/index.js'
import {
  BodyTooLargeError,
  isAllowedLogoutRequest,
  parseTrustedOrigins,
  readLimitedBody,
  resetGetLogoutWarning,
} from '../src/logout.js'
import {
  APP_BASE_URL,
  completeLogin,
  EXPRESS_VERSIONS,
  findCookie,
  http,
  setCookies,
  TEST_OPTIONS,
} from './helpers.js'
import { CLIENT_ID, createMockIdp, ISSUER, type MockIdp } from './mock-idp.js'

let mock: MockIdp
let restore: () => void
let warn: ReturnType<typeof vi.spyOn>

const CLEARED = /Expires=Thu, 01 Jan 1970/

beforeEach(async () => {
  clearDiscoveryCache()
  clearJwksCache()
  mock = await createMockIdp()
  restore = mock.install()
  resetGetLogoutWarning()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  restore()
  warn.mockRestore()
})

describe('isAllowedLogoutRequest', () => {
  const app = 'https://myapp.com'
  it.each([
    [{ 'sec-fetch-site': 'same-origin' }, true],
    [{ 'sec-fetch-site': 'none' }, true],
    [{ 'sec-fetch-site': 'same-site' }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': 'cross-site', origin: app }, false],
    [{ origin: app }, true],
    [{ origin: 'https://myapp.com:443' }, true],
    [{ origin: 'https://evil.com' }, false],
    [{ origin: 'http://myapp.com' }, false],
    [{ origin: 'null' }, false],
    [{ origin: 'https://evil.com', referer: `${app}/page` }, false],
    [{ referer: `${app}/settings?x=1` }, true],
    [{ referer: 'https://evil.com/' }, false],
    [{ referer: 'not a url' }, false],
    [{ origin: [app, app] }, false],
    [{}, false],
  ])('%j -> %s', (headers, expected) => {
    expect(isAllowedLogoutRequest(headers, app)).toBe(expected)
  })

  const trusted = new Set(['https://spa.example.com'])
  it.each([
    [{ 'sec-fetch-site': 'cross-site', origin: 'https://spa.example.com' }, true],
    [{ 'sec-fetch-site': 'same-site', origin: 'https://spa.example.com' }, true],
    [{ 'sec-fetch-site': 'cross-site', origin: 'https://evil.com' }, false],
    [{ 'sec-fetch-site': 'cross-site', origin: app }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': 'cross-site', referer: 'https://spa.example.com/' }, false],
    [{ origin: 'https://spa.example.com' }, true],
    [{ origin: app }, true],
    [{ origin: 'https://evil.com' }, false],
    [{ referer: 'https://spa.example.com/account' }, true],
    [{ referer: 'https://evil.com/' }, false],
  ])('with trustedOrigins: %j -> %s', (headers, expected) => {
    expect(isAllowedLogoutRequest(headers, app, trusted)).toBe(expected)
  })
})

describe('parseTrustedOrigins', () => {
  it('accepts bare https origins and http on localhost', () => {
    const list = [
      'https://app.example.com',
      'https://app.example.com:8443',
      'http://localhost:5173',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
    ]
    expect([...parseTrustedOrigins(list)]).toEqual(list)
    expect(parseTrustedOrigins(undefined).size).toBe(0)
  })

  it.each([
    'https://app.example.com/',
    'https://app.example.com/path',
    'https://app.example.com?x=1',
    'https://user@app.example.com',
    'HTTPS://APP.EXAMPLE.COM',
    'http://app.example.com',
    'app.example.com',
    'not a url',
    '',
    '*',
  ])('rejects %j with a ConfigError naming it', (entry) => {
    expect(() => parseTrustedOrigins([entry])).toThrow(ConfigError)
    expect(() => parseTrustedOrigins([entry])).toThrow(JSON.stringify(entry))
  })
})

describe('readLimitedBody', () => {
  function stream(headers: Record<string, string> = {}) {
    const s = new PassThrough() as PassThrough & { headers: Record<string, string> }
    s.headers = headers
    return s
  }
  const read = (s: ReturnType<typeof stream>, limit: number) =>
    readLimitedBody(s as unknown as IncomingMessage, limit)

  it('reads a body under the limit', async () => {
    const s = stream()
    const body = read(s, 10)
    s.end('abc')
    await expect(body).resolves.toBe('abc')
  })

  it('rejects a declared Content-Length over the limit without reading', async () => {
    await expect(read(stream({ 'content-length': '11' }), 10)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    )
  })

  it('rejects a streamed (chunked) body once it passes the limit', async () => {
    const s = stream()
    const body = read(s, 10)
    s.write('123456')
    s.write('7890123')
    await expect(body).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  it('rejects on a stream error', async () => {
    const s = stream()
    const body = read(s, 10)
    s.destroy(new Error('aborted'))
    await expect(body).rejects.toThrow('aborted')
  })
})

describe.each(EXPRESS_VERSIONS)('$name', ({ create }) => {
  function buildApp(options = TEST_OPTIONS, setup?: (app: ReturnType<typeof express>) => void) {
    const app = create() as ReturnType<typeof express>
    setup?.(app)
    app.use(ssojet(options))
    app.get('/', (_req, res) => {
      res.send('home')
    })
    return app
  }

  function postApp(
    logout: NonNullable<typeof TEST_OPTIONS.logout> = {},
    setup?: (app: ReturnType<typeof express>) => void,
  ) {
    return buildApp({ ...TEST_OPTIONS, logout: { handlePost: true, ...logout } }, setup)
  }

  describe('POST /auth/logout with handlePost: true', () => {
    it.each([
      ['Sec-Fetch-Site: same-origin', { 'Sec-Fetch-Site': 'same-origin' }],
      ['Sec-Fetch-Site: none', { 'Sec-Fetch-Site': 'none' }],
      ['a same-origin Origin', { Origin: APP_BASE_URL }],
      ['a same-origin Referer', { Referer: `${APP_BASE_URL}/account` }],
    ])('logs out and redirects 303 with %s', async (_name, headers) => {
      const app = postApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).post('/auth/logout').set(headers).set('Cookie', session)
      expect(res.status).toBe(303)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
      expect(res.headers['cache-control']).toBe('no-store')
      const lines = setCookies(res)
      expect(findCookie(lines, '__ssojet_session')).toMatch(CLEARED)
      expect(findCookie(lines, '__ssojet_tx')).toMatch(CLEARED)
    })

    it.each([
      ['a cross-site Origin', { Origin: 'https://evil.com' }],
      ['Sec-Fetch-Site: cross-site', { 'Sec-Fetch-Site': 'cross-site' }],
      ['Sec-Fetch-Site: same-site', { 'Sec-Fetch-Site': 'same-site' }],
      ['Origin: null', { Origin: 'null' }],
      ['a cross-site Referer', { Referer: 'https://evil.com/page' }],
      ['no origin headers', {}],
    ])('refuses %s with 403 and leaves the session alone', async (_name, headers) => {
      const app = postApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app)
        .post('/auth/logout')
        .set(headers)
        .set('Cookie', session)
        .type('form')
        .send('returnTo=%2Fbye')
      expect(res.status).toBe(403)
      expect(res.body).toEqual({ error: 'forbidden' })
      expect(res.headers.location).toBeUndefined()
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
      // The session still works.
      const me = await http(app).get('/auth/session').set('Cookie', session)
      expect(me.body.isAuthenticated).toBe(true)
    })

    it('reads returnTo from a urlencoded form field', async () => {
      const res = await http(postApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fgoodbye')
      expect(res.status).toBe(303)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
    })

    it('reads returnTo from the query string', async () => {
      const res = await http(postApp())
        .post('/auth/logout?returnTo=%2Fgoodbye')
        .set('Origin', APP_BASE_URL)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
    })

    it('prefers the form field over the query string', async () => {
      const res = await http(postApp())
        .post('/auth/logout?returnTo=%2Fquery')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fform')
      expect(res.headers.location).toBe(`${APP_BASE_URL}/form`)
    })

    it('uses a body the app already parsed with express.urlencoded()', async () => {
      const app = postApp({}, (a) => a.use(express.urlencoded({ extended: false })))
      const res = await http(app)
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fparsed')
      expect(res.status).toBe(303)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/parsed`)
    })

    it.each(['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)'])(
      'collapses a hostile returnTo (%s) to /',
      async (returnTo) => {
        const form = await http(postApp())
          .post('/auth/logout')
          .set('Origin', APP_BASE_URL)
          .type('form')
          .send(new URLSearchParams({ returnTo }).toString())
        expect(form.status).toBe(303)
        expect(form.headers.location).toBe(`${APP_BASE_URL}/`)
        const query = await http(postApp())
          .post('/auth/logout')
          .query({ returnTo })
          .set('Origin', APP_BASE_URL)
        expect(query.headers.location).toBe(`${APP_BASE_URL}/`)
      },
    )

    it('ignores a repeated returnTo form field', async () => {
      const res = await http(postApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fa&returnTo=%2Fb')
      expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
    })

    it('accepts an empty body and a non-form body', async () => {
      const empty = await http(postApp()).post('/auth/logout').set('Origin', APP_BASE_URL)
      expect(empty.status).toBe(303)
      const json = await http(postApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .send({ returnTo: '/ignored' })
      expect(json.status).toBe(303)
      expect(json.headers.location).toBe(`${APP_BASE_URL}/`)
    })

    it('refuses a form body over the size cap with 413', async () => {
      const res = await http(postApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send(`returnTo=%2Fx&pad=${'a'.repeat(5000)}`)
      expect(res.status).toBe(413)
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it('redirects to the IdP end_session_endpoint when advertised', async () => {
      mock.supportsEndSession = true
      const app = postApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app)
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .set('Cookie', session)
        .type('form')
        .send('returnTo=%2Fbye')
      expect(res.status).toBe(303)
      const url = new URL(res.headers.location as string)
      expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}oidc/logout`)
      expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${APP_BASE_URL}/bye`)
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID)
      expect(url.searchParams.get('id_token_hint')).toBeTruthy()
    })

    it('is served when GET logout is disabled', async () => {
      const res = await http(buildApp({ ...TEST_OPTIONS, logout: { allowGet: false } }))
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
      expect(res.status).toBe(303)
    })

    it('does not print the GET deprecation warning', async () => {
      await http(postApp({ warnOnGet: true }))
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
      expect(warn).not.toHaveBeenCalled()
    })
  })

  describe('POST /auth/logout with default options', () => {
    it('backward compatibility: an app-defined POST /auth/logout still runs', async () => {
      const app = buildApp(TEST_OPTIONS, (a) => {
        a.use(ssojet(TEST_OPTIONS))
        a.post('/auth/logout', (_req, res) => {
          res.status(200).send('app-owned')
        })
      })
      const { session } = await completeLogin(app, mock)
      const res = await http(app)
        .post('/auth/logout')
        .set('Origin', 'https://evil.com')
        .set('Cookie', session)
      expect(res.status).toBe(200)
      expect(res.text).toBe('app-owned')
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it('backward compatibility: passes POST through to the app (404 when it has no route)', async () => {
      const res = await http(buildApp()).post('/auth/logout').set('Origin', APP_BASE_URL)
      expect(res.status).toBe(404)
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it('is served when allowGet is false, which implies handlePost', async () => {
      const res = await http(buildApp({ ...TEST_OPTIONS, logout: { allowGet: false } }))
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
      expect(res.status).toBe(303)
    })

    it('refuses allowGet: false with handlePost: false at startup', () => {
      expect(() =>
        ssojet({ ...TEST_OPTIONS, logout: { allowGet: false, handlePost: false } }),
      ).toThrow(ConfigError)
    })
  })

  describe('POST /auth/logout with trustedOrigins', () => {
    const SPA = 'https://spa.example.com'
    const trustedApp = () => postApp({ trustedOrigins: [SPA] })

    it.each([
      ['Sec-Fetch-Site: cross-site', { 'Sec-Fetch-Site': 'cross-site', Origin: SPA }],
      ['Sec-Fetch-Site: same-site', { 'Sec-Fetch-Site': 'same-site', Origin: SPA }],
      ['Origin only', { Origin: SPA }],
      ['Referer only', { Referer: `${SPA}/account` }],
    ])('accepts a trusted origin with %s', async (_name, headers) => {
      const app = trustedApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).post('/auth/logout').set(headers).set('Cookie', session)
      expect(res.status).toBe(303)
      expect(findCookie(setCookies(res), '__ssojet_session')).toMatch(CLEARED)
    })

    it.each([
      ['an untrusted Origin', { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.com' }],
      ['Sec-Fetch-Site: cross-site without Origin', { 'Sec-Fetch-Site': 'cross-site' }],
      [
        'a trusted Referer with Sec-Fetch-Site: cross-site',
        {
          'Sec-Fetch-Site': 'cross-site',
          Referer: `${SPA}/`,
        },
      ],
    ])('refuses %s with 403', async (_name, headers) => {
      const app = trustedApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).post('/auth/logout').set(headers).set('Cookie', session)
      expect(res.status).toBe(403)
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it.each(['https://spa.example.com/', 'http://spa.example.com', 'spa.example.com'])(
      'refuses the bad entry %s at startup',
      (entry) => {
        expect(() =>
          ssojet({ ...TEST_OPTIONS, logout: { handlePost: true, trustedOrigins: [entry] } }),
        ).toThrow(ConfigError)
      },
    )
  })

  describe('GET /auth/logout', () => {
    it('backward compatibility: still logs out by default', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/logout?returnTo=%2Fbye').set('Cookie', session)
      expect(res.status).toBe(302)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/bye`)
      expect(findCookie(setCookies(res), '__ssojet_session')).toMatch(CLEARED)
    })

    it('answers 405 with Allow: POST when allowGet is false, leaving the session alone', async () => {
      const app = buildApp({ ...TEST_OPTIONS, logout: { allowGet: false } })
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/logout').set('Cookie', session)
      expect(res.status).toBe(405)
      expect(res.headers.allow).toBe('POST')
      expect(res.headers.location).toBeUndefined()
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
      expect(warn).not.toHaveBeenCalled()
    })

    it('prints nothing by default', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/auth/logout').set('Cookie', session)
      expect(res.status).toBe(302)
      expect(warn).not.toHaveBeenCalled()
    })

    it('warns once per process with warnOnGet: true, with no user data', async () => {
      const options = { ...TEST_OPTIONS, logout: { warnOnGet: true } }
      const app = buildApp(options)
      const { session } = await completeLogin(app, mock)
      await http(app).get('/auth/logout?returnTo=%2Fsecret-path').set('Cookie', session)
      await http(app).get('/auth/logout')
      await http(buildApp(options)).get('/auth/logout')
      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]?.[0])
      expect(message).toContain('deprecated')
      expect(message).toContain('allowGet: false')
      expect(message).not.toContain('secret-path')
      expect(message).not.toContain('__ssojet_session')
    })

    it('stays silent with warnOnGet: false', async () => {
      const res = await http(buildApp({ ...TEST_OPTIONS, logout: { warnOnGet: false } })).get(
        '/auth/logout',
      )
      expect(res.status).toBe(302)
      expect(warn).not.toHaveBeenCalled()
    })
  })
})
