import { expect, test } from 'vitest'

import { parseJson } from '../hooks/decode'
import { ACTOR_ROOM, EXCERPT_ROOM, MAX_MRS, MAX_SIGNALS, RULES, bounded, ruleNamed, sectionsOf, seenKey, seenKeyOf, staleSeenKeys } from '../hooks/inbox-rules'
import { readSnapshot } from '../hooks/inbox-snapshot'
import { AGO, inboxMr as mr, inboxSignal as signal, inboxSnapshot as snapshot } from '../tests/inbox_fixtures'

const itemsOf = (sections: ReturnType<typeof sectionsOf>, rule: string) => sections.find(section => section.rule === rule)?.items.map(item => item.key)

test('the rules are a fixed set, and each is found by its name or its title', () => {
  expect(RULES.map(rule => rule.name)).toEqual(['review-requested', 'mentions', 'build-failed', 'cant-merge', 'on-my-mrs', 'following'])
  expect(ruleNamed('on-my-mrs')?.title).toBe('On my MRs')
  expect(ruleNamed(" Can't merge ")?.name).toBe('cant-merge')
  expect(ruleNamed('people')).toBeUndefined()
})

test('an MR shows under a rule for the events that rule counts, since it was marked seen, and counts them by kind', () => {
  const mine = mr(1, [signal('comment', 30), signal('comment', 40), signal('approved', 50), signal('mentioned', 5)], { isMine: true, author: 'me' })
  const seen = { [seenKeyOf(snapshot([mine]), mine) ?? '']: AGO(35) }
  const sections = sectionsOf(snapshot([mine]), seen)
  const [item] = sections.find(section => section.rule === 'on-my-mrs')?.items ?? []
  // Only what came after the mark is new; the older events are still the card's history. A mention is not an event on your MR.
  expect(item?.unseen).toBe(1)
  expect(item?.counts).toEqual({ comment: 1 })
  expect(item?.activity.map(one => one.kind)).toEqual(['comment', 'comment', 'approved'])
  expect(itemsOf(sectionsOf(snapshot([mine]), {}), 'on-my-mrs')).toEqual(['gitlab.com/g/p!1'])
  expect(sectionsOf(snapshot([mine]), {}).find(section => section.rule === 'on-my-mrs')?.items[0]?.counts).toEqual({ comment: 2, approved: 1 })
  expect(itemsOf(sectionsOf(snapshot([mine]), { [seenKeyOf(snapshot([mine]), mine) ?? '']: AGO(1) }), 'on-my-mrs')).toEqual([])
  // A mention reaches Mentions whoever wrote the MR.
  expect(itemsOf(sections, 'mentions')).toEqual(['gitlab.com/g/p!1'])
})

test("events on your MR and events on someone else's go to different rules", () => {
  const theirs = mr(2, [signal('approved', 5), signal('pushed', 4)], { inQueue: true })
  const mine = mr(3, [signal('approved', 5), signal('pushed', 4, 'bob'), signal('review_requested', 3)], { isMine: true })
  const sections = sectionsOf(snapshot([theirs, mine]), {})
  // Someone else's approval is not yours to read; their push is, when you were asked to review.
  expect(itemsOf(sections, 'on-my-mrs')).toEqual(['gitlab.com/g/p!3'])
  expect(itemsOf(sections, 'review-requested')).toEqual(['gitlab.com/g/p!2'])
  expect(sections.find(section => section.rule === 'review-requested')?.items[0]?.counts).toEqual({ pushed: 1 })
})

test('the review queue keeps an MR until you approve it, without news it is grey, and news puts it first', () => {
  const quiet = mr(1, [signal('review_requested', 600)], { inQueue: true })
  const busy = mr(2, [signal('review_requested', 500), signal('pushed', 10)], { inQueue: true })
  const marks = Object.fromEntries([quiet, busy].map(one => [seenKeyOf(snapshot([one]), one) ?? '', AGO(100)]))
  const [first, second] = sectionsOf(snapshot([quiet, busy]), marks).find(section => section.rule === 'review-requested')?.items ?? []
  expect(first).toMatchObject({ key: 'gitlab.com/g/p!2', unseen: 1, counts: { pushed: 1 } })
  expect(second).toMatchObject({ key: 'gitlab.com/g/p!1', unseen: 0, counts: {} })
})

test('a ref is the shortest repo!iid no other MR shares', () => {
  const sections = sectionsOf(
    snapshot([mr(1, [signal('mentioned', 5)]), mr(1, [signal('mentioned', 6)], { path: 'h/p' }), mr(2, [signal('mentioned', 7)], { path: 'g/q/deep' })]),
    {}
  )
  expect(
    sections
      .find(section => section.rule === 'mentions')
      ?.items.map(item => item.ref)
      .toSorted()
  ).toEqual(['deep!2', 'g/p!1', 'h/p!1'])
})

test('a seen mark is kept per user and host, and only for MRs a host that answered still lists', () => {
  const kept = mr(1, [signal('comment', 5)], { isMine: true })
  const other = mr(1, [signal('comment', 5)], { host: 'git.corp.com', isMine: true })
  const hosts = { 'gitlab.com': { user: 'me', failure: null }, 'git.corp.com': { user: 'me', failure: { kind: 'network' as const, message: 'down' } } }
  const snap = snapshot([kept], hosts)
  const gone = seenKey('gitlab.com', 'me', 'g/gone', 9)
  const ofOtherUser = seenKey('gitlab.com', 'you', 'g/gone', 9)
  const ofDownHost = seenKey('git.corp.com', 'me', 'g/gone', 9)
  const keys = [seenKeyOf(snap, kept) ?? '', gone, ofOtherUser, ofDownHost, 'avatars', 'lease']
  expect(staleSeenKeys(keys, snap)).toEqual([gone])
  expect(seenKey('gitlab.com', 'me', 'g/p', 1)).not.toBe(seenKey('gitlab.com', 'you', 'g/p', 1))
  expect(seenKeyOf(snapshot([other], { 'git.corp.com': { user: null, failure: null } }), other)).toBeNull()
})

