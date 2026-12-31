import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { line, type ModelLine } from './model-text'
import { isEqual } from './equal'
import { inherited, LEADER_SOURCES, leaderProblems, problemLines, reportedProblems, withoutProblem, withoutTime, withProblem } from './problems'
import { changeReads, readRole } from './data'
import type { Snapshot } from './snapshot'

import type { Problems, ProblemSource } from '../types'

// Where background failures go instead of vanishing: the last one per source, for `/gitlab` to list.
const problemsAtom = atom({ plugin: 'gitlab-pane', key: 'problems' } as const, {})
// What the session that reads GitLab failed with, as it told this one in its snapshot; this session's own are above.
const reportedAtom = atom({ plugin: 'gitlab-pane', key: 'reported' } as const, {})

/**
 * Keeps `error` as the source's last, replacing an older one. An optional tool that is not installed is kept too, as
 * `not-installed`, which `/gitlab` leaves out and the Inbox tab and a ticket show as unavailable.
 */
export async function record($: EngineInterface, source: ProblemSource, error: unknown): Promise<void> {
  const at = await $.clock.now()
  const known = await read($, problemsAtom)
  const next = withProblem(known, source, error, at)
  // The same failure again says the same: the time it last failed at is not worth redrawing the pane for.
  if (!isEqual(withoutTime(known[source]), withoutTime(next[source]))) {
    await update($, problemsAtom, () => next)
  }
}

/** The source worked: whatever it last failed with is no longer true. */
export async function clear($: EngineInterface, source: ProblemSource): Promise<void> {
  if (source in (await read($, problemsAtom))) {
    await update($, problemsAtom, all => withoutProblem(all, source))
  }
}

/** What the pane draws its first-run lines from; reading it here makes the pane redraw when a source fails or recovers. */
export async function drawnProblems($: EngineInterface): Promise<Problems> {
  const [own, told] = await Promise.all([read($, problemsAtom), read($, reportedAtom)])
  return { ...told, ...own }
}

/** What the leader last failed with, or took over from the one before it, to tell the others. */
export async function readLeaderProblems($: EngineInterface) {
  return leaderProblems(await read($, problemsAtom))
}

/**
 * This session begins to lead, or leads on after a reload. Until it reads, it takes the last leader's word for what failed,
 * as it may have missed that or let it go while nobody led. Run times known to have failed are asked for again at its first
 * read and not at their pace, as another session may have read them since, or may never have told that they still fail.
 */
export async function takeOver($: EngineInterface, last: Snapshot | null): Promise<void> {
  if (last !== null) {
    await setReportedProblems($, last)
  }
  if ('usual' in (await drawnProblems($))) {
    await changeReads($, reads => ({ ...reads, usualAt: null }))
  }
}

/**
 * This session has now read in the last leader's place, so what that one told is this session's to say from here on, to the
 * others too, until its own asking says otherwise (`inherited`).
 */
export async function inheritProblems($: EngineInterface): Promise<void> {
  const told = await read($, reportedAtom)
  if (Object.keys(told).length > 0) {
    await update($, problemsAtom, own => inherited(own, told))
    await update($, reportedAtom, () => ({}))
  }
}

/** What the last session to read GitLab for the others says, in its snapshot, that it failed with; null once that is no longer the last thing known. */
export async function setReportedProblems($: EngineInterface, from: Pick<Snapshot, 'problems' | 'fetchedAt' | 'attemptedAt'> | null): Promise<void> {
  const next = from !== null ? reportedProblems(from.problems, from.fetchedAt ?? from.attemptedAt) : {}
  if (!isEqual(await read($, reportedAtom), next)) {
    await update($, reportedAtom, () => next)
  }
}

/** A mod loading starts with no failures, as it starts with nothing else the pane says about itself. */
export async function forgetProblems($: EngineInterface): Promise<void> {
  await update($, problemsAtom, () => ({}))
}

/** A `.catch` handler that records for `source`. */
export function reported($: EngineInterface, source: ProblemSource): (error: unknown) => Promise<void> {
  return error => record($, source, error)
}

/**
 * Runs work nobody awaits, so a session ending mid-call leaves no unhandled rejection; a failure goes to `/gitlab`. The
 * `pane` source has no reader of its own to clear it, so work for it that succeeds clears the last failure.
 */
export function quietly($: EngineInterface, work: Promise<unknown>, source: ProblemSource = 'pane'): void {
  work
    .then(() => (source === 'pane' ? clear($, source) : undefined))
    .catch(reported($, source))
    .catch(() => undefined)
}

/** What a session that follows never works for: `gitlab` is not here, as its own tick can fail too. */
const LED_ONLY: ReadonlySet<string> = new Set([...LEADER_SOURCES.filter(source => source !== 'gitlab'), 'merged'])

/**
 * One line per source that last failed. What a session failed with while it led is left out while it follows, as the leader's
 * word stands for it; it is kept, since a session that leads again asks only once its pace says so, and knows no better until then.
 * What another session told is said as the last reader's word: that one may be gone, and this one not have read yet.
 */
export async function problems($: EngineInterface): Promise<ModelLine[]> {
  const [all, told, role] = await Promise.all([read($, problemsAtom), read($, reportedAtom), readRole($)])
  const own = role === 'follower' ? Object.fromEntries(Object.entries(all).filter(([source]) => !LED_ONLY.has(source))) : all
  const others = Object.fromEntries(Object.entries(told).filter(([source]) => !(source in own)))
  return [...problemLines(own), ...problemLines(others, line`, reported by the session that last read your MR list`)]
}
