import { ConfigError, type SSOJetConfigInput } from '@ssojet/server-js'
import type { SsojetOptions } from './types.js'

export type EnvRecord = Record<string, string | undefined>

/**
 * Merge explicit options with an environment record into the shape SSOJetClient
 * wants. Options always win. Required fields missing everywhere throw
 * ConfigError naming the environment variable, so the failure is actionable.
 * A function-valued `authorizationParams` is per-request and is not part of the
 * static config.
 */
export function resolveConfigInput(options: SsojetOptions, env: EnvRecord): SSOJetConfigInput {
  const domain = options.domain ?? env.SSOJET_DOMAIN
  const clientId = options.clientId ?? env.SSOJET_CLIENT_ID
  const clientSecret = options.clientSecret ?? env.SSOJET_CLIENT_SECRET
  const appBaseUrl = options.appBaseUrl ?? env.APP_BASE_URL
  const sessionSecrets =
    options.sessionSecrets ??
    (env.SSOJET_SESSION_ENCRYPTION_KEY ? [env.SSOJET_SESSION_ENCRYPTION_KEY] : undefined)

  const missing: string[] = []
  if (!domain) missing.push('SSOJET_DOMAIN')
  if (!clientId) missing.push('SSOJET_CLIENT_ID')
  if (!clientSecret) missing.push('SSOJET_CLIENT_SECRET')
  if (!appBaseUrl) missing.push('APP_BASE_URL')
  if (!sessionSecrets || sessionSecrets.length === 0) missing.push('SSOJET_SESSION_ENCRYPTION_KEY')
  if (!domain || !clientId || !clientSecret || !appBaseUrl || !sessionSecrets || missing.length) {
    throw new ConfigError(
      `Missing SSOJet configuration: ${missing.join(', ')}. Set them as environment variables or pass them to ssojet().`,
    )
  }

  const staticParams =
    typeof options.authorizationParams === 'object' ? options.authorizationParams : undefined

  return {
    domain,
    clientId,
    clientSecret,
    appBaseUrl,
    sessionSecrets,
    ...(options.scope ? { scope: options.scope } : {}),
    ...(staticParams ? { authorizationParams: staticParams } : {}),
    ...(options.clockToleranceSec !== undefined
      ? { clockToleranceSec: options.clockToleranceSec }
      : {}),
    ...(options.sessionTtlSec !== undefined ? { sessionTtlSec: options.sessionTtlSec } : {}),
  }
}
