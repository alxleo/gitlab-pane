import { expect, test } from 'vitest'

import { isRefTo, parseRef, parseRemote } from '../hooks/inbox-refs'

test("references name an MR by its path from the end, and a git remote names the session's repo", () => {
  expect(parseRef('p!7')).toEqual({ path: 'p', iid: 7 })
  expect(parseRef('g/sub/p!7')).toEqual({ path: 'g/sub/p', iid: 7 })
  expect(parseRef('p!x')).toBeNull()
  expect(parseRef('https://gitlab.com/g/p/-/merge_requests/7')).toBeNull()
  expect(isRefTo({ path: 'p', iid: 7 }, 'g/sub/p', 7)).toBe(true)
  expect(isRefTo({ path: 'sub/p', iid: 7 }, 'g/sub/p', 7)).toBe(true)
  expect(isRefTo({ path: 'ub/p', iid: 7 }, 'g/sub/p', 7)).toBe(false)
  expect(isRefTo({ path: 'p', iid: 7 }, 'g/p', 8)).toBe(false)
  expect(parseRemote('git@gitlab.com:g/p.git')).toEqual({ host: 'gitlab.com', path: 'g/p' })
  expect(parseRemote('ssh://git@git.corp.com:2222/g/sub/p.git')).toEqual({ host: 'git.corp.com', path: 'g/sub/p' })
  expect(parseRemote('https://git.corp.com:8443/g/p')).toEqual({ host: 'git.corp.com:8443', path: 'g/p' })
  expect(parseRemote('/local/path')).toBeNull()
})
