// Pure parsing of Deye Cloud OpenAPI responses. This file has no runtime
// imports, so it can be tested against saved responses without credentials.

export const DEYE_CODE_OK = '1000000'

// Codes from the Deye OpenAPI "Response Codes" table.
const AUTH_ERROR_CODES = new Set(['2101017', '2101019', '2101025'])
const RATE_LIMIT_CODES = new Set(['1001001', '2101045', '2101010', '2101002'])

export class DeyeApiError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'DeyeApiError'
    this.code = code
  }
  get isAuthError(): boolean {
    return AUTH_ERROR_CODES.has(this.code) || this.code === 'HTTP401'
  }
  get isRateLimit(): boolean {
    return RATE_LIMIT_CODES.has(this.code)
  }
}

export type DeyeStats = {
  // ISO 8601 UTC timestamp of the inverter's last upload (collectionTime).
  time: string
  // Total DC input power of all PV strings on the Deye, W.
  pvPower: number
  pv1Power?: number
  pv2Power?: number
  pv3Power?: number
  pv4Power?: number
  // Deye's own daily / lifetime PV energy counters, kWh. They cover only the
  // strings connected to the Deye, not the external MakeSkyBlue MPPTs.
  pvToday: number
  pvTotal: number
  batteryVoltage: number
  batterySoc?: number
  // Signed as reported by the API; positive was observed while discharging.
  batteryPower?: number
  loadPower?: number
  gridPower?: number
  dailyConsumption?: number
  dailyEnergyPurchased?: number
  dailyGridFeedIn?: number
  acTemperature?: number
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Unexpected Deye API response shape')
  }
  return value as Record<string, unknown>
}

// Throws DeyeApiError when the response carries a non-success code.
export function assertDeyeSuccess(payload: unknown): Record<string, unknown> {
  const response = asObject(payload)
  const code = String(response.code ?? '')
  if (code !== DEYE_CODE_OK) {
    throw new DeyeApiError(code, 'Deye API returned code ' + code)
  }
  return response
}

function optionalNumber(
  values: Map<string, string>,
  key: string,
): number | undefined {
  const raw = values.get(key)
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function requiredNumber(values: Map<string, string>, key: string): number {
  const raw = values.get(key)
  if (raw === undefined || raw.trim() === '') {
    throw new Error('Missing Deye field: ' + key)
  }
  const value = Number(raw)
  if (!Number.isFinite(value)) {
    throw new Error('Invalid Deye field: ' + key)
  }
  return value
}

export function parseDeyeLatest(payload: unknown, deviceSn: string): DeyeStats {
  const response = assertDeyeSuccess(payload)
  if (!Array.isArray(response.deviceDataList)) {
    throw new Error('Deye API did not return device data')
  }

  const device = response.deviceDataList
    .map(asObject)
    .find((item) => item.deviceSn === deviceSn)
  if (!device) {
    throw new Error('Deye API did not return the configured device')
  }

  const collectionTime = Number(device.collectionTime)
  if (!Number.isFinite(collectionTime) || collectionTime <= 0) {
    throw new Error('Invalid Deye field: collectionTime')
  }

  const values = new Map<string, string>()
  if (Array.isArray(device.dataList)) {
    for (const entry of device.dataList) {
      const point = asObject(entry)
      if (typeof point.key === 'string' && point.value !== null && point.value !== undefined) {
        values.set(point.key, String(point.value))
      }
    }
  }

  const pv1Power = optionalNumber(values, 'DCPowerPV1')
  const pv2Power = optionalNumber(values, 'DCPowerPV2')
  const pv3Power = optionalNumber(values, 'DCPowerPV3')
  const pv4Power = optionalNumber(values, 'DCPowerPV4')
  const stringPowers = [pv1Power, pv2Power, pv3Power, pv4Power].filter(
    (value): value is number => value !== undefined,
  )
  // Prefer the inverter's own total; fall back to the sum of known strings.
  const totalDcInput = optionalNumber(values, 'TotalDCInputPower')
  const pvPower = totalDcInput ??
    (stringPowers.length ? stringPowers.reduce((sum, value) => sum + value, 0) : undefined)
  if (pvPower === undefined) throw new Error('Missing Deye field: TotalDCInputPower')

  return {
    time: new Date(collectionTime * 1000).toISOString(),
    pvPower,
    pv1Power,
    pv2Power,
    pv3Power,
    pv4Power,
    pvToday: requiredNumber(values, 'PVDailyPowerGenerationActive'),
    pvTotal: requiredNumber(values, 'PVCumulativePowerGenerationActive'),
    batteryVoltage: requiredNumber(values, 'BatteryVoltage'),
    batterySoc: optionalNumber(values, 'SOC'),
    batteryPower: optionalNumber(values, 'BatteryPower'),
    loadPower: optionalNumber(values, 'TotalConsumptionPower'),
    gridPower: optionalNumber(values, 'TotalGridPower'),
    dailyConsumption: optionalNumber(values, 'DailyConsumption'),
    dailyEnergyPurchased: optionalNumber(values, 'DailyEnergyPurchased'),
    dailyGridFeedIn: optionalNumber(values, 'DailyGridFeedIn'),
    acTemperature: optionalNumber(values, 'AC Temperature'),
  }
}

export type DeyeToken = {
  accessToken: string
  // ISO 8601 UTC expiry computed from the response's expiresIn (seconds).
  expiresAt: string
}

export function parseDeyeToken(payload: unknown, now: number = Date.now()): DeyeToken {
  const response = assertDeyeSuccess(payload)
  const accessToken = response.accessToken
  if (typeof accessToken !== 'string' || accessToken === '') {
    throw new Error('Deye API did not return an access token')
  }
  const expiresIn = Number(response.expiresIn)
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error('Invalid Deye field: expiresIn')
  }
  return {
    accessToken,
    expiresAt: new Date(now + expiresIn * 1000).toISOString(),
  }
}
