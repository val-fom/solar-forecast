import { getDevicesStats } from '../device-stats/deviceStatsService'
import { getDeyeStats, type DeyeStats } from '../../integrations/deye'
import type { DevicesStatsResult } from '../device-stats/deviceStats.types'
import { getSOC } from '../device-stats/getSOC'
import { stationDay } from './stationDay'
import { legacyPvTotalKwh } from './legacyTotal'
import {
  fetchLatestDeyeStats,
  saveDeyeStats,
} from '../../persistence/dynamo/deyeRepository'

export type SolarReport = {
  tuya?: DevicesStatsResult
  deye?: DeyeStats
  deyeCachedAt?: string
  errors: string[]
}

// A stored sample younger than this is reused instead of calling Deye again
// (protects the API from repeated /solar presses).
const CACHE_WINDOW_MS = 60 * 1000
// A measurement older than this is labelled "stale" in the report.
const STALE_AFTER_MS = 5 * 60 * 1000

// Expose only known, non-sensitive diagnostic messages to Telegram.
function deyeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (/^Deye API HTTP status \d{3}$/.test(message)) return message
  if (/^Deye API returned code \d+$/.test(message)) return message
  if (/^(Missing|Invalid) Deye field: [A-Za-z0-9_ -]+$/.test(message))
    return message
  if (
    [
      'Deye credentials are not configured',
      'Unexpected Deye API response shape',
      'Deye API did not return device data',
      'Deye API did not return the configured device',
      'Deye API did not return an access token',
    ].includes(message)
  )
    return message
  if (/aborted after \d+ms$/.test(message)) return 'Deye request timed out'
  if (error instanceof SyntaxError) return 'Deye invalid JSON response'
  return 'Deye request failed (see CloudWatch)'
}

// Upstream response text can end up in exception messages (for example a JSON
// parse error), so logs get only the error type and a network error code.
function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error
  const code = (error as { cause?: { code?: unknown } })?.cause?.code
  return typeof code === 'string' ? `${name} ${code}` : name
}

async function getDeyeForReport(): Promise<{
  stats: DeyeStats
  cachedAt?: string
  warning?: string
}> {
  const deviceSn = process.env.DEYE_DEVICE_SN?.trim()
  if (!deviceSn) throw new Error('Deye credentials are not configured')
  const cached = await fetchLatestDeyeStats(deviceSn).catch((error) => {
    console.error('Deye cache lookup failed:', error)
    return null
  })
  const age = cached ? Date.now() - Date.parse(cached.timestamp) : Infinity
  if (cached && age >= 0 && age < CACHE_WINDOW_MS) {
    return { stats: cached.payload, cachedAt: cached.timestamp }
  }

  let stats: DeyeStats
  try {
    stats = await getDeyeStats()
  } catch (error) {
    console.error(
      'Deye request failed:',
      deyeErrorMessage(error),
      describeError(error),
    )
    if (cached && Date.now() >= Date.parse(cached.timestamp)) {
      return {
        stats: cached.payload,
        cachedAt: cached.timestamp,
        warning: deyeErrorMessage(error),
      }
    }
    throw error
  }

  try {
    await saveDeyeStats(stats, deviceSn)
  } catch (error) {
    console.error('Deye stats persistence failed:', error)
  }
  return { stats }
}

export async function getSolarReport(): Promise<SolarReport> {
  const [tuya, deye] = await Promise.allSettled([
    getDevicesStats(),
    getDeyeForReport(),
  ])
  return {
    tuya: tuya.status === 'fulfilled' ? tuya.value : undefined,
    deye: deye.status === 'fulfilled' ? deye.value.stats : undefined,
    deyeCachedAt: deye.status === 'fulfilled' ? deye.value.cachedAt : undefined,
    errors: [
      ...(tuya.status === 'rejected' ? ['Tuya MPPT unavailable'] : []),
      ...(deye.status === 'rejected'
        ? [deyeErrorMessage(deye.reason)]
        : deye.value.warning
          ? [deye.value.warning]
          : []),
    ],
  }
}

const fmt = (n: number | undefined): string =>
  n !== undefined && Number.isFinite(n) ? n.toFixed(1) : '—'
const validVoltage = (n: number | undefined): n is number =>
  n !== undefined && Number.isFinite(n) && n > 0

