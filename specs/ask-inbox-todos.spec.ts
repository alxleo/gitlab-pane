import { expect, test } from 'vitest'

import { todoMrs } from '../hooks/ask-inbox-todos'
import type { TodoActionEnum } from '../hooks/gitlab.generated'
import { AGO, MINUTES_AGO as ISO, answerFields as fields } from '../tests/inbox_fixtures'

test("to-dos on MRs become mentions, reviews, failed builds and unmergeable MRs; the others are not the inbox's news", () => {
  const todo = (action: TodoActionEnum, iid: number, body = 'x') => ({
    action,
    createdAt: ISO(iid),
    body,
    targetUrl: `https://gitlab.com/g/p/-/merge_requests/${iid}#note_77`,
    author: { username: 'dave', name: 'Dave' },
    targetEntity: fields(iid),
  })
  const found = todoMrs('gitlab.com', {
    currentUser: {
      username: 'me',
      todos: {
        nodes: [
          todo('mentioned', 1, '@me hi'),
          todo('directly_addressed', 2),
          todo('review_submitted', 3),
          todo('build_failed', 4),
          todo('unmergeable', 5),
          todo('approval_required', 6),
          todo('assigned', 7),
          { ...todo('mentioned', 8), targetEntity: { webUrl: 'https://gitlab.com/g/p/-/issues/8' } },
          null,
        ],
      },
    },
  })
  expect(found.mrs.map(one => `${one.iid}:${one.signals[0]?.kind}`)).toEqual(['1:mentioned', '2:mentioned', '3:review', '4:build_failed', '5:unmergeable', '6:review_requested'])
  expect(found.mrs[0]?.signals[0]).toEqual({ kind: 'mentioned', actor: 'dave', at: AGO(1), note: '77', excerpt: '@me hi' })
  expect(todoMrs('gitlab.com', null)).toEqual({ user: null, mrs: [] })
})
