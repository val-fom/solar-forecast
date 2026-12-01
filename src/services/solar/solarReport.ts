import { getDevicesStats } from '../device-stats/deviceStatsService'
import { getGrowattStats, type GrowattStats } from '../../integrations/growatt'
import type { DevicesStatsResult } from '../device-stats/deviceStats.types'
import { getSOC } from '../device-stats/getSOC'
import { fetchLatestGrowattStats, saveGrowattStats } from '../../persistence/dynamo/growattStatsRepository'

export type SolarReport = {
  tuya?: DevicesStatsResult
  growatt?: GrowattStats
  growattCachedAt?: string
  errors: string[]
}

const CACHE_WINDOW_MS = 5 * 60 * 1000

async function getGrowattForReport(): Promise<{
  stats: GrowattStats
  cachedAt?: string
}> {
  const deviceSn = process.env.GROWATT_DEVICE_SN?.trim()
  if (!deviceSn) throw new Error('Growatt device serial is not configured')
  const cached = await fetchLatestGrowattStats(deviceSn).catch((error) => {
    console.error('Growatt cache lookup failed:', error)
    return null
  })
  const age = cached ? Date.now() - Date.parse(cached.timestamp) : Infinity
  if (cached && !cached.payload.lost && age >= 0 && age < CACHE_WINDOW_MS) {
    return { stats: cached.payload, cachedAt: cached.timestamp }
  }

  let stats: GrowattStats
  try {
    stats = await getGrowattStats()
    if (stats.lost) throw new Error('Growatt device offline')
  } catch (error) {
    console.error('Growatt request failed:', error)
    if (cached && !cached.payload.lost && Date.now() >= Date.parse(cached.timestamp)) {
      return { stats: cached.payload, cachedAt: cached.timestamp }
    }
    throw error
  }

  try {
    await saveGrowattStats(stats, deviceSn)
  } catch (error) {
    console.error('Growatt stats persistence failed:', error)
  }
  return { stats }
}

export async function getSolarReport(): Promise<SolarReport> {
  const [tuya, growatt] = await Promise.allSettled([
    getDevicesStats(),
    getGrowattForReport(),
  ])
  return {
    tuya: tuya.status === 'fulfilled' ? tuya.value : undefined,
    growatt: growatt.status === 'fulfilled' ? growatt.value.stats : undefined,
    growattCachedAt: growatt.status === 'fulfilled' ? growatt.value.cachedAt : undefined,
    errors: [
      ...(tuya.status === 'rejected' ? ['Tuya MPPT unavailable'] : []),
      ...(growatt.status === 'rejected' ? ['Growatt unavailable'] : []),
    ],
  }
}

const fmt = (n: number | undefined): string =>
  n !== undefined && Number.isFinite(n) ? n.toFixed(1) : '—'
const validVoltage = (n: number | undefined): n is number =>
  n !== undefined && Number.isFinite(n) && n > 0
const kyivDay = (date: Date): string =>
  date.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })

export function formatSolarReport(report: SolarReport): string[] {
  const { tuya, growatt, growattCachedAt } = report
  // Prefer the live external MPPT bus voltage, especially with cached Growatt data.
  const voltage = validVoltage(tuya?.totals.bat_voltage)
    ? tuya.totals.bat_voltage
    : validVoltage(growatt?.batteryVoltage) ? growatt.batteryVoltage : undefined
  const soc = voltage !== undefined ? Math.floor(getSOC(voltage)) : undefined
  const batteryIcon = soc === undefined || soc < 0 ? '❌' : soc < 25 ? '🪫' : '🔋'

  // Use the known contributions, without silently presenting partial totals as complete.
  const sumKnown = (...values: (number | undefined)[]): number | undefined => {
    const known = values.filter((value): value is number =>
      value !== undefined && Number.isFinite(value))
    return known.length ? known.reduce((sum, value) => sum + value, 0) : undefined
  }
  const growattCurrent = growatt && voltage !== undefined
    ? growatt.pvPower / voltage
    : undefined
  const current = sumKnown(tuya?.totals.bat_current, growattCurrent)
  const power = sumKnown(tuya?.totals.power, growatt?.pvPower)
  const total = sumKnown(tuya?.totals.electric_total, growatt?.pvTotal)
  const cachedFromPreviousDay = growattCachedAt !== undefined &&
    kyivDay(new Date(growattCachedAt)) !== kyivDay(new Date())
  const growattToday = cachedFromPreviousDay ? undefined : growatt?.pvToday
  const mpptToday = tuya?.totals.electric_total_diff
  const mpptDaily = tuya?.devicesStats.map((device) => device.electric_total_diff) ?? []
  const today = sumKnown(mpptToday ?? sumKnown(...mpptDaily), growattToday)

  const powers = tuya ? tuya.devicesStats.map((device) => fmt(device.power)) : ['—']
  const daily = tuya ? mpptDaily.map(fmt) : ['—']
  powers.push(fmt(growatt?.pvPower))
  daily.push(fmt(growattToday))

  const complete = (...values: (number | undefined)[]): boolean =>
    values.every((value) => value !== undefined && Number.isFinite(value))
  const display = (value: number | undefined, unit: string, isComplete: boolean): string =>
    fmt(value) + ' ' + unit + (value !== undefined && !isComplete ? ' (partial)' : '')

  const lines = [
    '⚡ Current: ' + display(current, 'A', complete(tuya?.totals.bat_current, growattCurrent)),
    batteryIcon + ' Voltage: ' + fmt(voltage) + ' V (' + (soc === undefined || soc < 0 ? '—' : soc) + '%)',
    '🔌 Power: ' + display(power, 'W', complete(tuya?.totals.power, growatt?.pvPower)),
    '🔢 (' + powers.join(' + ') + ')',
    '📈 Total: ' + display(total, 'kWh', complete(tuya?.totals.electric_total, growatt?.pvTotal)),
    '📊 Today: ' + display(today, 'kWh', complete(mpptToday, growattToday)),
    '🔢 (' + daily.join(' + ') + ')',
  ]
  if (growattCachedAt) {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(growattCachedAt)) / 60000))
    lines.push('🕒 Growatt cache: ' + minutes + ' min ago')
  }
  if (report.errors.length) lines.push('⚠️ ' + report.errors.join('; '))
  return ['#solar', lines.join('\n')]
}
