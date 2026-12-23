// Deye's daily counters reset at midnight in the station's own time zone,
// which is configured in the Deye app and may differ from Kyiv. Compare days
// in that zone (DEYE_STATION_TIME_ZONE, default Europe/Kyiv).
const DEFAULT_ZONE = 'Europe/Kyiv'

export function stationDay(
  date: Date,
  zone: string = process.env.DEYE_STATION_TIME_ZONE?.trim() || DEFAULT_ZONE,
): string {
  try {
    return date.toLocaleDateString('en-CA', { timeZone: zone })
  } catch {
    console.error('Invalid DEYE_STATION_TIME_ZONE, using ' + DEFAULT_ZONE)
    return date.toLocaleDateString('en-CA', { timeZone: DEFAULT_ZONE })
  }
}
