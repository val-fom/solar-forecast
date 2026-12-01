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
const MAX_FALLBACK_AGE_MS = 60 * 60 * 1000

async function getGrowattForReport(): Promise<{
  stats: GrowattStats
  cachedAt?: string
}> {
  const cached = await fetchLatestGrowattStats().catch((error) => {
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
    if (cached && !cached.payload.lost && age >= 0 && age <= MAX_FALLBACK_AGE_MS) {
      return { stats: cached.payload, cachedAt: cached.timestamp }
    }
    throw error
  }

  try {
    await saveGrowattStats(stats)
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

  // Growatt PV power / bus voltage is a DC-bus equivalent, not net battery current.
  const current = tuya && growatt && voltage !== undefined
    ? tuya.totals.bat_current + growatt.pvPower / voltage
    : undefined
  const power = tuya && growatt ? tuya.totals.power + growatt.pvPower : undefined
  const total = tuya && growatt ? tuya.totals.electric_total + growatt.pvTotal : undefined
  const cachedFromPreviousDay = growattCachedAt !== undefined &&
    kyivDay(new Date(growattCachedAt)) !== kyivDay(new Date())
  const growattToday = cachedFromPreviousDay ? undefined : growatt?.pvToday
  const mpptToday = tuya?.totals.electric_total_diff
  const today = mpptToday !== undefined && growattToday !== undefined
    ? mpptToday + growattToday
    : undefined

  const powers = tuya ? tuya.devicesStats.map((device) => fmt(device.power)) : ['—']
  const daily = tuya
    ? tuya.devicesStats.map((device) => fmt(device.electric_total_diff))
    : ['—']
  powers.push(fmt(growatt?.pvPower))
  daily.push(fmt(growattToday))

  const lines = [
    '⚡ Current: ' + fmt(current) + ' A',
    batteryIcon + ' Voltage: ' + fmt(voltage) + ' V (' + (soc === undefined || soc < 0 ? '—' : soc) + '%)',
    '🔌 Power: ' + fmt(power) + ' W',
    '🔢 (' + powers.join(' + ') + ')',
    '📈 Total: ' + fmt(total) + ' kWh',
    '📊 Today: ' + fmt(today) + ' kWh',
    '🔢 (' + daily.join(' + ') + ')',
  ]
  if (growattCachedAt) {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(growattCachedAt)) / 60000))
    lines.push('🕒 Growatt cache: ' + minutes + ' min ago')
  }
  if (report.errors.length) lines.push('⚠️ ' + report.errors.join('; '))
  return ['#solar', lines.join('\n\n')]
}
