import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stationDay } from './stationDay.ts'

const instant = new Date('2026-12-23T22:30:00Z')

test('compares days in the requested zone', () => {
  assert.equal(stationDay(instant, 'Europe/Kyiv'), '2026-12-24')
  assert.equal(stationDay(instant, 'UTC'), '2026-12-23')
  assert.equal(stationDay(instant, 'America/Los_Angeles'), '2026-12-23')
})

test('falls back to Kyiv for an invalid zone', () => {
  assert.equal(stationDay(instant, 'Not/AZone'), '2026-12-24')
})
