import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export const DOMAIN = 'test-tenant.auth.ssojet.com'
export const ISSUER = `https://${DOMAIN}/`
export const CLIENT_ID = 'client-abc'
export const CLIENT_SECRET = 'secret-xyz'
export const SESSION_KEY = 'a-session-secret-at-least-32-characters!!'
export const OLD_SESSION_KEY = 'an-older-session-secret-32-chars-long!!'

export interface MockCall {
  url: string
  method: string
  body?: string
}

export interface MockIdp {
  /** Replaces globalThis.fetch and returns a restore function. */
  install(): () => void
  /** Extra claims for the id_token issued by the token endpoint. */
  idTokenOverrides: Record<string, unknown>
  /** Fields merged into the token endpoint response (access_token, expires_in...). */
  tokenResponse: Record<string, unknown>
  /** When set, the token endpoint answers with this status and an error body. */
  tokenErrorStatus: number | undefined
  supportsEndSession: boolean
  calls: MockCall[]
  tokenCalls(): URLSearchParams[]
}

/** RSA key generation is slow; one key pair serves the whole test run. */
const keys = generateKeyPair('RS256', { extractable: true })

/** A minimal OIDC provider: discovery, JWKS and token endpoint, served through fetch. */
export async function createMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = await keys
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }

  const mock: MockIdp = {
    idTokenOverrides: {},
    supportsEndSession: false,
    tokenErrorStatus: undefined,
    calls: [],
    tokenResponse: {
      access_token: 'at-1',
      refresh_token: 'rt-1',
      token_type: 'Bearer',
      expires_in: 3600,
    },
    install: () => () => {},
    tokenCalls: () =>
      mock.calls
        .filter((c) => c.url.endsWith('/oauth2/token') && c.body !== undefined)
        .map((c) => new URLSearchParams(c.body)),
  }

  async function issueIdToken(overrides: Record<string, unknown>): Promise<string> {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      nonce: 'test-nonce',
      email: 'user@example.com',
      name: 'Test User',
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setSubject('user-1')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey)
  }

  mock.install = () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : init?.body?.toString()
      mock.calls.push({ url, method, ...(body !== undefined ? { body } : {}) })
      const json = (d: unknown, status = 200) =>
        new Response(JSON.stringify(d), {
          status,
          headers: { 'content-type': 'application/json' },
        })

      if (url.endsWith('/.well-known/openid-configuration')) {
        return json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}authorize`,
          token_endpoint: `${ISSUER}oauth2/token`,
          userinfo_endpoint: `${ISSUER}userinfo`,
          jwks_uri: `${ISSUER}.well-known/jwks.json`,
          code_challenge_methods_supported: ['S256'],
          id_token_signing_alg_values_supported: ['RS256'],
          ...(mock.supportsEndSession ? { end_session_endpoint: `${ISSUER}oidc/logout` } : {}),
        })
      }
      if (url.endsWith('/.well-known/jwks.json')) return json({ keys: [jwk] })
      if (url.endsWith('/oauth2/token')) {
        if (mock.tokenErrorStatus !== undefined) {
          return json({ error: 'invalid_grant' }, mock.tokenErrorStatus)
        }
        return json({ ...mock.tokenResponse, id_token: await issueIdToken(mock.idTokenOverrides) })
      }
      return json({ error: 'not_found' }, 404)
    }) as typeof fetch
    return () => {
      globalThis.fetch = original
    }
  }

  return mock
}
