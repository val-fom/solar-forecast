import assert from 'node:assert/strict'
import { test } from 'node:test'
import { legacyPvTotalKwh } from './legacyTotal.ts'

test('parses a valid constant', () => {
  assert.equal(legacyPvTotalKwh('1155.9'), 1155.9)
  assert.equal(legacyPvTotalKwh(' 88 '), 88)
})

test('missing or empty means no legacy energy', () => {
  assert.equal(legacyPvTotalKwh(undefined), 0)
  assert.equal(legacyPvTotalKwh(''), 0)
  assert.equal(legacyPvTotalKwh('  '), 0)
})

test('invalid or negative values are ignored', () => {
  assert.equal(legacyPvTotalKwh('abc'), 0)
  assert.equal(legacyPvTotalKwh('-5'), 0)
  assert.equal(legacyPvTotalKwh('Infinity'), 0)
})