export function formatSolarReport(report: SolarReport): string[] {
  const { tuya, deye, deyeCachedAt } = report
  // Prefer the live external MPPT bus voltage, especially with cached Deye data.
  const voltage = validVoltage(tuya?.totals.bat_voltage)
    ? tuya.totals.bat_voltage
    : validVoltage(deye?.batteryVoltage)
      ? deye.batteryVoltage
      : undefined
  const soc = voltage !== undefined ? Math.floor(getSOC(voltage)) : undefined
  const batteryIcon =
    soc === undefined || soc < 0 ? '❌' : soc < 25 ? '🪫' : '🔋'

  // Use the known contributions, without silently presenting partial totals as complete.
  const sumKnown = (...values: (number | undefined)[]): number | undefined => {
    const known = values.filter(
      (value): value is number => value !== undefined && Number.isFinite(value),
    )
    return known.length
      ? known.reduce((sum, value) => sum + value, 0)
      : undefined
  }
  const deyeCurrent =
    deye && voltage !== undefined ? deye.pvPower / voltage : undefined
  const current = sumKnown(tuya?.totals.bat_current, deyeCurrent)
  const power = sumKnown(tuya?.totals.power, deye?.pvPower)
  // Lifetime energy of retired hardware (Growatt, an old MPPT) is added only
  // when something live is known, so an outage still shows an em dash.
  const liveTotal = sumKnown(tuya?.totals.electric_total, deye?.pvTotal)
  const total =
    liveTotal === undefined
      ? undefined
      : liveTotal + legacyPvTotalKwh(process.env.LEGACY_PV_TOTAL_KWH)
  const now = Date.now()
  const parsedAt = deye ? Date.parse(deye.time) : NaN
  const measuredAt = Number.isFinite(parsedAt) ? parsedAt : undefined
  const measurementAge = measuredAt !== undefined ? now - measuredAt : undefined
  const measurementIsKnown = measurementAge !== undefined && measurementAge >= 0
  const deyeToday =
    measurementIsKnown &&
    measuredAt !== undefined &&
    stationDay(new Date(measuredAt)) === stationDay(new Date(now))
      ? deye?.pvToday
      : undefined
  const mpptToday = tuya?.totals.electric_total_diff
  const mpptDaily =
    tuya?.devicesStats.map((device) => device.electric_total_diff) ?? []
  const today = sumKnown(mpptToday ?? sumKnown(...mpptDaily), deyeToday)

  const powers = tuya
    ? tuya.devicesStats.map((device) => fmt(device.power))
    : ['—']
  const daily = tuya ? mpptDaily.map(fmt) : ['—']
  powers.push(fmt(deye?.pvPower))
  daily.push(fmt(deyeToday))

  const complete = (...values: (number | undefined)[]): boolean =>
    values.every((value) => value !== undefined && Number.isFinite(value))
  const display = (
    value: number | undefined,
    unit: string,
    isComplete: boolean,
  ): string =>
    fmt(value) +
    ' ' +
    unit +
    (value !== undefined && !isComplete ? ' (partial)' : '')

  const lines = [
    '⚡ Current: ' +
      display(current, 'A', complete(tuya?.totals.bat_current, deyeCurrent)),
    batteryIcon +
      ' Voltage: ' +
      fmt(voltage) +
      ' V (' +
      (soc === undefined || soc < 0 ? '—' : soc) +
      '%)',
    '🔌 Power: ' +
      display(power, 'W', complete(tuya?.totals.power, deye?.pvPower)),
    '🔢 (' + powers.join(' + ') + ')',
    '📈 Total: ' +
      display(
        total,
        'kWh',
        complete(tuya?.totals.electric_total, deye?.pvTotal),
      ),
    '📊 Today: ' + display(today, 'kWh', complete(mpptToday, deyeToday)),
    '🔢 (' + daily.join(' + ') + ')',
  ]
  if (deye) {
    const cached = deyeCachedAt !== undefined ? ' (cached)' : ''
    if (!measurementIsKnown || measurementAge === undefined) {
      lines.push('⚠️ Deye measurement time unknown' + cached)
    } else {
      const seconds = Math.floor(measurementAge / 1000)
      const stale = measurementAge >= STALE_AFTER_MS ? ', stale' : ''
      const status =
        deyeCachedAt !== undefined
          ? ' (cached' + stale + ')'
          : stale
            ? ' (stale)'
            : ''
      lines.push('🕒 Deye data: ' + seconds + ' s old' + status)
    }
  }
  if (report.errors.length) lines.push('⚠️ ' + report.errors.join('; '))
  return ['#solar', lines.join('\n')]
}
