// Run with: npm test (Node 22.18+ strips TypeScript types natively).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DeyeApiError,
  parseDeyeLatest,
  parseDeyeToken,
} from './deyeParser.ts'

const SN = 'TEST-INVERTER-SN'

// Shape and key names follow a real device/latest response (night time,
// battery discharging into the house load). Serial number and time are
// placeholders.
function latestPayload(overrides: Record<string, string | null> = {}) {
  const base: Record<string, string> = {
    DCPowerPV1: '0',
    DCPowerPV2: '0',
    DCPowerPV3: '0',
    TotalDCInputPower: '0.00',
    PVDailyPowerGenerationActive: '0.10',
    PVCumulativePowerGenerationActive: '2.20',
    BatteryVoltage: '52.45',
    BatteryPower: '701',
    SOC: '82',
    TotalConsumptionPower: '542',
    TotalGridPower: '0',
    DailyConsumption: '21.10',
    DailyEnergyPurchased: '17.20',
    DailyGridFeedIn: '0.00',
    'AC Temperature': '41.00',
  }
  const merged = { ...base, ...overrides }
  return {
    code: '1000000',
    msg: 'success',
    success: true,
    deviceDataList: [
      {
        deviceSn: SN,
        deviceType: 'INVERTER',
        collectionTime: 1700000000,
        dataList: Object.entries(merged)
          .filter(([, value]) => value !== null)
          .map(([key, value]) => ({ key, value, unit: '' })),
      },
    ],
  }
}

test('parses a real device/latest response', () => {
  const stats = parseDeyeLatest(latestPayload(), SN)
  assert.equal(stats.time, '2023-11-14T22:13:20.000Z')
  assert.equal(stats.pvPower, 0)
  assert.equal(stats.pv1Power, 0)
  assert.equal(stats.pv4Power, undefined)
  assert.equal(stats.pvToday, 0.1)
  assert.equal(stats.pvTotal, 2.2)
  assert.equal(stats.batteryVoltage, 52.45)
  assert.equal(stats.batteryPower, 701)
  assert.equal(stats.loadPower, 542)
  assert.equal(stats.acTemperature, 41)
})

test('requires the inverter total instead of summing partial strings', () => {
  assert.throws(
    () => parseDeyeLatest(
      latestPayload({ TotalDCInputPower: null, DCPowerPV1: '1250', DCPowerPV2: '10' }),
      SN,
    ),
    { message: 'Missing Deye field: TotalDCInputPower' },
  )
})

test('reports a missing required field by name', () => {
  assert.throws(
    () => parseDeyeLatest(latestPayload({ PVCumulativePowerGenerationActive: null }), SN),
    { message: 'Missing Deye field: PVCumulativePowerGenerationActive' },
  )
})

test('rejects a non-numeric required field', () => {
  assert.throws(
    () => parseDeyeLatest(latestPayload({ BatteryVoltage: 'n/a' }), SN),
    { message: 'Invalid Deye field: BatteryVoltage' },
  )
})

test('accepts only https deyecloud.com base URLs', async () => {
  const { assertTrustedBaseUrl } = await import('./baseUrl.ts')
  assert.equal(
    assertTrustedBaseUrl('https://eu1-developer.deyecloud.com/v1.0'),
    'https://eu1-developer.deyecloud.com/v1.0',
  )
  for (const bad of [
    'http://eu1-developer.deyecloud.com/v1.0',
    'https://deyecloud.com.evil.example/v1.0',
    'https://evildeyecloud.com/v1.0',
    'https://example.com/v1.0',
    'not a url',
  ]) {
    assert.throws(() => assertTrustedBaseUrl(bad), /Deye base URL/, bad)
  }
})

test('token cache key depends on origin, app and account only', async () => {
  const { tokenScope } = await import('./tokenScope.ts')
  const base = 'https://eu1-developer.deyecloud.com/v1.0'
  const key = tokenScope(base, 'app1', 'me@example.com', 'secret')
  assert.match(key, /^[0-9a-f]{32}$/)
  assert.equal(key, tokenScope(base, 'app1', ' Me@Example.com ', 'secret'))
  assert.notEqual(key, tokenScope(base, 'app1', 'other@example.com', 'secret'))
  assert.notEqual(key, tokenScope(base, 'app2', 'me@example.com', 'secret'))
  assert.notEqual(key, tokenScope('https://us1-developer.deyecloud.com/v1.0', 'app1', 'me@example.com', 'secret'))
  assert.ok(!key.includes('example'))
})

test('rejects a response for another device', () => {
  assert.throws(
    () => parseDeyeLatest(latestPayload(), 'OTHER-SN'),
    { message: 'Deye API did not return the configured device' },
  )
})

test('classifies auth and rate-limit codes', () => {
  const auth = assertThrows(() => parseDeyeLatest({ code: '2101019', msg: 'auth invalid token' }, SN))
  assert.equal(auth.isAuthError, true)
  assert.equal(auth.isRateLimit, false)
  assert.equal(auth.message, 'Deye API returned code 2101019')

  const limited = assertThrows(() => parseDeyeLatest({ code: '2101010', msg: 'exceed appId dayLimit' }, SN))
  assert.equal(limited.isAuthError, false)
  assert.equal(limited.isRateLimit, true)
})

test('parses a token response and computes the expiry', () => {
  const now = Date.parse('2026-12-23T20:00:00Z')
  const token = parseDeyeToken(
    { code: '1000000', accessToken: 'abc', tokenType: 'bearer', expiresIn: '5183999' },
    now,
  )
  assert.equal(token.accessToken, 'abc')
  // ~60 days later.
  assert.equal(token.expiresAt, new Date(now + 5183999 * 1000).toISOString())
})

test('rejects a token response without a token', () => {
  assert.throws(
    () => parseDeyeToken({ code: '1000000', expiresIn: '5183999' }),
    { message: 'Deye API did not return an access token' },
  )
})

function assertThrows(fn: () => unknown): DeyeApiError {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof DeyeApiError)
    return error
  }
  throw new assert.AssertionError({ message: 'Expected the function to throw' })
}
