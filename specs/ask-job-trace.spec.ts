import { expect, test } from 'vitest'

import { jobTailOf, jobTracePath } from '../hooks/ask-job-trace'

test("a job's log is asked for under its project path escaped as one segment", () => {
  expect(jobTracePath('group/sub/project', 4711)).toBe('projects/group%2Fsub%2Fproject/jobs/4711/trace')
})

test('the end of a log is read from a whole answer or a range of it, and from no other', () => {
  const read = (status: number) => jobTailOf({ status, text: 'make\nexit 2\n' }, () => false)
  expect(read(200)).toEqual(['make', 'exit 2'])
  expect(read(206)).toEqual(['make', 'exit 2'])
  for (const status of [202, 404, 500]) {
    expect(read(status)).toEqual([])
  }
})

test('a log that may have been cut short gives no lines, as what was read is then its start and not its end', () => {
  const isCut = (text: string) => text === 'the first of many lines'
  expect(jobTailOf({ status: 200, text: 'the first of many lines' }, isCut)).toEqual([])
  expect(jobTailOf({ status: 206, text: 'the first of many lines' }, isCut)).toEqual([])
})
