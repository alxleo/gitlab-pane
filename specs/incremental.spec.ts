import { expect, test } from 'vitest'
import fc from 'fast-check'

import type { GitLabVerdict } from '../hooks/ask-merge-status'
import { cursorAfter, FULL_EVERY_MS, mergeReads, movingRows, OVERLAP_MS, scopeFor } from '../hooks/incremental'
import { toCard } from '../hooks/mr-card'
import { slimCard } from '../hooks/slim'
import { NOW, HOST, job, listed, pipe, rawMr, stage } from '../tests/fixtures'
import type { Merging, MrCard } from '../types'

test('between whole reads a host is asked only for what changed since, and a whole read comes round every five minutes', () => {
  const cursor = cursorAfter({ kind: 'open' }, NOW, undefined)
  expect(cursor).toEqual({ after: new Date(NOW - OVERLAP_MS).toISOString(), fullAt: NOW })
  expect(scopeFor(undefined, NOW, false)).toEqual({ kind: 'open' })
  expect(scopeFor(cursor, NOW + 60_000, false)).toEqual({ kind: 'since', after: cursor.after })
  expect(scopeFor(cursor, NOW + 60_000, true)).toEqual({ kind: 'open' })
  expect(scopeFor(cursor, NOW + FULL_EVERY_MS, false)).toEqual({ kind: 'open' })
  // A delta moves where the next one starts and leaves the time of the last whole read alone.
  expect(cursorAfter({ kind: 'since', after: cursor.after }, NOW + 60_000, cursor)).toEqual({ after: new Date(NOW + 60_000 - OVERLAP_MS).toISOString(), fullAt: NOW })
})

test('a delta replaces the cards that changed, drops the merged unless pinned, keeps verdicts with what GitLab says of merging, and a whole read forgets what it lacks', () => {
  const card = (iid: number, over: Partial<MrCard> = {}): MrCard => ({ ...toCard(HOST, rawMr(iid)), ...over })
  const passing = [{ id: 'CI_MUST_PASS', status: 'success' as const }]
  const conflict = [{ id: 'CONFLICT', status: 'failed' as const }]
  const merging = (head: string): Merging => ({ head, isRebasing: false, isAutoMerging: false, canMerge: true, canPush: true })
  const known = { mergeStatus: passing, merging: merging('old') }
  const base = [card(1, known), card(2, known), card(3, known), card(4, { isOpen: false })]
  const delta = mergeReads({
    scope: 'since',
    base,
    fetched: [card(2, { title: 'newer' }), card(3, { isOpen: false }), card(5)],
    singles: [],
    pinned: new Set(['gitlab.com/g/p!3']),
    verdicts: new Map([['gitlab.com/g/p!5', { checks: conflict, merging: merging('new') }]]),
    withoutJobs: new Set(),
  })
  const byIid = Object.fromEntries(delta.map(row => [row.iid, [row.title, row.isOpen, row.mergeStatus, row.merging?.head ?? null]]))
  // 4 closed and nobody pins it any more; 3 closed but pinned stays, so each session can unpin it, with no verdict; 1 and 2 keep theirs.
  expect(byIid).toEqual({
    1: ['fix: [ABC-1] thing 1', true, passing, 'old'],
    2: ['newer', true, passing, 'old'],
    3: ['fix: [ABC-1] thing 3', false, null, null],
    5: ['fix: [ABC-1] thing 5', true, conflict, 'new'],
  })
  const whole = mergeReads({ scope: 'open', base, fetched: [card(2)], singles: [], pinned: new Set(), verdicts: null, withoutJobs: new Set() })
  expect(whole.map(row => row.iid)).toEqual([2])
  expect(whole[0]).toMatchObject({ mergeStatus: null, merging: null })
  expect(movingRows([toCard(HOST, rawMr(1, { headPipeline: pipe('RUNNING') })), toCard(HOST, rawMr(2))]).map(row => row.iid)).toEqual([1])
})

