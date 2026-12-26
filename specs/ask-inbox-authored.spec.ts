import { expect, test } from 'vitest'

import { authoredMrs, ownMrs } from '../hooks/ask-inbox-authored'
import { HORIZON_MS } from '../hooks/inbox-rules'
import { NOW } from '../tests/fixtures'
import { AGO, MINUTES_AGO as ISO, answerFields as fields, answerNote as note } from '../tests/inbox_fixtures'

/** What the user's own merged MRs carry beside who merged them, which the inbox's rules do not read. */
const LANDING = { targetBranch: 'main', mergeCommitSha: null, diffHeadSha: null }

test('the notes on your MR become approvals, reviews, pushes and comments by others, not bots, not you, not old ones', () => {
  const found = authoredMrs(
    'gitlab.com',
    {
      currentUser: {
        username: 'me',
        opened: {
          nodes: [
            {
              ...fields(1, 'me'),
              notes: {
                pageInfo: { hasPreviousPage: false },
                nodes: [
                  note(1, 10, 'bob', 'approved this merge request', 'approved'),
                  note(2, 20, 'bob', 'requested changes', 'requested_changes'),
                  note(3, 30, 'bob', 'left review comments', 'reviewed'),
                  // GitLab's own push note: the count, its commits as HTML, then a link to compare.
                  note(
                    4,
                    40,
                    'bob',
                    'added 2 commits\n\n<ul><li>0a1b2c3d4e5f60718293a4b5c6d7e8f901234567 - fix: name the <code>main</code> branch</li><li>89abcdef0123456789abcdef0123456789abcdef - fix the lint</li></ul>\n\n[Compare with previous version](/group/app/-/merge_requests/1/diffs?diff_id=2&start_sha=3)',
                    'commit'
                  ),
                  note(5, 50, 'bob', 'unapproved this merge request', 'unapproved'),
                  note(6, 60, 'carol', 'please\n  rename   this'),
                  note(7, 70, 'bot', 'pipeline ran', null, true),
                  note(8, 80, 'me', 'my own words'),
                  note(9, 90, 'bob', 'changed the title', 'title'),
                  note(10, HORIZON_MS / 60_000 + 5, 'bob', 'ancient'),
                  null,
                ],
              },
            },
          ],
        },
        merged: {
          nodes: [
            { ...fields(2, 'me'), ...LANDING, mergedAt: ISO(5), mergeUser: { username: 'dave', name: 'Dave' } },
            { ...fields(3, 'me'), ...LANDING, mergedAt: ISO(6), mergeUser: { username: 'me', name: 'Me' } },
          ],
        },
      },
    },
    NOW
  )
  expect(found.user).toBe('me')
  const [opened, merged] = found.mrs
  expect(opened?.isMine).toBe(true)
  expect(opened?.signals.map(one => `${one.kind}:${one.actor}:${one.excerpt}`)).toEqual([
    'approved:bob:',
    'changes_requested:bob:',
    'review:bob:',
    'pushed:bob:added 2 commits',
    'unapproved:bob:',
    'comment:carol:please rename this',
  ])
  expect(opened?.signals[0]?.note).toBe('1')
  // Merged by you is no news; by someone else it is.
  expect(found.mrs.length).toBe(2)
  expect(merged?.signals).toEqual([{ kind: 'merged', actor: 'dave', at: AGO(5), note: null, excerpt: '' }])
})

test("an actor's name is cut between characters, in a note and in a merge", () => {
  const name = `${'u'.repeat(39)}🇺🇸tail`
  const found = authoredMrs(
    'gitlab.com',
    {
      currentUser: {
        username: 'me',
        opened: { nodes: [{ ...fields(1, 'me'), notes: { pageInfo: { hasPreviousPage: false }, nodes: [note(1, 10, name, 'hello')] } }] },
        merged: { nodes: [{ ...fields(2, 'me'), ...LANDING, mergedAt: ISO(5), mergeUser: { username: name, name: 'Una' } }] },
      },
    },
    NOW
  )
  // 40 units: 39 letters and a flag make 43, so the flag goes whole.
  expect(found.mrs.map(one => one.signals.map(each => each.actor))).toEqual([['u'.repeat(39)], ['u'.repeat(39)]])
})

test('the cut is read from the notes GitLab sent: the oldest, when older ones were kept back', () => {
  const some = [note(1, 10, 'bob', 'a'), note(2, 20, 'bob', 'b')]
  const read = (hasPreviousPage: boolean) =>
    authoredMrs(
      'gitlab.com',
      { currentUser: { username: 'me', opened: { nodes: [{ ...fields(1, 'me'), notes: { pageInfo: { hasPreviousPage }, nodes: some } }] }, merged: { nodes: [] } } },
      NOW
    ).mrs[0]?.cutoff
  expect(read(true)).toBe(AGO(20))
  expect(read(false)).toBeNull()
})

test('the read of the user’s MRs also names the user and every MR of theirs merged, by card key, whoever merged it', () => {
  const data = {
    currentUser: {
      username: 'alex',
      opened: { nodes: [] },
      merged: {
        nodes: [
          {
            iid: '9',
            state: 'merged' as const,
            title: 'feat: [ABC-1] x',
            webUrl: null,
            draft: false,
            createdAt: '',
            author: null,
            project: { fullPath: 'g/p' },
            ...LANDING,
            mergedAt: null,
            mergeUser: null,
          },
          null,
        ],
      },
    },
  }
  expect(ownMrs('gitlab.com', data)).toEqual({ user: 'alex', merged: [{ key: 'gitlab.com/g/p!9', iid: 9, title: 'feat: [ABC-1] x' }] })
  expect(ownMrs('gitlab.com', null)).toEqual({ user: null, merged: [] })
})
