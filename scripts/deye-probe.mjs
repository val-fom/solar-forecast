#!/usr/bin/env node
// One-off probe for the Deye Cloud OpenAPI. Prints the measure points
// (key / value / unit) that the inverter reports, so the bot's Deye client
// can be written against real field names instead of guesses.
//
// Usage (Node 20+):
//   DEYE_APP_ID=... DEYE_APP_SECRET=... DEYE_EMAIL=... DEYE_PASSWORD=... \
//   node scripts/deye-probe.mjs
//
// Optional: DEYE_BASE_URL (default EU), DEYE_DEVICE_SN (skip discovery).
// Nothing is written to disk; the password and token are never printed.
import { createHash } from 'node:crypto'

const base = (process.env.DEYE_BASE_URL || 'https://eu1-developer.deyecloud.com/v1.0').replace(/\/$/, '')
if (!/^https:\/\/([a-z0-9-]+\.)*deyecloud\.com(\/|$)/.test(base)) {
  console.error('DEYE_BASE_URL must be an https deyecloud.com address')
  process.exit(1)
}
const { DEYE_APP_ID, DEYE_APP_SECRET, DEYE_EMAIL, DEYE_PASSWORD } = process.env
if (!DEYE_APP_ID || !DEYE_APP_SECRET || !DEYE_EMAIL || !DEYE_PASSWORD) {
  console.error('Set DEYE_APP_ID, DEYE_APP_SECRET, DEYE_EMAIL, DEYE_PASSWORD')
  process.exit(1)
}

// Output is meant to be pasted into chats, so strip tokens and personal data.
const SENSITIVE = new Set([
  'accessToken', 'refreshToken', 'locationLat', 'locationLng',
  'locationAddress', 'contactPhone', 'ownerName', 'name',
])
const redact = (value) => JSON.stringify(
  value,
  (key, v) => (SENSITIVE.has(key) ? '[redacted]' : v),
  2,
)

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'bearer ' + token } : {}),
    },
    body: JSON.stringify(body ?? {}),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text.slice(0, 500) } }
  if (!res.ok) console.error(path, 'HTTP', res.status)
  return json
}

// The password is sent as a lowercase SHA-256 hex digest.
const sha256 = (s) => createHash('sha256').update(s).digest('hex')

const tokenResp = await call(
  '/account/token?appId=' + encodeURIComponent(DEYE_APP_ID),
  { appSecret: DEYE_APP_SECRET, email: DEYE_EMAIL, password: sha256(DEYE_PASSWORD) },
)
const token = tokenResp.accessToken ?? tokenResp.data?.accessToken
if (!token) {
  console.error('No token. Response (secrets omitted):', redact(tokenResp))
  process.exit(1)
}
// Docs: code "1000000" = success; expiresIn is in seconds (~60 days).
console.log('token OK, code:', tokenResp.code, 'expiresIn:', tokenResp.expiresIn, 's')

let sn = process.env.DEYE_DEVICE_SN
if (!sn) {
  // /station/listWithDevice returns stations together with their devices.
  const withDevices = await call('/station/listWithDevice', { page: 1, size: 10 }, token)
  console.log('listWithDevice:', redact(withDevices).slice(0, 3000))
  const stations = await call('/station/list', { page: 1, size: 10 }, token)
  console.log('stations:', redact(stations.stationList ?? stations))
  const stationId = stations.stationList?.[0]?.id
  if (stationId) {
    const devices = await call('/station/device', { page: 1, size: 20, stationIds: [stationId] }, token)
    console.log('devices:', redact(devices.deviceListItems ?? devices))
    sn = (devices.deviceListItems ?? []).find((d) => d.deviceType === 'INVERTER')?.deviceSn
  }
}
if (!sn) {
  console.error('Inverter serial not found; rerun with DEYE_DEVICE_SN=<serial>')
  process.exit(1)
}

// /device/measurePoints lists every key the inverter can report.
const points = await call('/device/measurePoints', { deviceSn: sn }, token)
console.log('measurePoints:', redact(points).slice(0, 4000))

const latest = await call('/device/latest', { deviceList: [sn], deviceType: 'INVERTER' }, token)
const device = (latest.deviceDataList ?? [])[0]
if (!device) {
  console.error('No deviceDataList:', redact(latest).slice(0, 800))
  process.exit(1)
}
console.log('collectionTime:', device.collectionTime, new Date(device.collectionTime * 1000).toISOString())
for (const p of device.dataList ?? []) {
  console.log(String(p.key).padEnd(34), String(p.value).padStart(12), p.unit ?? '')
}

const station = await call('/station/latest', { stationId: (await call('/station/list', { page: 1, size: 1 }, token)).stationList?.[0]?.id }, token)
console.log('station/latest:', redact(station))
