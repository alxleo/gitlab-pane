import { expect, test } from 'vitest'
import fc from 'fast-check'

import { parseJson } from '../hooks/decode'
import { failedCount, threadCount } from '../hooks/format'
import { toCard } from '../hooks/mr-card'
import { pinKey } from '../hooks/mr-url'
import { cardFacts } from '../hooks/row-facts'
import { slimCard } from '../hooks/slim'
import {
  FOOTER_MS,
  INBOX_EVERY_MS,
  isAlive,
  isInboxDue,
  isMoving,
  isPassDue,
  isPublished,
  keptCards,
  keptCardsByKey,
  MOVING_EVERY_MS,
  nextSnapshot,
  PINS_BEAT_MS,
  PINS_EXPIRY_MS,
  pollEvery,
  QUIET_EVERY_MS,
  readPinsRecord,
  readSnapshot,
  unionPins,
} from '../hooks/snapshot'
import type { ReadResult } from '../hooks/snapshot'
import { HOST, NOW, heavyCard as heavy, pin, pipe, rawMr } from '../tests/fixtures'
import type { MrCard } from '../types'

/** The most characters the snapshot of fifty such MRs may take: about a sixth of the store. */
const SNAPSHOT_BUDGET = 270_000

const read = (rows: MrCard[], over: Partial<ReadResult> = {}): ReadResult => ({
  rows,
  outcomes: [{ host: HOST, error: null }],
  error: null,
  kept: 0,
  cursors: {},
  pinned: [],
  extras: [],
  failures: {},
  problems: {},
  ...over,
})

test('fifty heavy MRs share a snapshot well under the store, and a slim card says what a full one does on a row', () => {
  const full = Array.from({ length: 50 }, (_, i) => heavy(2000 + i))
  const slim = full.map(slimCard)
  const snapshot = nextSnapshot(null, read(slim), 'a', NOW)
  // The store is one file of 4 MiB every session rewrites whole; the same cards whole would take most of it.
  const size = JSON.stringify(snapshot).length
  expect(size).toBeLessThan(SNAPSHOT_BUDGET)
  expect(JSON.stringify(full).length).toBeGreaterThan(size * 5)
  expect(readSnapshot(parseJson(JSON.stringify(snapshot)))).toEqual(snapshot)
  // What a row, the comment it quotes and a wake say is the same from the slim card.
  const [one] = full
  const [shared] = slim
  if (one === undefined || shared === undefined) {
    throw new Error('no card')
  }
  expect(cardFacts(shared, {})).toEqual(cardFacts(one, {}))
  // The first threads stay, and the rest are counted: the row says the same of how many there are.
  expect(threadCount(shared)).toBe(threadCount(one))
  if (shared.pipeline === undefined || one.pipeline === undefined) {
    throw new Error('no pipeline')
  }
  expect(failedCount(shared.pipeline)).toBe(failedCount(one.pipeline))
})

test('a snapshot changes its version only when something a session draws changed, or the footer is five minutes old', () => {
  const rows = [slimCard(heavy(1))]
  const first = nextSnapshot(null, read(rows), 'a', NOW)
  const quiet = nextSnapshot(first, read(rows, { cursors: { [HOST]: { after: 'x', fullAt: NOW } } }), 'b', NOW + 60_000)
  expect(quiet.version).toBe(first.version)
  expect([quiet.fetchedAt, quiet.attemptedAt, quiet.by]).toEqual([first.fetchedAt, NOW + 60_000, 'b'])
  const changed = nextSnapshot(quiet, read(rows.map(row => ({ ...row, title: 'other' }))), 'a', NOW + 120_000)
  expect(changed.version).not.toBe(first.version)
  const failed = nextSnapshot(quiet, read(rows, { outcomes: [{ host: HOST, error: 'down' }], error: 'down' }), 'a', NOW + 120_000)
  expect([failed.version === first.version, failed.fetchedAt, failed.hosts[HOST]]).toEqual([false, first.fetchedAt, { fetchedAt: first.fetchedAt, error: 'down' }])
  expect(nextSnapshot(first, read(rows), 'a', NOW + FOOTER_MS).version).not.toBe(first.version)
  expect(readSnapshot({ ...first, format: 0 })).toBeNull()
  expect(readSnapshot({ ...first, rows: [{ key: 'x' }] })).toBeNull()
  expect(readSnapshot(null)).toBeNull()
})

test('a failure travels with its time, the same one later is no new version, and a time no date can be made of is left out', () => {
  const down = (at: number) => ({ problems: { gitlab: { message: 'down', kind: 'network' as const, at } } })
  const first = nextSnapshot(null, read([], down(NOW)), 'a', NOW)
  expect(readSnapshot(parseJson(JSON.stringify(first)))?.problems).toEqual(down(NOW).problems)
  expect(nextSnapshot(first, read([], down(NOW + 1_000)), 'a', NOW + 1_000).version).toBe(first.version)
  expect(nextSnapshot(first, read([], { problems: { gitlab: { message: 'refused', kind: 'network', at: NOW } } }), 'a', NOW + 1_000).version).not.toBe(first.version)
  expect(readSnapshot({ ...first, ...down(1e300) })?.problems).toEqual({ gitlab: { message: 'down', kind: 'network' } })
})

