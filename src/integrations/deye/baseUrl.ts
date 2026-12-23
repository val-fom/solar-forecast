// Dependency-free so it can be unit tested without AWS configuration.
// The login request carries the app secret and the password digest, so the
// base URL must never point anywhere but a Deye Cloud host over https.
export function assertTrustedBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Deye base URL is invalid')
  }
  if (url.protocol !== 'https:' || !/(^|\.)deyecloud\.com$/.test(url.hostname)) {
    throw new Error('Deye base URL must be an https deyecloud.com address')
  }
  return value
}
