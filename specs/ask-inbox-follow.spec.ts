import { expect, test } from 'vitest'

import { followedProjectMrs, followedUserMrs } from '../hooks/ask-inbox-follow'
import { NOW } from '../tests/fixtures'
import { MINUTES_AGO as ISO, answerFields as fields, answerNote as note } from '../tests/inbox_fixtures'

test('followed people and projects: their open MRs with activity, flagged, and what someone else is known to have merged, not you', () => {
  const group = {
    opened: { nodes: [{ ...fields(1, 'alice'), notes: { pageInfo: { hasPreviousPage: false }, nodes: [note(1, 10, 'bob', 'nice'), note(2, 11, 'me', 'mine')] } }] },
    merged: {
      nodes: [
        { ...fields(2, 'alice'), mergedAt: ISO(5), mergeUser: { username: 'dave', name: 'Dave' } },
        { ...fields(3, 'alice'), mergedAt: ISO(6), mergeUser: { username: 'me', name: 'Me' } },
        // GitLab names no one who merged it, or no time it was merged: nothing to say of it.
        { ...fields(4, 'alice'), mergedAt: ISO(7), mergeUser: null },
        { ...fields(5, 'alice'), mergedAt: null, mergeUser: { username: 'dave', name: 'Dave' } },
      ],
    },
  }
  const found = followedUserMrs('gitlab.com', { currentUser: { username: 'me' }, user: group }, NOW)
  expect(found.mrs.map(one => [one.iid, one.isFollowed, one.signals.map(each => each.kind)])).toEqual([
    [1, true, ['comment']],
    [2, true, ['merged']],
  ])
  expect(followedProjectMrs('gitlab.com', { currentUser: { username: 'me' }, project: null }, NOW)).toEqual({ user: 'me', mrs: [] })
})
