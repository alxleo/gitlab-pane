import { expect, test } from 'vitest'

import { pinnedQuery } from '../hooks/ask-pinned'
import { pin, project } from '../tests/fixtures'

test('a pinned MR is asked for by its path and number, one query each, and a project of its own host', () => {
  expect(
    pinnedQuery(
      { ...pin(7), path: 'g/q' },
      { hasMergeVerdict: true, hasReviewStates: true, hasTodoEntity: true, hasDiffLines: true, hasCommentFilter: true, hasSuggestedApprovers: true }
    ).variables
  ).toEqual({
    path: 'g/q',
    iid: '7',
  })
  expect(project('g/q').fullPath).toBe('g/q')
})
