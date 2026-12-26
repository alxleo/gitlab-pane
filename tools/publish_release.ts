// Publishes the version Semantic Release computes for this commit of main: the `release` branch, its plugin tag and the
// source tag advance in one atomic push, then the GitHub Release is made. check.yml runs it once main's checks pass.
//
//   node --import ./tools/resolve_ts.ts tools/publish_release.ts
//
// It runs in the repository's root, on what the environment holds: GITHUB_SHA and GITHUB_REF (HEAD, on main),
// GITHUB_REPOSITORY, GITHUB_TOKEN and RUNNER_TEMP. It pushes and creates a release, so CI runs it, and
// tools/publish_release_check.ts against fakes.
import { spawn, spawnSync, type StdioOptions } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeSync } from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'

const CLAUDE = 'node_modules/.bin/claude'
const RELEASE = 'refs/remotes/origin/release'
const CAPTURED: StdioOptions = ['inherit', 'pipe', 'inherit']

/** What ends a run early, with the exit status to leave: a failing program's own. */
class Stop extends Error {
  readonly status: number

  constructor(message: string, status = 1) {
    super(message)
    this.status = status
  }
}

type Ran = { status: number; stdout: string }

/** A variable the run cannot do without: unset or empty stops it. */
function required(name: string): string {
  const value = process.env[name] ?? ''
  if (value === '') {
    throw new Stop(`${name} is not set`)
  }
  return value
}

/**
 * Runs a program to its end, without blocking, so that a signal is heard while it runs. No error repeats its arguments, as
 * a push's hold the token: the one `spawn` raises does, and so is not passed on.
 */
function ran(program: string, args: readonly string[], stdio: StdioOptions): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio })
    let stdout = ''
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.on('error', () => reject(new Stop(`${program} did not start`, 127)))
    child.on('close', (code, signal) => {
      // A program a signal ended has the status a shell gives it, 128 and the signal's number.
      const status = signal !== null ? 128 + constants.signals[signal] : (code ?? 1)
      // An interrupt ends the run whatever was running, where a plain failure may not: no `gh release view` cut short
      // may read as "there is no release".
      if (signal === 'SIGINT') {
        reject(new Stop(`${program} was interrupted`, status))
      } else {
        resolve({ status, stdout })
      }
    })
  })
}

/** Stops the run when the program failed; why, it has said itself. */
function must(program: string, done: Ran): void {
  if (done.status !== 0) {
    throw new Stop(`${program} exited ${done.status}`, done.status)
  }
}

/** Runs a program that must succeed, its output passing through. */
async function run(program: string, args: readonly string[]): Promise<void> {
  must(program, await ran(program, args, 'inherit'))
}

/** A run whose output is kept, without the newlines at its end. */
async function output(program: string, args: readonly string[]): Promise<Ran> {
  const done = await ran(program, args, CAPTURED)
  return { status: done.status, stdout: done.stdout.replace(/\n+$/u, '') }
}

/** What a program that must succeed printed. */
async function read(program: string, args: readonly string[]): Promise<string> {
  const done = await output(program, args)
  must(program, done)
  return done.stdout
}

/** Removes the scratch folder, first letting go of the worktree inside it. */
function discard(scratch: string): void {
  const checkout = join(scratch, 'published')
  if (statSync(join(checkout, '.git'), { throwIfNoEntry: false })?.isFile() === true) {
    const removed = spawnSync('git', ['worktree', 'remove', '--force', checkout], { stdio: 'inherit' })
    if (removed.status !== 0) {
      throw new Stop('git worktree remove failed', removed.status ?? 1)
    }
  }
  rmSync(scratch, { recursive: true })
}