test("every session's pins are published under its key, kept while it beats and dropped when it goes silent", () => {
  const record = { session: 'b', at: NOW, pins: [pin(2, 'watched'), pin(1)] }
  expect(readPinsRecord(parseJson(JSON.stringify(record)))).toEqual(record)
  expect(readPinsRecord({ ...record, pins: [{ url: 1 }] })).toBeNull()
  expect(unionPins([pin(1, 'raised')], [record], NOW + 1_000).map(pinKey)).toEqual(['gitlab.com/g/p!1', 'gitlab.com/g/p!2'])
  expect(unionPins([pin(1)], [record], NOW + PINS_EXPIRY_MS).map(pinKey)).toEqual(['gitlab.com/g/p!1'])
  // One session raised an MR that another only watches: the union has it raised, whichever session is asked.
  const raisedElsewhere = { session: 'a', at: NOW, pins: [pin(5, 'raised')] }
  expect(unionPins([pin(5, 'watched')], [raisedElsewhere], NOW).map(one => one.origin)).toEqual(['raised'])
  expect(unionPins([pin(5, 'raised')], [{ ...raisedElsewhere, pins: [pin(5, 'watched')] }], NOW).map(one => one.origin)).toEqual(['raised'])
  expect(unionPins([pin(5, 'watched')], [{ ...raisedElsewhere, pins: [pin(5, 'watched')] }], NOW).map(one => one.origin)).toEqual(['watched'])
  expect(isAlive(record, NOW + PINS_EXPIRY_MS - 1)).toBe(true)
  expect(isAlive({ ...record, at: NOW + PINS_EXPIRY_MS }, NOW)).toBe(false)
  expect(isPublished(record, record.pins, NOW + PINS_BEAT_MS - 1)).toBe(true)
  expect(isPublished(record, record.pins, NOW + PINS_BEAT_MS)).toBe(false)
  expect(isPublished(record, [pin(3)], NOW)).toBe(false)
  expect(isPublished(null, [], NOW)).toBe(false)
  expect(PINS_EXPIRY_MS).toBeGreaterThanOrEqual(3 * PINS_BEAT_MS)
})

test('the leader reads faster while a pinned pipeline runs and backs off after failures', () => {
  const running = toCard(HOST, rawMr(1, { headPipeline: pipe('RUNNING') }))
  const settled = toCard(HOST, rawMr(2, { headPipeline: pipe('SUCCESS') }))
  expect(isMoving([running, settled], [pin(1)])).toBe(true)
  expect(isMoving([running, settled], [pin(2)])).toBe(false)
  expect(isMoving([running], [])).toBe(false)
  expect([pollEvery(0, true), pollEvery(0, false), pollEvery(1, true), pollEvery(2, false), pollEvery(9, false)]).toEqual([
    MOVING_EVERY_MS,
    QUIET_EVERY_MS,
    120_000,
    240_000,
    600_000,
  ])
})

test('cards an older version kept, without what GitLab says of merging, are left out of what the session draws', () => {
  const card = toCard(HOST, rawMr(12))
  const older = Object.fromEntries(Object.entries(toCard(HOST, rawMr(13))).filter(([field]) => field !== 'merging'))
  expect(keptCards([card, older]).map(kept => kept.iid)).toEqual([12])
  expect(Object.keys(keptCardsByKey({ [card.key]: card, older }))).toEqual([card.key])
  // A card whose merge verdict was not read keeps its null.
  expect(keptCards([{ ...card, merging: null }])).toHaveLength(1)
})

test('the inbox is read first at once, then no more than once a minute, unless a person asks', () => {
  expect(isInboxDue(null, NOW, false)).toBe(true)
  expect(isInboxDue(NOW, NOW + INBOX_EVERY_MS - 1, false)).toBe(false)
  expect(isInboxDue(NOW, NOW + INBOX_EVERY_MS, false)).toBe(true)
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 10 * INBOX_EVERY_MS }), since => {
      expect(isInboxDue(NOW, NOW + since, true)).toBe(true)
      expect(isInboxDue(NOW, NOW + since, false)).toBe(since >= INBOX_EVERY_MS)
    })
  )
})

test('a pass over some keys is made first at once, then at its pace, or as soon as a key the last pass did not ask appears', () => {
  const EVERY = 30 * 60_000
  const last = { at: NOW, asked: ['a', 'b'] }
  expect(isPassDue(['a'], { at: null, asked: [] }, EVERY, NOW)).toBe(true)
  expect(isPassDue([], { at: null, asked: [] }, EVERY, NOW)).toBe(false)
  // A key the pass asked counts as read, whatever came of it: it waits for the next pass.
  expect(isPassDue(['a', 'b'], last, EVERY, NOW + EVERY - 1)).toBe(false)
  expect(isPassDue(['b'], last, EVERY, NOW + 1)).toBe(false)
  expect(isPassDue(['a', 'b'], last, EVERY, NOW + EVERY)).toBe(true)
  expect(isPassDue(['a', 'c'], last, EVERY, NOW + 1)).toBe(true)
  // A pass an older version kept names no key, so the first read after the update makes one.
  expect(isPassDue(['a'], { at: NOW, asked: undefined }, EVERY, NOW + 1)).toBe(true)
  fc.assert(
    fc.property(fc.uniqueArray(fc.string(), { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 3 * EVERY }), (keys, since) => {
      expect(isPassDue(keys, { at: NOW, asked: keys }, EVERY, NOW + since)).toBe(since >= EVERY)
    })
  )
})
