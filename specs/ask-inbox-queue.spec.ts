import { expect, test } from 'vitest'

import { authoredMrs } from '../hooks/ask-inbox-authored'
import { queueMrs } from '../hooks/ask-inbox-queue'
import { todoMrs } from '../hooks/ask-inbox-todos'
import { combine } from '../hooks/inbox-signals'
import { NOW } from '../tests/fixtures'
import { AGO, MINUTES_AGO as ISO, answerFields as fields, answerNote as note } from '../tests/inbox_fixtures'

test('the review queue leaves out what you approved or wrote, and a to-do and the queue make one request', () => {
  const queue = queueMrs(
    'gitlab.com',
    {
      currentUser: {
        username: 'me',
        reviewRequestedMergeRequests: {
          nodes: [
            { ...fields(1), approvedBy: { nodes: [{ username: 'me' }] }, notes: { pageInfo: { hasPreviousPage: false }, nodes: [] } },
            { ...fields(2, 'me'), approvedBy: { nodes: [] }, notes: { pageInfo: { hasPreviousPage: false }, nodes: [] } },
            {
              ...fields(3),
              approvedBy: { nodes: [] },
              notes: { pageInfo: { hasPreviousPage: false }, nodes: [note(1, 5, 'alice', 'added 1 commit', 'commit'), note(2, 6, 'carol', 'a comment')] },
            },
          ],
        },
      },
    },
    NOW
  )
  expect(queue.mrs.map(one => one.iid)).toEqual([3])
  // Comments on someone else's MR are not the queue's news; their pushes are.
  expect(queue.mrs[0]?.signals.map(one => one.kind)).toEqual(['review_requested', 'pushed'])
  const asked = todoMrs('gitlab.com', {
    currentUser: {
      username: 'me',
      todos: { nodes: [{ action: 'review_requested', createdAt: ISO(60), body: '', targetUrl: null, author: { username: 'alice', name: 'Alice' }, targetEntity: fields(3) }] },
    },
  })
  const [both] = combine([queue, asked]).mrs
  expect(both?.inQueue).toBe(true)
  expect(both?.signals.filter(one => one.kind === 'review_requested').map(one => one.at)).toEqual([AGO(60)])
  expect(
    combine([
      authoredMrs(
        'gitlab.com',
        { currentUser: { username: 'me', opened: { nodes: [{ ...fields(9, 'me'), notes: { pageInfo: { hasPreviousPage: false }, nodes: [] } }] }, merged: { nodes: [] } } },
        NOW
      ),
    ]).mrs
  ).toEqual([])
})