/** Builds the release tree, commits it on top of `release`, tags it and its source, and pushes all three refs at once. */
async function push(scratch: string, source: string, tag: string, pluginTag: string): Promise<void> {
  const tree = join(scratch, 'tree')
  const checkout = join(scratch, 'published')

  await run('npm', ['run', 'release-tree', '--', 'build', tree, tag.slice(1)])
  await run(CLAUDE, ['plugin', 'validate', '--strict', tree])
  await run(CLAUDE, ['plugin', 'validate', '--strict', join(tree, '.claude-plugin', 'marketplace.json')])

  await run('git', ['worktree', 'add', '--detach', checkout, RELEASE])
  await run('git', ['-C', checkout, 'rm', '--quiet', '-r', '--', '.'])
  // Every file of the tree, the dot files too (the `/.`, which `join` would drop). A program of its own, so that an
  // interrupt during the copy ends the run.
  await run('cp', ['-a', `${tree}/.`, `${checkout}/`])
  await run('git', ['-C', checkout, 'add', '--all'])
  await run('git', [
    '-C',
    checkout,
    '-c',
    'user.name=github-actions[bot]',
    '-c',
    'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit',
    '--quiet',
    '-m',
    `release: ${tag}`,
    '-m',
    `Built from ${required('GITHUB_REPOSITORY')}@${source}.`,
  ])
  await run('git', ['tag', tag, source])
  // Should the commit not be read, git refuses the tag, and that is what stops the run.
  await run('git', ['tag', pluginTag, (await output('git', ['-C', checkout, 'rev-parse', 'HEAD'])).stdout])

  const auth = Buffer.from(`x-access-token:${required('GITHUB_TOKEN')}`).toString('base64')
  // Written at once, so the log knows to hide it before git can print anything.
  writeSync(1, `::add-mask::${auth}\n`)
  await run('git', [
    '-c',
    `http.extraheader=AUTHORIZATION: basic ${auth}`,
    'push',
    '--atomic',
    'origin',
    `refs/tags/${pluginTag}:refs/heads/release`,
    `refs/tags/${tag}`,
    `refs/tags/${pluginTag}`,
  ])
}

/**
 * Makes the GitHub Release of refs already pushed, unless it is there. If that call fails, the source and marketplace tags
 * already identify the same release, and a fresh checkout of this commit resumes here from them.
 */
async function announce(tag: string, pluginTag: string): Promise<void> {
  await run('git', ['merge-base', '--is-ancestor', `refs/tags/${pluginTag}`, RELEASE])
  if ((await ran('gh', ['release', 'view', tag], ['inherit', 'ignore', 'ignore'])).status !== 0) {
    const tagged = await output('git', ['rev-parse', `refs/tags/${pluginTag}^{commit}`])
    const newest = await output('git', ['rev-parse', RELEASE])
    await run('gh', ['release', 'create', tag, '--verify-tag', '--generate-notes', `--latest=${tagged.stdout === newest.stdout}`])
  }
}

async function publish(): Promise<void> {
  const source = await read('git', ['rev-parse', 'HEAD'])
  if (source !== required('GITHUB_SHA')) {
    throw new Stop('HEAD is not GITHUB_SHA')
  }
  if (required('GITHUB_REF') !== 'refs/heads/main') {
    throw new Stop('only refs/heads/main is published')
  }

  // A version already tagged here was pushed by an earlier run, which leaves its GitHub Release to check.
  const found = await read('git', ['tag', '--points-at', source, '--list', 'v[0-9]*'])
  const isPublished = found !== ''
  const tag = isPublished ? found : await read(process.execPath, ['--import', './tools/resolve_ts.ts', 'tools/release_version.ts'])
  if (tag === '') {
    return
  }
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/u.test(tag)) {
    throw new Stop(`not one version tag: ${tag}`)
  }
  const pluginTag = `plugin-${tag}`
  if (isPublished) {
    await announce(tag, pluginTag)
    return
  }

  const scratch = mkdtempSync(join(required('RUNNER_TEMP'), 'gitlab-pane-release.'))
  // From here on a hang-up or a termination discards the scratch folder before it ends the run.
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) {
    process.once(signal, () => {
      try {
        discard(scratch)
      } finally {
        process.kill(process.pid, signal)
      }
    })
  }
  try {
    await push(scratch, source, tag, pluginTag)
    await announce(tag, pluginTag)
  } finally {
    discard(scratch)
  }
}

// An interrupt is left to the program running: one that takes it and succeeds lets the run go on, as a shell does.
process.on('SIGINT', () => undefined)
try {
  await publish()
} catch (error) {
  if (!(error instanceof Stop)) {
    throw error
  }
  console.error(`publish_release: ${error.message}`)
  process.exitCode = error.status
  // An interrupt that ended the program running ends the run too, by the same signal, once the scratch folder is gone.
  if (error.status === 128 + constants.signals.SIGINT) {
    process.removeAllListeners('SIGINT')
    process.kill(process.pid, 'SIGINT')
  }
}
