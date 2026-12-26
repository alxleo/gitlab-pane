import { expect, test } from 'vitest'

import { parseFollow } from '../hooks/inbox-follow'

test('the follow setting is people and projects, a list or a comma string, at most ten, nothing else', () => {
  expect(parseFollow(['@alice', 'g/p', 'g/p', 'nonsense', '@', ' @bob.b , g/sub/q '])).toEqual([
    { kind: 'user', name: 'alice' },
    { kind: 'project', name: 'g/p' },
    { kind: 'user', name: 'bob.b' },
    { kind: 'project', name: 'g/sub/q' },
  ])
  expect(parseFollow(Array.from({ length: 30 }, (_, i) => `@u${i}`)).length).toBe(10)
  expect(parseFollow(undefined)).toEqual([])
})
