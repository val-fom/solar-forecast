// Lifetime PV energy (kWh) of equipment that is no longer part of the report,
// so the `Total` line stays continuous instead of dropping when hardware is
// retired. Set `LEGACY_PV_TOTAL_KWH` (a GitHub variable, not a secret).
//
// The current value, 1155.9 kWh, was captured on 2026-12-23 and is the sum of:
//   - 88.9 kWh  final lifetime generation of the retired Growatt SPF inverter;
//   - 1067 kWh  final lifetime counter of the retired third MakeSkyBlue MPPT
//               (removed from `TUYA_DEVICE_ID` in the same change).
// Both counters stopped growing, so the constant never needs updating unless
// more equipment is retired. It must be applied together with removing that
// MPPT from `TUYA_DEVICE_ID`; otherwise its energy is counted twice.
// The raw value is passed in explicitly (no default), so callers and tests do
// not depend on the process environment.
export function legacyPvTotalKwh(raw: string | undefined): number {
  const text = raw?.trim()
  if (!text) return 0
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0) {
    // Keep the report working; a wrong constant only shifts the Total line.
    console.error('Ignoring invalid LEGACY_PV_TOTAL_KWH')
    return 0
  }
  return value
}
