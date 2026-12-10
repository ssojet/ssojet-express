import { ConfigError } from '@ssojet/server-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfigInput } from '../src/config.js'
import { ssojet } from '../src/index.js'
import { TEST_OPTIONS } from './helpers.js'
import { CLIENT_ID, CLIENT_SECRET, DOMAIN, SESSION_KEY } from './mock-idp.js'

afterEach(() => vi.unstubAllEnvs())

const ENV = {
  SSOJET_DOMAIN: 'env.auth.ssojet.com',
  SSOJET_CLIENT_ID: 'env-id',
  SSOJET_CLIENT_SECRET: 'env-secret',
  APP_BASE_URL: 'https://env.example.com',
  SSOJET_SESSION_ENCRYPTION_KEY: 'env-session-key-that-is-at-least-32-chars',
}

describe('resolveConfigInput()', () => {
  it('reads everything from the environment', () => {
    expect(resolveConfigInput({}, ENV)).toEqual({
      domain: 'env.auth.ssojet.com',
      clientId: 'env-id',
      clientSecret: 'env-secret',
      appBaseUrl: 'https://env.example.com',
      sessionSecrets: ['env-session-key-that-is-at-least-32-chars'],
    })
  })

  it('lets explicit options win over the environment', () => {
    const out = resolveConfigInput(TEST_OPTIONS, ENV)
    expect(out.domain).toBe(DOMAIN)
    expect(out.clientId).toBe(CLIENT_ID)
    expect(out.clientSecret).toBe(CLIENT_SECRET)
    expect(out.sessionSecrets).toEqual([SESSION_KEY])
  })

  it('names every missing environment variable', () => {
    expect(() => resolveConfigInput({}, {})).toThrow(ConfigError)
    expect(() => resolveConfigInput({}, {})).toThrow(
      /SSOJET_DOMAIN, SSOJET_CLIENT_ID, SSOJET_CLIENT_SECRET, APP_BASE_URL, SSOJET_SESSION_ENCRYPTION_KEY/,
    )
    expect(() => resolveConfigInput({ ...TEST_OPTIONS, clientSecret: undefined }, {})).toThrow(
      /SSOJET_CLIENT_SECRET/,
    )
  })

  it('treats an empty sessionSecrets array as missing', () => {
    expect(() => resolveConfigInput({ ...TEST_OPTIONS, sessionSecrets: [] }, {})).toThrow(
      /SSOJET_SESSION_ENCRYPTION_KEY/,
    )
  })

  it('passes optional settings through, including a zero clock tolerance', () => {
    const out = resolveConfigInput(
      {
        ...TEST_OPTIONS,
        scope: 'openid email',
        authorizationParams: { prompt: 'login' },
        clockToleranceSec: 0,
        sessionTtlSec: 60,
      },
      {},
    )
    expect(out).toMatchObject({
      scope: 'openid email',
      authorizationParams: { prompt: 'login' },
      clockToleranceSec: 0,
      sessionTtlSec: 60,
    })
  })

  it('keeps a function-valued authorizationParams out of the static config', () => {
    const out = resolveConfigInput({ ...TEST_OPTIONS, authorizationParams: () => ({ a: 'b' }) }, {})
    expect('authorizationParams' in out).toBe(false)
  })
})

describe('ssojet()', () => {
  it('validates the configuration immediately, at mount time', () => {
    vi.stubEnv('SSOJET_DOMAIN', '')
    vi.stubEnv('SSOJET_CLIENT_ID', '')
    vi.stubEnv('SSOJET_CLIENT_SECRET', '')
    vi.stubEnv('APP_BASE_URL', '')
    vi.stubEnv('SSOJET_SESSION_ENCRYPTION_KEY', '')
    expect(() => ssojet()).toThrow(ConfigError)
  })

  it('rejects a weak session secret via server-js validation', () => {
    expect(() => ssojet({ ...TEST_OPTIONS, sessionSecrets: ['short'] })).toThrow(ConfigError)
  })

  it('reads configuration from process.env when no options are passed', () => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
    expect(ssojet()).toBeTypeOf('function')
  })
})
