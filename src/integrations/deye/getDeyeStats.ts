import { createHash } from 'crypto'
import { fetchWithTimeout } from '../../utils/fetchWithTimeout'
import { fetchLatestDeyeToken, saveDeyeToken } from '../../persistence/dynamo/deyeRepository'
import { assertTrustedBaseUrl } from './baseUrl'
import {
  DeyeApiError,
  parseDeyeLatest,
  parseDeyeToken,
  type DeyeStats,
  type DeyeToken,
} from './deyeParser'

const DEFAULT_BASE_URL = 'https://eu1-developer.deyecloud.com/v1.0'
const REQUEST_TIMEOUT_MS = 10_000
// Tokens last about 60 days; renew a week early so a request never races expiry.
const TOKEN_RENEW_MARGIN_MS = 7 * 24 * 60 * 60 * 1000

type DeyeConfig = {
  appId: string
  appSecret: string
  email: string
  password: string
  deviceSn: string
  baseUrl: string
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
  return { appId, appSecret, email, password, deviceSn, baseUrl }
}

async function deyePost(
  config: DeyeConfig,
  path: string,
  body: Record<string, unknown>,
  accessToken?: string,
): Promise<unknown> {
  const response = await fetchWithTimeout(
    config.baseUrl + path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: 'bearer ' + accessToken } : {}),
      },
      body: JSON.stringify(body),
    },
    REQUEST_TIMEOUT_MS,
  )

  if (response.status === 401) {
    throw new DeyeApiError('HTTP401', 'Deye API HTTP status 401')
  }
  if (!response.ok) {
    throw new Error('Deye API HTTP status ' + response.status)
  }
  return response.json()
}

async function requestNewToken(config: DeyeConfig): Promise<DeyeToken> {
  // The documented login sends a lowercase SHA-256 digest of the password.
  const password = createHash('sha256').update(config.password).digest('hex')
  const payload = await deyePost(
    config,
    '/account/token?appId=' + encodeURIComponent(config.appId),
    { appSecret: config.appSecret, email: config.email, password },
  )
  const token = parseDeyeToken(payload)
  try {
    await saveDeyeToken(token, config.appId)
  } catch (error) {
    // A cache write failure only costs an extra login next time.
    console.error('Deye token persistence failed:', error)
  }
  return token
}

async function getAccessToken(config: DeyeConfig, forceRenew: boolean): Promise<string> {
  if (!forceRenew) {
    const cached = await fetchLatestDeyeToken(config.appId).catch((error) => {
      console.error('Deye token cache lookup failed:', error)
      return null
    })
    if (cached && Date.parse(cached.expiresAt) - Date.now() > TOKEN_RENEW_MARGIN_MS) {
      return cached.accessToken
    }
  }
  return (await requestNewToken(config)).accessToken
}

async function fetchLatest(config: DeyeConfig, accessToken: string): Promise<DeyeStats> {
  const payload = await deyePost(
    config,
    '/device/latest',
    { deviceList: [config.deviceSn], deviceType: 'INVERTER' },
    accessToken,
  )
  return parseDeyeLatest(payload, config.deviceSn)
}

export async function getDeyeStats(): Promise<DeyeStats> {
  const config = readConfig()
  const accessToken = await getAccessToken(config, false)
  try {
    return await fetchLatest(config, accessToken)
  } catch (error) {
    // A revoked or expired token (e.g. after a password reset) is fixed by
    // logging in again once; anything else is reported to the caller.
    if (error instanceof DeyeApiError && error.isAuthError) {
      return fetchLatest(config, await getAccessToken(config, true))
    }
    throw error
  }
}
