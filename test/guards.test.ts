import { clearDiscoveryCache, clearJwksCache } from '@ssojet/server-js'
import type { RequestHandler } from 'express'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import type { SSOJetRequestContext } from '../src/index.js'
import { claimEquals, claimIncludes, requiresAuth, ssojet } from '../src/index.js'
import { completeLogin, EXPRESS_VERSIONS, http, TEST_OPTIONS } from './helpers.js'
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

const ok: RequestHandler = (req, res) => {
  res.json({ sub: req.ssojet.user?.sub })
}

describe.each(EXPRESS_VERSIONS)('guards on $name', ({ create }) => {
  function buildApp() {
    const app = create()
    app.use(ssojet(TEST_OPTIONS))
    app.get('/profile', requiresAuth(), ok)
    app.post('/profile', requiresAuth(), ok)
    app.get('/admin', requiresAuth(), claimEquals('role', 'admin'), ok)
    app.get('/groups', requiresAuth(), claimIncludes('groups', 'eng', 'ops'), ok)
    app.get('/scoped', requiresAuth(), claimIncludes('scp', 'read', 'write'), ok)
    app.get('/any-group', requiresAuth(), claimIncludes('groups'), ok)
    app.get('/any-group-open', claimIncludes('groups'), ok)
    const sub = create.Router()
    sub.get('/deep', requiresAuth(), ok)
    app.use('/api/v1', sub)
    return app
  }

  describe('requiresAuth()', () => {
    it('redirects a browser navigation to /auth/login with the encoded returnTo', async () => {
      const res = await http(buildApp()).get('/profile?tab=a&x=1').set('Accept', 'text/html,*/*')
      expect(res.status).toBe(302)
      expect(res.headers.location).toBe(
        `/auth/login?returnTo=${encodeURIComponent('/profile?tab=a&x=1')}`,
      )
    })

    it('keeps the full mounted path in returnTo for sub-routers', async () => {
      const res = await http(buildApp()).get('/api/v1/deep').set('Accept', 'text/html')
      expect(res.headers.location).toBe(
        `/auth/login?returnTo=${encodeURIComponent('/api/v1/deep')}`,
      )
    })

    it('redirects HEAD navigations too', async () => {
      const res = await http(buildApp()).head('/profile').set('Accept', 'text/html')
      expect(res.status).toBe(302)
    })

    it('answers 401 JSON to API clients', async () => {
      const res = await http(buildApp()).get('/profile').set('Accept', 'application/json')
      expect(res.status).toBe(401)
      expect(res.body).toEqual({ error: 'unauthorized' })
    })

    it('answers 401 JSON when there is no Accept header at all', async () => {
      const res = await http(buildApp()).get('/profile').set('Accept', '')
      expect(res.status).toBe(401)
    })

    it('answers 401 for a non-GET request even from a browser', async () => {
      const res = await http(buildApp()).post('/profile').set('Accept', 'text/html')
      expect(res.status).toBe(401)
      expect(res.body).toEqual({ error: 'unauthorized' })
    })

    it('rejects an invalid session cookie', async () => {
      const res = await http(buildApp())
        .get('/profile')
        .set('Accept', 'application/json')
        .set('Cookie', '__ssojet_session=junk')
      expect(res.status).toBe(401)
    })

    it('lets an authenticated request through', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/profile').set('Cookie', session)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ sub: 'user-1' })
      const post = await http(app).post('/profile').set('Cookie', session)
      expect(post.status).toBe(200)
    })

    it('fails closed when ssojet() was never mounted', async () => {
      const app = create()
      app.get('/profile', requiresAuth(), ok)
      const res = await http(app).get('/profile').set('Accept', 'application/json')
      expect(res.status).toBe(401)
    })
  })

  describe('claimEquals()', () => {
    it('allows a matching claim', async () => {
      mock.idTokenOverrides = { role: 'admin' }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/admin').set('Cookie', session)).status).toBe(200)
    })

    it('forbids a different value', async () => {
      mock.idTokenOverrides = { role: 'member' }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/admin').set('Cookie', session)
      expect(res.status).toBe(403)
      expect(res.body).toEqual({ error: 'forbidden' })
    })

    it('forbids a missing claim', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/admin').set('Cookie', session)).status).toBe(403)
    })

    it('uses strict equality (no type coercion)', async () => {
      mock.idTokenOverrides = { level: 1 }
      const app = create()
      app.use(ssojet(TEST_OPTIONS))
      app.get('/n', requiresAuth(), claimEquals('level', '1'), ok)
      app.get('/y', requiresAuth(), claimEquals('level', 1), ok)
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/n').set('Cookie', session)).status).toBe(403)
      expect((await http(app).get('/y').set('Cookie', session)).status).toBe(200)
    })

    it('forbids an anonymous request when used without requiresAuth()', async () => {
      const app = create()
      app.use(ssojet(TEST_OPTIONS))
      app.get('/admin', claimEquals('role', 'admin'), ok)
      expect((await http(app).get('/admin')).status).toBe(403)
    })
  })

  describe('claimIncludes()', () => {
    it('allows when an array claim contains every value', async () => {
      mock.idTokenOverrides = { groups: ['eng', 'ops', 'x'] }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/groups').set('Cookie', session)).status).toBe(200)
    })

    it('forbids when one value is missing', async () => {
      mock.idTokenOverrides = { groups: ['eng'] }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      const res = await http(app).get('/groups').set('Cookie', session)
      expect(res.status).toBe(403)
      expect(res.body).toEqual({ error: 'forbidden' })
    })

    it('treats a space-separated string claim as a list', async () => {
      mock.idTokenOverrides = { scp: 'read write admin' }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/scoped').set('Cookie', session)).status).toBe(200)
    })

    it('does not substring-match inside a string claim', async () => {
      mock.idTokenOverrides = { scp: 'reader writer' }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/scoped').set('Cookie', session)).status).toBe(403)
    })

    it('forbids when the claim is absent or not a list/string', async () => {
      mock.idTokenOverrides = { groups: 42 }
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/groups').set('Cookie', session)).status).toBe(403)
      expect((await http(app).get('/scoped').set('Cookie', session)).status).toBe(403)
    })

    it('with no values required, passes any authenticated user', async () => {
      const app = buildApp()
      const { session } = await completeLogin(app, mock)
      expect((await http(app).get('/any-group').set('Cookie', session)).status).toBe(200)
    })

    it('forbids an anonymous request even with no values required', async () => {
      expect((await http(buildApp()).get('/any-group-open')).status).toBe(403)
    })
  })

  it('treats a request with no Accept header as a non-browser client', () => {
    let status = 0
    const res = {
      status(n: number) {
        status = n
        return this
      },
      json() {},
    }
    requiresAuth()({ method: 'GET', headers: {} } as never, res as never, () => {})
    expect(status).toBe(401)
  })

  it('types req.ssojet through declaration merging', () => {
    const handler: RequestHandler = (req) => {
      expectTypeOf(req.ssojet).toEqualTypeOf<SSOJetRequestContext>()
      expectTypeOf(req.ssojet.isAuthenticated).toBeBoolean()
    }
    expect(handler).toBeTypeOf('function')
  })
})