test('an MR whose jobs could not be read keeps the jobs its row had of the same pipeline, and shows none of another', () => {
  const failing = (id: number) =>
    pipe('FAILED', { id: `gid://gitlab/Ci::Pipeline/${id}`, stages: { nodes: [stage('test', 'FAILED', [job('unit', 'FAILED'), job('lint', 'SUCCESS')])] } })
  const whole = (iid: number, id: number) => slimCard(toCard(HOST, rawMr(iid, { headPipeline: failing(id) })))
  const listedOnly = (iid: number, id: number) => slimCard(toCard(HOST, listed(rawMr(iid, { headPipeline: failing(id) }))))
  expect(listedOnly(1, 99).pipeline?.failed).toEqual([])
  const rows = mergeReads({
    scope: 'open',
    base: [whole(1, 99), whole(2, 98), whole(3, 99)],
    fetched: [listedOnly(1, 99), listedOnly(2, 99), listedOnly(3, 99)],
    singles: [whole(3, 99)],
    pinned: new Set(),
    verdicts: null,
    withoutJobs: new Set(['gitlab.com/g/p!1', 'gitlab.com/g/p!2']),
  })
  expect(rows.map(row => [row.iid, row.pipeline?.failed.map(one => one.name)])).toEqual([
    [1, ['unit']],
    [2, []],
    [3, ['unit']],
  ])
  // What the list read says of the pipeline stays: only what its jobs give comes from the row before.
  const moved = (card: MrCard): MrCard =>
    card.pipeline === undefined
      ? card
      : { ...card, pipeline: { ...card.pipeline, duration: 640, stages: card.pipeline.stages.map(one => ({ ...one, status: 'canceled' as const })) } }
  const [kept] = mergeReads({
    scope: 'open',
    base: [whole(1, 99)],
    fetched: [moved(listedOnly(1, 99))],
    singles: [],
    pinned: new Set(),
    verdicts: null,
    withoutJobs: new Set(['gitlab.com/g/p!1']),
  })
  expect([kept?.pipeline?.duration, kept?.pipeline?.stages.map(one => [one.status, one.jobs.map(each => each.name)]), kept?.pipeline?.failed.map(one => one.name)]).toEqual([
    640,
    [['canceled', ['unit']]],
    ['unit'],
  ])
  // The same pipeline in another state says nothing of its jobs now.
  const restarted = mergeReads({
    scope: 'open',
    base: [whole(1, 99)],
    fetched: [slimCard(toCard(HOST, listed(rawMr(1, { headPipeline: { ...failing(99), status: 'RUNNING' } }))))],
    singles: [],
    pinned: new Set(),
    verdicts: null,
    withoutJobs: new Set(['gitlab.com/g/p!1']),
  })
  expect(restarted[0]?.pipeline?.failed).toEqual([])
})

// ---- properties -------------------------------------------------------------------------------------------------------

/** An MR of the world GitLab holds: changing it bumps its version and its update time. */
type World = Map<number, { version: number; isOpen: boolean; updatedAt: number }>

const MINUTE = 60_000
const worldCard = (iid: number, mr: { version: number; isOpen: boolean; updatedAt: number }): MrCard => ({
  ...toCard(HOST, rawMr(iid)),
  title: `version ${mr.version}`,
  isOpen: mr.isOpen,
  updatedAt: new Date(mr.updatedAt).toISOString(),
})

/** GitLab's verdicts, which it gives for open MRs only. */
const verdictsOf = (world: World): Map<string, GitLabVerdict> =>
  new Map(
    [...world]
      .filter(([, mr]) => mr.isOpen)
      .map(([iid, mr]) => [
        `gitlab.com/g/p!${iid}`,
        {
          checks: [{ id: 'CI_MUST_PASS', status: (iid + mr.version) % 2 === 0 ? 'success' : 'failed' }],
          merging: { head: `v${mr.version}`, isRebasing: false, isAutoMerging: false, canMerge: true, canPush: true },
        },
      ])
  )

const rowsOf = (rows: readonly MrCard[]) => rows.toSorted((a, b) => a.key.localeCompare(b.key))

/** The rows a read leaves: a whole one, or a delta over the rows `base` of the read before. The pinned MRs the authored list lacks are read one by one. */
const readWorld = (world: World, pinned: ReadonlySet<number>, scope: 'open' | 'since', base: readonly MrCard[], after: string): MrCard[] => {
  const cards = [...world].map(([iid, mr]) => worldCard(iid, mr))
  return mergeReads({
    scope,
    base,
    fetched: scope === 'open' ? cards.filter(card => card.isOpen) : cards.filter(card => card.updatedAt > after),
    singles: cards.filter(card => !card.isOpen && pinned.has(card.iid)),
    pinned: new Set([...pinned].map(iid => `gitlab.com/g/p!${iid}`)),
    verdicts: verdictsOf(world),
    withoutJobs: new Set(),
  })
}

const worldArb = fc.dictionary(fc.integer({ min: 1, max: 8 }).map(String), fc.record({ version: fc.integer({ min: 0, max: 3 }), isOpen: fc.boolean() }), { maxKeys: 8 })
const changesArb = fc.dictionary(fc.integer({ min: 1, max: 10 }).map(String), fc.record({ isOpen: fc.boolean(), at: fc.integer({ min: 1, max: 59 }) }), { maxKeys: 10 })
const pinsArb = fc.uniqueArray(fc.integer({ min: 1, max: 10 }), { maxLength: 4 })

test('a delta read on a whole read is the whole read made fresh, for any MRs that changed, closed or appeared since', () => {
  fc.assert(
    fc.property(worldArb, changesArb, pinsArb, pinsArb, (initial, changes, earlier, later) => {
      const before: World = new Map(Object.entries(initial).map(([iid, mr]) => [Number(iid), { ...mr, updatedAt: NOW - 60 * MINUTE }]))
      const now: World = new Map(before)
      for (const [iid, change] of Object.entries(changes)) {
        // Whatever GitLab changes about an MR it stamps: a new version, a state, a time after the read before it.
        now.set(Number(iid), { version: (before.get(Number(iid))?.version ?? 0) + 1, isOpen: change.isOpen, updatedAt: NOW + change.at * MINUTE })
      }
      const whole = readWorld(before, new Set(earlier), 'open', [], '')
      const { after } = cursorAfter({ kind: 'open' }, NOW, undefined)
      const delta = readWorld(now, new Set(later), 'since', whole, after)
      expect(rowsOf(delta)).toEqual(rowsOf(readWorld(now, new Set(later), 'open', [], '')))
    })
  )
})
