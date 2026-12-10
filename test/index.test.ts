import { describe, expect, it } from 'vitest'
import * as api from '../src/index.js'

describe('public API', () => {
  it('exports exactly the documented runtime surface', () => {
    expect(Object.keys(api).sort()).toEqual([
      'CallbackError',
      'ConfigError',
      'SSOJetError',
      'SessionError',
      'TokenError',
      'claimEquals',
      'claimIncludes',
      'getAccessToken',
      'requiresAuth',
      'ssojet',
    ])
  })

  it('re-exports server-js errors with their codes', () => {
    expect(new api.CallbackError('x')).toBeInstanceOf(api.SSOJetError)
    expect(new api.ConfigError('x').code).toBe('config_error')
  })
})
