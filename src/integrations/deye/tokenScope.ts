import { createHmac } from 'crypto'

// Opaque cache key for a Deye access token. It depends on the API origin, the
// app and the login account, so changing any of them never reuses a token that
// belongs to another account. Keyed with the app secret so the email cannot be
// recovered from the stored key.
export function tokenScope(
  baseUrl: string,
  appId: string,
  email: string,
  appSecret: string,
): string {
  return createHmac('sha256', appSecret)
    .update([baseUrl, appId, email.trim().toLowerCase()].join('\n'))
    .digest('hex')
    .slice(0, 32)
}
