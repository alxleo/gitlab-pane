// What `/gitlab` says about background failures: the last one per source, as plain data the atom in failures.ts holds.
import { kindOf, messageOf } from './failure'
import { EMPTY, foreign, line, type ModelLine } from './model-text'

import type { FailureKind, Problems, ProblemSource } from '../types'

/** `all` with `error` as the source's last, replacing an older one in the same place. */
export const withProblem = (all: Problems, source: ProblemSource, error: unknown, at: number): Problems => ({
  ...all,
  [source]: { message: messageOf(error), kind: kindOf(error), at },
})

/**
 * Whether a failure only says that an optional tool is not installed. acli is not needed for the pane to work, so its
 * absence is not a failure to list in `/gitlab`: a ticket says it where it matters.
 */
export const isAbsentOptional = (source: string, kind: FailureKind): boolean => (source === 'jira' || source === 'jira-ticket') && kind === 'not-installed'

/** The sources only the session that reads GitLab works for: what it tells the others, who read nothing and so could say nothing. */
export const LEADER_SOURCES: readonly ProblemSource[] = ['gitlab', 'jira-moves', 'usual', 'avatars', 'suggested']

/** A failure as the leader tells it to the others; one on an older version does not say when it was. */
export type SharedProblem = { message: string; kind: FailureKind; at?: number }

/** What the leader has last failed with, to put in the snapshot. */
export const leaderProblems = (all: Problems): Record<string, SharedProblem> =>
  Object.fromEntries(LEADER_SOURCES.flatMap(source => (all[source] !== undefined ? [[source, all[source]]] : [])))

/** The leader's problems as this session's list of them; one that does not say when it was is stamped with `readAt`, when the leader last read. */
export const reportedProblems = (shared: Readonly<Record<string, SharedProblem>>, readAt: number): Problems =>
  Object.fromEntries(LEADER_SOURCES.flatMap(source => (shared[source] !== undefined ? [[source, { at: readAt, ...shared[source] }]] : [])))

/**
 * What a session has to say of failures once it has read GitLab in the last leader's place: its `own`, and what that one
 * `told` of any other source, until this session asks for it too. Its read has answered for `gitlab`, and run times that
 * failed before it last asked for them itself (`usualAt`) are older than what it knows.
 */
export const inherited = (own: Problems, told: Problems, usualAt: number | null): Problems => ({
  ...Object.fromEntries(Object.entries(told).filter(([source, { at }]) => source !== 'gitlab' && (source !== 'usual' || at > (usualAt ?? 0)))),
  ...own,
})

/** `all` without the source: it worked, so whatever it last failed with is no longer true. */
export const withoutProblem = (all: Problems, source: ProblemSource): Problems => Object.fromEntries(Object.entries(all).filter(([name]) => name !== source))

/**
 * The characters a source's words are cut to. One message can join a failure for each repo or MR on the pane, each some 160
 * characters long, and a cut would hide whichever come last: this holds sixty, and still bounds what a server sends.
 */
const PROBLEM_ROOM = 10_000

/**
 * One line per source that last failed, oldest source first, as `jira: acli is not installed (12:03:04 UTC)`. The words may
 * be GitLab's or Jira's, or come from the store, which any process of the user can write, so they are cleaned here, on the way out.
 */
export const problemLines = (all: Problems, note = EMPTY): ModelLine[] =>
  Object.entries(all)
    // An optional tool that is absent is said where it matters, not here.
    .filter(([source, { kind }]) => !isAbsentOptional(source, kind))
    .map(([source, { message, at }]) => line`${foreign(source)}: ${foreign(message, PROBLEM_ROOM)} (${foreign(new Date(at).toISOString().slice(11, 19))} UTC${note})`)

/** A problem without the time it was last seen at, to tell whether it is the same failure again. */
export function withoutTime(problem: SharedProblem | undefined): Omit<SharedProblem, 'at'> | undefined {
  if (problem === undefined) {
    return undefined
  }
  const { at: _, ...rest } = problem
  return rest
}