// ---- the snapshot --------------------------------------------------------------------------------------------------------

test('the snapshot the leader stores is bounded: fifty MRs of ten events stay under 128 kB as JSON, and read back whole', () => {
  const long = (what: string) => what.repeat(200)
  const full = bounded(
    Array.from({ length: 80 }, (_, i) =>
      mr(
        i,
        Array.from({ length: 40 }, (_signal, k) =>
          signal('comment', k + i, `reviewer.${'y'.repeat(30)}`.slice(0, ACTOR_ROOM), { note: String(1_000_000 + k), excerpt: 'x'.repeat(EXCERPT_ROOM) })
        ),
        {
          path: `acme-corp/platform/some-group/another-group/repo-${'x'.repeat(20)}`,
          title: long('t'),
          url: `https://git.example.com/${'g/'.repeat(30)}p/-/merge_requests/${i}`,
          inQueue: i % 2 === 0,
        }
      )
    )
  )
  expect(full.length).toBe(MAX_MRS)
  expect(full.every(one => one.signals.length === MAX_SIGNALS)).toBe(true)
  const text = JSON.stringify(snapshot(full))
  expect(text.length).toBeLessThan(128_000)
  expect(readSnapshot(parseJson(text))).toEqual(snapshot(full))
  expect(readSnapshot(null)).toBeNull()
})

test('a title is cut at the snapshot between characters, dropping a flag that does not fit whole', () => {
  expect(bounded([mr(1, [], { title: `${'t'.repeat(99)}🇺🇸tail` })]).map(one => one.title)).toEqual(['t'.repeat(99)])
})

// ---- following, "here", the notes and the cut ----------------------------------------------------------------------------

const everyone = { here: { isOn: false, repo: null }, followCount: 2 }

test('the Following rule lists the activity on the MRs of the people and projects followed, and nothing else', () => {
  const followed = mr(1, [signal('comment', 5, 'bob', { excerpt: 'hm' }), signal('approved', 6, 'carol'), signal('pushed', 7, 'alice')], { isFollowed: true })
  const stranger = mr(2, [signal('comment', 5)])
  const sections = sectionsOf(snapshot([followed, stranger]), {}, everyone)
  expect(itemsOf(sections, 'following')).toEqual(['gitlab.com/g/p!1'])
  expect(sections.find(section => section.rule === 'following')?.items[0]?.counts).toEqual({ comment: 1, approved: 1, pushed: 1 })
  // A followed MR's push is not a review you were asked for.
  expect(itemsOf(sections, 'review-requested')).toEqual([])
})

test('"here" narrows every section to the session\'s project, and says why when the session has none', () => {
  const here = mr(1, [signal('mentioned', 5)])
  const elsewhere = mr(2, [signal('mentioned', 5)], { path: 'g/other' })
  const snap = snapshot([here, elsewhere])
  expect(itemsOf(sectionsOf(snap, {}, { ...everyone, here: { isOn: true, repo: { host: 'gitlab.com', path: 'g/p' } } }), 'mentions')).toEqual(['gitlab.com/g/p!1'])
  expect(itemsOf(sectionsOf(snap, {}, { ...everyone, here: { isOn: true, repo: { host: 'git.corp.com', path: 'g/p' } } }), 'mentions')).toEqual([])
  const noRepo = sectionsOf(snap, {}, { ...everyone, here: { isOn: true, repo: null } })
  expect(noRepo.every(section => section.items.length === 0 && section.note === 'this session has no GitLab repo')).toBe(true)
  expect(itemsOf(sectionsOf(snap, {}, everyone), 'mentions')).toEqual(['gitlab.com/g/p!1', 'gitlab.com/g/other!2'])
})

test('an empty section says why when there is a reason: no token, nobody followed', () => {
  const tokenless = snapshot([], {
    'gitlab.com': { user: null, failure: { kind: 'no-token', message: 'no GitLab token for gitlab.com' } },
    'git.corp.com': { user: 'me', failure: null },
  })
  expect(sectionsOf(tokenless, {}, everyone).map(section => section.note)).toEqual(Array(6).fill('no token for gitlab.com'))
  const quiet = sectionsOf(snapshot([]), {}, { ...everyone, followCount: 0 })
  expect(quiet.map(section => section.note)).toEqual([null, null, null, null, null, 'name people or projects in the inboxFollow setting'])
  expect(sectionsOf(snapshot([mr(1, [signal('mentioned', 5)])]), {}, everyone).find(section => section.rule === 'mentions')?.note).toBeNull()
})

test('when GitLab kept older notes back, counts newer than the cut are lower bounds, and a mark past the cut makes them exact', () => {
  const cut = mr(1, [signal('comment', 10), signal('comment', 11)], { isMine: true, cutoff: AGO(12) })
  const item = (marked: number) => sectionsOf(snapshot([cut]), { [seenKeyOf(snapshot([cut]), cut) ?? '']: marked }).find(section => section.rule === 'on-my-mrs')?.items[0]
  expect(item(AGO(60))?.isCapped).toBe(true)
  expect(item(AGO(5))).toBeUndefined()
  expect(item(AGO(11.5))?.isCapped).toBe(false)
  expect(sectionsOf(snapshot([mr(2, [signal('comment', 10)], { isMine: true })]), {}).find(section => section.rule === 'on-my-mrs')?.items[0]?.isCapped).toBe(false)
})
