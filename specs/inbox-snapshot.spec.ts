import { expect, test } from 'vitest'

import { parseJson } from '../hooks/decode'
import { carryOver, problemOf, readSnapshot } from '../hooks/inbox-snapshot'
import { NOW } from '../tests/fixtures'
import { inboxMr as mr, inboxSignal as signal, inboxSnapshot as snapshot } from '../tests/inbox_fixtures'

test('a host that did not answer keeps what it last said, with the reason; one that answered in part is fresh', () => {
  const was = snapshot([mr(1, [signal('comment', 5)], { host: 'a.com' }), mr(2, [signal('comment', 5)], { host: 'b.com' })], {
    'a.com': { user: 'me', failure: null },
    'b.com': { user: 'me', failure: null },
  })
  const down = { user: null, failure: { kind: 'network' as const, message: 'b.com failed' } }
  const now = carryOver(was, { at: NOW + 1, hosts: { 'a.com': { user: 'me', failure: null }, 'b.com': down }, mrs: [], landed: [] })
  expect(now.mrs.map(one => one.host)).toEqual(['b.com'])
  expect(now.hosts['b.com']).toEqual({ user: 'me', failure: down.failure })
  const partly = { at: NOW + 1, hosts: { 'a.com': { user: 'me', failure: null }, 'b.com': { user: 'me', failure: down.failure } }, mrs: [], landed: [] }
  expect(carryOver(was, partly)).toEqual(partly)
  expect(problemOf(now)).toBe('b.com: b.com failed')
  expect(problemOf(snapshot([]))).toBeNull()
})

test('a snapshot kept before merged MRs were listed reads as none merged, and a list keeps the entries that are entries', () => {
  const entry = {
    host: 'gitlab.com',
    path: 'g/p',
    iid: 3,
    title: 'thing',
    url: 'https://gitlab.com/g/p/-/merge_requests/3',
    mergedAt: NOW,
    targetBranch: 'main',
    sha: 'a'.repeat(40),
    build: { status: 'failed' as const, url: 'https://gitlab.com/g/p/-/pipelines/9' },
    checkedAt: NOW,
    hasFailed: false,
  }
  const { landed: _none, ...older } = snapshot([])
  expect(readSnapshot(parseJson(JSON.stringify(older)))).toEqual(snapshot([]))
  expect(readSnapshot(parseJson(JSON.stringify({ ...older, landed: [entry, { ...entry, iid: 'four' }] })))?.landed).toEqual([entry])
  // The silent host's merged MRs are the read's to keep (`knownLanded` carries them), so carrying over leaves them as they are.
  const was = snapshot([], { 'a.com': { user: 'me', failure: null } })
  const down = { at: NOW + 1, hosts: { 'a.com': { user: null, failure: { kind: 'network' as const, message: 'a.com failed' } } }, mrs: [], landed: [entry] }
  expect(carryOver(was, down).landed).toEqual([entry])
})
