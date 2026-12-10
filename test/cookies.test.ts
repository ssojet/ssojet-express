import type { Request } from 'express'
import { describe, expect, it } from 'vitest'
import { parseCookies, readSessionCookie, readTransactionCookie } from '../src/cookies.js'

const req = (cookie?: string) => ({ headers: cookie === undefined ? {} : { cookie } }) as Request

describe('parseCookies()', () => {
  it('returns an empty object for a missing or empty header', () => {
    expect(parseCookies(undefined)).toEqual({})
    expect(parseCookies('')).toEqual({})
  })

  it('parses pairs, trims whitespace and keeps = inside values', () => {
    expect(parseCookies('a=1;  b = 2 ; c=x=y')).toEqual({ a: '1', b: '2', c: 'x=y' })
  })

  it('lets the first occurrence of a name win', () => {
    expect(parseCookies('a=1; a=2')).toEqual({ a: '1' })
  })

  it('strips surrounding quotes and decodes percent-encoding', () => {
    expect(parseCookies('a="hello%20world"')).toEqual({ a: 'hello world' })
  })

  it('keeps a lone double quote value as is', () => {
    expect(parseCookies('a="')).toEqual({ a: '"' })
  })

  it('keeps the raw value when percent-decoding fails', () => {
    expect(parseCookies('a=%E0%A4%A')).toEqual({ a: '%E0%A4%A' })
  })

  it('skips pairs without a name or without =', () => {
    expect(parseCookies('novalue; =x; ok=1')).toEqual({ ok: '1' })
  })

  it('does not let __proto__ pollute the result', () => {
    const out = parseCookies('__proto__=x; constructor=y')
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })
})

describe('readSessionCookie()', () => {
  it('prefers the single cookie', () => {
    expect(readSessionCookie(req('__ssojet_session=one; __ssojet_session.0=a'))).toBe('one')
  })

  it('joins chunks in index order, whatever the header order', () => {
    expect(readSessionCookie(req('__ssojet_session.1=b; __ssojet_session.0=a'))).toBe('ab')
  })

  it('stops at the first gap in the chunk sequence', () => {
    expect(readSessionCookie(req('__ssojet_session.0=a; __ssojet_session.2=c'))).toBe('a')
  })

  it('returns undefined when no session cookie exists', () => {
    expect(readSessionCookie(req('other=1'))).toBeUndefined()
    expect(readSessionCookie(req())).toBeUndefined()
  })
})

describe('readTransactionCookie()', () => {
  it('reads the transaction cookie', () => {
    expect(readTransactionCookie(req('__ssojet_tx=abc'))).toBe('abc')
    expect(readTransactionCookie(req())).toBeUndefined()
  })
})
