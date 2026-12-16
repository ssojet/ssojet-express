import type { IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import { clearDiscoveryCache, clearJwksCache } from '@ssojet/server-js'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ssojet } from '../src/index.js'
import {
  BodyTooLargeError,
  isSameOriginRequest,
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

describe('isSameOriginRequest', () => {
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
    expect(isSameOriginRequest(headers, app)).toBe(expected)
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

  describe('POST /auth/logout', () => {
    it.each([
      ['Sec-Fetch-Site: same-origin', { 'Sec-Fetch-Site': 'same-origin' }],
      ['Sec-Fetch-Site: none', { 'Sec-Fetch-Site': 'none' }],
      ['a same-origin Origin', { Origin: APP_BASE_URL }],
      ['a same-origin Referer', { Referer: `${APP_BASE_URL}/account` }],
    ])('logs out and redirects 303 with %s', async (_name, headers) => {
      const app = buildApp()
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
      const app = buildApp()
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
      const res = await http(buildApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fgoodbye')
      expect(res.status).toBe(303)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
    })

    it('reads returnTo from the query string', async () => {
      const res = await http(buildApp())
        .post('/auth/logout?returnTo=%2Fgoodbye')
        .set('Origin', APP_BASE_URL)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
    })

    it('prefers the form field over the query string', async () => {
      const res = await http(buildApp())
        .post('/auth/logout?returnTo=%2Fquery')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fform')
      expect(res.headers.location).toBe(`${APP_BASE_URL}/form`)
    })

    it('uses a body the app already parsed with express.urlencoded()', async () => {
      const app = buildApp(TEST_OPTIONS, (a) => a.use(express.urlencoded({ extended: false })))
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
        const form = await http(buildApp())
          .post('/auth/logout')
          .set('Origin', APP_BASE_URL)
          .type('form')
          .send(new URLSearchParams({ returnTo }).toString())
        expect(form.status).toBe(303)
        expect(form.headers.location).toBe(`${APP_BASE_URL}/`)
        const query = await http(buildApp())
          .post('/auth/logout')
          .query({ returnTo })
          .set('Origin', APP_BASE_URL)
        expect(query.headers.location).toBe(`${APP_BASE_URL}/`)
      },
    )

    it('ignores a repeated returnTo form field', async () => {
      const res = await http(buildApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send('returnTo=%2Fa&returnTo=%2Fb')
      expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
    })

    it('accepts an empty body and a non-form body', async () => {
      const empty = await http(buildApp()).post('/auth/logout').set('Origin', APP_BASE_URL)
      expect(empty.status).toBe(303)
      const json = await http(buildApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .send({ returnTo: '/ignored' })
      expect(json.status).toBe(303)
      expect(json.headers.location).toBe(`${APP_BASE_URL}/`)
    })

    it('refuses a form body over the size cap with 413', async () => {
      const res = await http(buildApp())
        .post('/auth/logout')
        .set('Origin', APP_BASE_URL)
        .type('form')
        .send(`returnTo=%2Fx&pad=${'a'.repeat(5000)}`)
      expect(res.status).toBe(413)
      expect(findCookie(setCookies(res), '__ssojet_session')).toBeUndefined()
    })

    it('redirects to the IdP end_session_endpoint when advertised', async () => {
      mock.supportsEndSession = true
      const app = buildApp()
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
      await http(buildApp()).post('/auth/logout').set('Origin', APP_BASE_URL)
      expect(warn).not.toHaveBeenCalled()
    })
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

    it('warns once per process, with no user data', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      await http(app).get('/auth/logout?returnTo=%2Fsecret-path').set('Cookie', session)
      await http(app).get('/auth/logout')
      await http(buildApp()).get('/auth/logout')
      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]?.[0])
      expect(message).toContain('deprecated')
      expect(message).toContain('allowGet: false')
      expect(message).not.toContain('secret-path')
      expect(message).not.toContain('__ssojet_session')
    })

    it('can be silenced with warnOnGet: false', async () => {
      const res = await http(buildApp({ ...TEST_OPTIONS, logout: { warnOnGet: false } })).get(
        '/auth/logout',
      )
      expect(res.status).toBe(302)
      expect(warn).not.toHaveBeenCalled()
    })
  })
})
