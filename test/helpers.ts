import { SSOJetClient } from '@ssojet/server-js'
import express, { type Express, type Router } from 'express'
import express4 from 'express4'
import supertest from 'supertest'
import { expect } from 'vitest'
import type { SsojetOptions } from '../src/types.js'
import { CLIENT_ID, CLIENT_SECRET, DOMAIN, type MockIdp, SESSION_KEY } from './mock-idp.js'

export const APP_BASE_URL = 'https://myapp.com'

export const TEST_OPTIONS: SsojetOptions = {
  domain: DOMAIN,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  appBaseUrl: APP_BASE_URL,
  sessionSecrets: [SESSION_KEY],
}

/** Every suite runs against both supported Express majors. */
export const EXPRESS_VERSIONS = [
  { name: 'express 5', create: express },
  { name: 'express 4', create: express4 },
] as const

export type CreateExpress = typeof express

export function client(options: SsojetOptions = TEST_OPTIONS): SSOJetClient {
  return new SSOJetClient({
    domain: options.domain as string,
    clientId: options.clientId as string,
    clientSecret: options.clientSecret as string,
    appBaseUrl: options.appBaseUrl as string,
    sessionSecrets: options.sessionSecrets as string[],
  })
}

export function http(app: Express | Router | ReturnType<typeof express>) {
  return supertest(app as Express)
}

/** All Set-Cookie headers of a supertest response. */
export function setCookies(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers['set-cookie']
  return Array.isArray(raw) ? (raw as string[]) : []
}

/** The Set-Cookie line for a cookie name, or undefined. */
export function findCookie(lines: string[], name: string): string | undefined {
  return lines.find((l) => l.startsWith(`${name}=`))
}

/** Turn Set-Cookie lines into a request Cookie header, dropping cleared cookies. */
export function cookieHeader(lines: string[]): string {
  return lines
    .filter((l) => !/Expires=Thu, 01 Jan 1970/i.test(l) && !/Max-Age=0/i.test(l))
    .map((l) => l.split(';')[0])
    .join('; ')
}

/** Drive login, then callback, with the IdP stamping the matching nonce. */
export async function completeLogin(
  app: ReturnType<typeof express>,
  mock: MockIdp,
  returnTo = '/dashboard',
): Promise<{
  login: supertest.Response
  callback: supertest.Response
  session: string
  authUrl: URL
}> {
  const login = await http(app).get(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`)
  const authUrl = new URL(login.headers.location as string)
  mock.idTokenOverrides = { ...mock.idTokenOverrides, nonce: authUrl.searchParams.get('nonce') }
  const txCookies = cookieHeader(setCookies(login))
  const state = authUrl.searchParams.get('state')
  const callback = await http(app)
    .get(`/auth/callback?code=auth-code&state=${state}`)
    .set('Cookie', txCookies)
  expect(callback.status).toBe(302)
  return { login, callback, session: cookieHeader(setCookies(callback)), authUrl }
}
