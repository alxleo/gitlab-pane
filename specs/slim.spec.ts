import { expect, test } from 'vitest'

import type { GitLabVerdict } from '../hooks/ask-merge-status'
import { slimCard, slimVerdicts, withDetail } from '../hooks/slim'
import { heavyCard as heavy } from '../tests/fixtures'

test("every MR's merge verdict is kept, with only the checks a row reads", () => {
  const merging = { head: 'abc', isRebasing: false, isAutoMerging: false, canMerge: true, canPush: true }
  const verdicts = new Map<string, GitLabVerdict>([
    [
      'mixed',
      {
        merging,
        checks: [
          { id: 'NOT_OPEN', status: 'success' },
          { id: 'CONFLICT', status: 'failed' },
          { id: 'NEED_REBASE', status: 'success' },
          { id: 'CI_MUST_PASS', status: 'inactive' },
        ],
      },
    ],
    ['quiet', { merging, checks: [{ id: 'CI_MUST_PASS', status: 'inactive' }] }],
  ])
  expect([...slimVerdicts(verdicts)]).toEqual([
    [
      'mixed',
      {
        merging,
        checks: [
          { id: 'CONFLICT', status: 'failed' },
          { id: 'NOT_OPEN', status: 'success' },
        ],
      },
    ],
    ['quiet', { merging, checks: [] }],
  ])
})

test('the MR read whole has its description and threads put back, unless the shared card is newer than that read', () => {
  const whole = heavy(1)
  const shared = slimCard(whole)
  expect(shared.description).toBe('')
  expect(withDetail(shared, whole).description).toBe(whole.description)
  expect(withDetail(shared, whole).openThreads).toEqual(whole.openThreads)
  expect(withDetail(shared, whole).people.map(person => person.notes)).toEqual(whole.people.map(person => person.notes))
  // The MR changed after its words were read: the shared card says what the read cannot.
  expect(withDetail(shared, { ...whole, updatedAt: '2026-10-22T00:00:00Z' })).toBe(shared)
  // Read whole after it changed (a reply just posted from the page), ahead of the shared card: the newer words are drawn.
  const newer = { ...whole, updatedAt: '2026-10-24T00:00:00Z', openThreads: whole.openThreads.slice(0, 1) }
  expect(withDetail(shared, newer).openThreads).toEqual(newer.openThreads)
  // Why its page could not offer replies comes with the read that found it.
  expect(withDetail(shared, { ...whole, repliesOff: 'gitlab.com answered HTTP 400' }).repliesOff).toBe('gitlab.com answered HTTP 400')
  expect(withDetail(shared, whole).repliesOff).toBeUndefined()
  expect(withDetail(shared, undefined)).toBe(shared)
})
