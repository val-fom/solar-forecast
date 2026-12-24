import { createHash } from 'crypto'
import {
  fetchLatestDeyeToken,
  saveDeyeToken,
} from '../../persistence/dynamo/deyeRepository'
import { tokenScope } from './tokenScope'
import {
  assertDeyeSuccess,
  DeyeApiError,
  parseDeyeLatest,
  parseDeyeToken,
  type DeyeStats,
  type DeyeToken,
} from './deyeParser'

// Fixed on purpose: the login carries the app secret and password digest, so
// the endpoint is not configurable. EU data center.
const BASE_URL = 'https://eu1-developer.deyecloud.com/v1.0'
// One request, including reading its body.
const REQUEST_TIMEOUT_MS = 6_000
// Login + telemetry + one retry must finish well inside the Lambda timeout
// (serverless.yml), leaving time to send the Telegram report.
const TOTAL_TIMEOUT_MS = 12_000
// Tokens last about 60 days; renew a week early so a request never races expiry.
const TOKEN_RENEW_MARGIN_MS = 7 * 24 * 60 * 60 * 1000

type DeyeConfig = {
  appId: string
  appSecret: string
  email: string
  password: string
  deviceSn: string
  baseUrl: string
  scope: string
}

function readConfig(): DeyeConfig {
  const appId = process.env.DEYE_APP_ID?.trim()
  const appSecret = process.env.DEYE_APP_SECRET?.trim()
  const email = process.env.DEYE_EMAIL?.trim()
  const password = process.env.DEYE_PASSWORD
  const deviceSn = process.env.DEYE_DEVICE_SN?.trim()
  if (!appId || !appSecret || !email || !password || !deviceSn) {
    throw new Error('Deye credentials are not configured')
  }
  return {
    appId,
    appSecret,
    email,
    password,
    deviceSn,
    baseUrl: BASE_URL,
    scope: tokenScope(BASE_URL, appId, email, appSecret),
  }
}

async function deyePost(
  config: DeyeConfig,
  deadline: AbortSignal,
  path: string,
  body: Record<string, unknown>,
  accessToken?: string,
): Promise<unknown> {
  // One signal bounds both the request and reading the response body.
  const signal = AbortSignal.any([
    deadline,
    AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  ])
  try {
    const response = await fetch(config.baseUrl + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: 'bearer ' + accessToken } : {}),
      },
      body: JSON.stringify(body),
      // The login body carries credentials: never follow a redirect with it.
      redirect: 'error',
      signal,
    })
    if (response.status === 401) {
      throw new DeyeApiError('HTTP401', 'Deye API HTTP status 401')
    }
    if (!response.ok) {
      throw new Error('Deye API HTTP status ' + response.status)
    }
    return await response.json()
  } catch (error) {
    const name = (error as { name?: string }).name
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error('Deye request aborted after ' + REQUEST_TIMEOUT_MS + 'ms')
    }
    throw error
  }
}

async function requestNewToken(
  config: DeyeConfig,
  deadline: AbortSignal,
): Promise<DeyeToken> {
  // The documented login sends a lowercase SHA-256 digest of the password.
  const password = createHash('sha256').update(config.password).digest('hex')
  const payload = await deyePost(
    config,
    deadline,
    '/account/token?appId=' + encodeURIComponent(config.appId),
    { appSecret: config.appSecret, email: config.email, password },
  )
  return parseDeyeToken(payload)
}

// `fresh` is set only for a token that was just issued and is not cached yet.
type AccessToken = { accessToken: string; fresh?: DeyeToken }

async function getAccessToken(
  config: DeyeConfig,
  deadline: AbortSignal,
  forceRenew: boolean,
): Promise<AccessToken> {
  if (!forceRenew) {
    const cached = await fetchLatestDeyeToken(config.scope).catch((error) => {
      console.error('Deye token cache lookup failed:', error)
      return null
    })
    if (
      cached &&
      Date.parse(cached.expiresAt) - Date.now() > TOKEN_RENEW_MARGIN_MS
    ) {
      return { accessToken: cached.accessToken }
    }
  }
  const fresh = await requestNewToken(config, deadline)
  return { accessToken: fresh.accessToken, fresh }
}

// Cached once Deye has accepted the token (successful response), before the
// sample is validated: an unusable sample or a rate limit must not force a new
// login next time, while a token Deye rejected is never stored.
async function cacheToken(
  config: DeyeConfig,
  token: AccessToken,
): Promise<void> {
  if (!token.fresh) return
  try {
    await saveDeyeToken(token.fresh, config.scope)
  } catch (error) {
    // A cache write failure only costs an extra login next time.
    console.error('Deye token persistence failed:', error)
  }
}

async function fetchLatest(
  config: DeyeConfig,
  deadline: AbortSignal,
  token: AccessToken,
): Promise<DeyeStats> {
  const payload = await deyePost(
    config,
    deadline,
    '/device/latest',
    { deviceList: [config.deviceSn], deviceType: 'INVERTER' },
    token.accessToken,
  )
  try {
    assertDeyeSuccess(payload)
  } catch (error) {
    // Rate limits and other non-auth failures say nothing against the token.
    if (!(error instanceof DeyeApiError && error.isAuthError))
      await cacheToken(config, token)
    throw error
  }
  await cacheToken(config, token)
  return parseDeyeLatest(payload, config.deviceSn)
}

export async function getDeyeStats(): Promise<DeyeStats> {
  const config = readConfig()
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS)
  const token = await getAccessToken(config, deadline, false)
  try {
    return await fetchLatest(config, deadline, token)
  } catch (error) {
    // A revoked or expired token (e.g. after a password reset) is fixed by
    // logging in again once; anything else is reported to the caller.
    if (error instanceof DeyeApiError && error.isAuthError) {
      const renewed = await getAccessToken(config, deadline, true)
      return await fetchLatest(config, deadline, renewed)
    }
    throw error
  }
}
