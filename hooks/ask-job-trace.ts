// A job's log, which GraphQL lacks, so it is read over REST as the job's trace (job-failures.ts asks; job-tail.ts cleans
// what it answers).
import { tailOf } from './job-tail'
import type { ModelLine } from './model-text'

/** The REST path of a job's log, which GitLab answers as text. */
export const jobTracePath = (path: string, id: number): string => `projects/${encodeURIComponent(path)}/jobs/${id}/trace`

/**
 * The last lines of the log in GitLab's answer, cleaned (`tailOf`). None for an answer that holds no log (any status but 200,
 * or 206 for a range), or one `isCut` says may be cut short, as what was read is then its start and not the end that says why.
 */
export function jobTailOf(answer: { status: number; text: string }, isCut: (text: string) => boolean): ModelLine[] {
  return (answer.status === 200 || answer.status === 206) && !isCut(answer.text) ? tailOf(answer.text) : []
}
