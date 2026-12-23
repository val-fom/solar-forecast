import { createHash } from 'crypto'
import { fetchLatestDeyeToken, saveDeyeToken } from '../../persistence/dynamo/deyeRepository'
import { assertTrustedBaseUrl } from './baseUrl'
import { tokenScope } from './tokenScope'
import {
  DeyeApiError,
  parseDeyeLatest,
  parseDeyeToken,
  type DeyeStats,
  type DeyeToken,
} from './deyeParser'

const DEFAULT_BASE_URL = 'https://eu1-developer.deyecloud.com/v1.0'
// One request, including reading its body.
const REQUEST_TIMEOUT_MS = 8_000
// Login + telemetry + one retry must finish well inside the Lambda timeout
// (serverless.yml), leaving time to send the Telegram report.
const TOTAL_TIMEOUT_MS = 15_000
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
  const baseUrl = assertTrustedBaseUrl(
    (process.env.DEYE_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/$/, ''),
  )
  return {
    appId, appSecret, email, password, deviceSn, baseUrl,
    scope: tokenScope(baseUrl, appId, email, appSecret),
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
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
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

async function requestNewToken(config: DeyeConfig, deadline: AbortSignal): Promise<DeyeToken> {
  // The documented login sends a lowercase SHA-256 digest of the password.
  const password = createHash('sha256').update(config.password).digest('hex')
  const payload = await deyePost(
    config,
    deadline,
    '/account/token?appId=' + encodeURIComponent(config.appId),
    { appSecret: config.appSecret, email: config.email, password },
  )
  const token = parseDeyeToken(payload)
  try {
    await saveDeyeToken(token, config.scope)
  } catch (error) {
    // A cache write failure only costs an extra login next time.
    console.error('Deye token persistence failed:', error)
  }
  return token
}

async function getAccessToken(
  config: DeyeConfig,
  deadline: AbortSignal,
  forceRenew: boolean,
): Promise<string> {
  if (!forceRenew) {
    const cached = await fetchLatestDeyeToken(config.scope).catch((error) => {
      console.error('Deye token cache lookup failed:', error)
      return null
    })
    if (cached && Date.parse(cached.expiresAt) - Date.now() > TOKEN_RENEW_MARGIN_MS) {
      return cached.accessToken
    }
  }
  return (await requestNewToken(config, deadline)).accessToken
}

async function fetchLatest(
  config: DeyeConfig,
  deadline: AbortSignal,
  accessToken: string,
): Promise<DeyeStats> {
  const payload = await deyePost(
    config,
    deadline,
    '/device/latest',
    { deviceList: [config.deviceSn], deviceType: 'INVERTER' },
    accessToken,
  )
  return parseDeyeLatest(payload, config.deviceSn)
}

export async function getDeyeStats(): Promise<DeyeStats> {
  const config = readConfig()
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS)
  const accessToken = await getAccessToken(config, deadline, false)
  try {
    return await fetchLatest(config, deadline, accessToken)
  } catch (error) {
    // A revoked or expired token (e.g. after a password reset) is fixed by
    // logging in again once; anything else is reported to the caller.
    if (error instanceof DeyeApiError && error.isAuthError) {
      return fetchLatest(config, deadline, await getAccessToken(config, deadline, true))
    }
    throw error
  }
}
