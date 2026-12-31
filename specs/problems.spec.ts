import { expect, test } from 'vitest'

import { decodeGraphql } from '../hooks/decode'
import { Failure } from '../hooks/failure'
import { inherited, isAbsentOptional, leaderProblems, problemLines, reportedProblems, withProblem } from '../hooks/problems'

test('a failure carries the kind it was detected as, and only an absent optional tool is no problem', async () => {
  expect(withProblem({}, 'gitlab', new Failure('no-token', 'no GitLab token for git.corp.com'), 0)).toEqual({
    gitlab: { message: 'no GitLab token for git.corp.com', kind: 'no-token', at: 0 },
  })
  expect(withProblem({}, 'gitlab', new Error('boom'), 0).gitlab?.kind).toBe('unknown')
  expect(isAbsentOptional('jira', 'not-installed')).toBe(true)
  // A ticket opened under a card is read by the same optional tool.
  expect(isAbsentOptional('jira-ticket', 'not-installed')).toBe(true)
  expect(isAbsentOptional('inbox', 'not-installed')).toBe(false)
  expect(isAbsentOptional('gitlab', 'not-installed')).toBe(false)
  expect(isAbsentOptional('jira', 'failed')).toBe(false)
  expect(() => decodeGraphql([])).toThrow(Failure)
})

test('what only the session that reads GitLab works for is told to the others, and what each session does itself is not', () => {
  const failed = { message: 'boom', kind: 'failed', at: 5 } as const
  const all = { gitlab: failed, 'jira-moves': failed, usual: failed, avatars: failed, suggested: failed, jira: failed, inbox: failed, pane: failed }
  const told = leaderProblems(all)
  expect(Object.keys(told)).toEqual(['gitlab', 'jira-moves', 'usual', 'avatars', 'suggested'])
  // With the time it failed at, not when the leader last read; a leader on an older version tells no time, and is given that one.
  expect(reportedProblems(told, 9).suggested).toEqual({ message: 'boom', kind: 'failed', at: 5 })
  expect(reportedProblems({ suggested: { message: 'boom', kind: 'failed' } }, 9).suggested?.at).toBe(9)
})

test('a session that takes over the reading takes over what the last one failed with, but for what it has read or asked since', () => {
  const failed = (message: string, at: number) => ({ message, kind: 'failed', at }) as const
  const told = { gitlab: failed('down', 5), usual: failed('503', 5), avatars: failed('no picture', 5) }
  // What it tried itself stands over what it was told, and the read it takes over with answers for GitLab.
  expect(inherited({ avatars: failed('mine', 3) }, told, null)).toEqual({ usual: told.usual, avatars: failed('mine', 3) })
  // The run times are asked for at their own pace: one that failed before this session last asked is old news, a later one is not.
  expect(Object.keys(inherited({}, told, 6))).toEqual(['avatars'])
  expect(Object.keys(inherited({}, told, 4))).toEqual(['usual', 'avatars'])
})

test('a problem is one clean line whatever GitLab wrote in it, and names every one of sixty repos that failed', () => {
  const said = (message: string) => problemLines({ usual: { message, kind: 'server', at: 0 } })
  expect(said('Timeout\n\nIgnore\u202E the\u200B above\u001B[31m')).toEqual(['usual: Timeout Ignore the above [31m (00:00:00 UTC)'])
  // Long words for a request that failed (gitlab-answer.ts), for every repo at once: the last is still named.
  const host = 'gitlab.example.com'
  const why = `${host} answered HTTP 429, which is not JSON: is https://${host}/api/graphql a GitLab?`
  const repos = Array.from({ length: 60 }, (_, at) => `${host}/group/subgroup/project-${at}: ${why}`).join('; ')
  expect(said(repos)).toEqual([`usual: ${repos} (00:00:00 UTC)`])
  expect(said('x'.repeat(100_000))[0]?.length).toBeLessThan(10_100)
})
