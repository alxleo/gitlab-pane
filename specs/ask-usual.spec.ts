import { expect, test } from 'vitest'

import { readUsual, usualQuery } from '../hooks/ask-usual'

test('the usual run time is the middle half of recent successful MR pipelines, per project', async () => {
  const { operation, query, variables } = usualQuery('g/p')
  expect(operation).toBe('Usual')
  expect(query).toContain('pipelines(source: "merge_request_event", status: SUCCESS, first: 20)')
  expect(query).not.toContain('g/p')
  expect(variables).toEqual({ path: 'g/p' })
  const durations = [540, 600, 660, 700, 720, 780, 840, 900, 1000, 1200]
  const pipelines = (list: number[]) => ({ data: { project: { pipelines: { nodes: list.map(duration => ({ duration })) } } } })
  expect(readUsual(pipelines(durations))).toEqual({ low: 660, high: 900 })
  expect(readUsual(pipelines([60]))).toBeNull()
})

test('an answer of errors alone is the server failing, not a project with no run times', () => {
  const answer = { data: null, errors: [{ message: 'Timeout on validation of query' }] }
  expect(() => readUsual(answer)).toThrow(expect.objectContaining({ kind: 'server', message: 'Timeout on validation of query' }))
})
