import { TokenError } from '@ssojet/server-js'
import type { Request, Response } from 'express'
import { writeSessionCookie } from './cookies.js'
import { runtimeFor } from './middleware.js'

/**
 * Returns a valid access token for the current session, refreshing if needed.
 * On refresh the rotated session is re-sealed and the session cookie is
 * rewritten on this response, so call it BEFORE the response body is sent.
 * Throws TokenError when there is no authenticated session, or when a refresh
 * happened but headers were already sent (the rotated tokens could not persist).
 */
export async function getAccessToken(req: Request, res: Response): Promise<string> {
  const session = req.ssojet?.session
  if (!session) {
    throw new TokenError('No authenticated session; call getAccessToken only behind requiresAuth()')
  }
  const { client, secure } = runtimeFor(req)
  const { accessToken, session: updated, changed } = await client.getAccessToken(session)
  if (changed) {
    if (res.headersSent) {
      throw new TokenError(
        'The access token was refreshed but the response has already started, so the new session cookie cannot be set. Call getAccessToken() before sending the response.',
      )
    }
    writeSessionCookie(req, res, await client.sealSession(updated), {
      secure,
      ttlSec: client.config.sessionTtlSec,
    })
    req.ssojet = { user: updated.user, isAuthenticated: true, session: updated }
  }
  return accessToken
}
