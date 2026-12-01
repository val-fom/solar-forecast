// Growatt's observed time format is YYYY-MM-DD HH:mm:ss without an offset.
// For this installation, interpret it as Europe/Kyiv plant-local time.
const plantTimeZone = 'Europe/Kyiv'
const plantClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: plantTimeZone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
})

function localAsUtc(timestamp: number): number {
  const parts = Object.fromEntries(
    plantClock.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]),
  )
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day,
    +parts.hour, +parts.minute, +parts.second)
}

export function parseGrowattTime(value: string): number | undefined {
  const normalized = value.trim().replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    const timestamp = Date.parse(normalized)
    return Number.isFinite(timestamp) ? timestamp : undefined
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) return undefined
  const wallClock = Date.parse(normalized + 'Z')
  if (!Number.isFinite(wallClock) ||
    new Date(wallClock).toISOString().slice(0, 19) !== normalized) return undefined

  // Test offsets on either side of the local date to handle DST transitions.
  // In an ambiguous repeated hour, choose the earlier instant conservatively.
  const candidates = [-86400000, 86400000].map((delta) => {
    const probe = wallClock + delta
    return wallClock - (localAsUtc(probe) - probe)
  }).filter((candidate) => localAsUtc(candidate) === wallClock)
  return candidates.length ? Math.min(...candidates) : undefined
}

export function kyivDay(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: plantTimeZone })
}
