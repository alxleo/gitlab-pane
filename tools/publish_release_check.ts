// Checks tools/publish_release.ts against real Git. The workflow's other steps build and validate the real tree with both
// clients, so here the build and GitHub are fakes: a rejected atomic push, a failed GitHub Release and signals are tried
// against a bare repository on this disk.
//
//   node --import ./tools/resolve_ts.ts tools/publish_release_check.ts
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

// Stands in for `npm run release-tree -- build <tree> 0.4.5`. With FIXTURE_SIGNAL it first sends the publisher that signal,
// takes the one the publisher passes on, and builds all the same, so that only the publisher can end the run there.
const NPM = String.raw`#!/usr/bin/env node
const assert = require('node:assert')
const { mkdirSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
const [, , , , tree, version] = args
assert.deepStrictEqual(args, ['run', 'release-tree', '--', 'build', tree, '0.4.5'])
const build = () => {
  mkdirSync(tree)
  writeFileSync(tree + '/version', version + '\n')
}
const signal = process.env.FIXTURE_SIGNAL
if (signal === undefined) {
  build()
} else {
  process.on(signal, () => writeFileSync(process.env.RELEASE_FIXTURE + '/passed-on', signal))
  process.kill(process.ppid, signal)
  setTimeout(build, 500)
}
`

// Stands in for `gh release view` and `gh release create`; the release can be made only once `allow-create` is there. With
// FIXTURE_INTERRUPT a lookup sends the publisher SIGINT: at 'publisher' it takes the one passed on and still answers, and
// at 'both' it ends by one of its own, as Ctrl-C sends it to both.
const GH = String.raw`#!/usr/bin/env node
const assert = require('node:assert')
const { appendFileSync, existsSync, writeFileSync } = require('node:fs')
const [release, verb, tag, verify, , latest] = process.argv.slice(2)
const fixture = name => process.env.RELEASE_FIXTURE + '/' + name
assert.strictEqual(release, 'release')
assert.strictEqual(tag, 'v0.4.5')
if (verb === 'view') {
  process.exitCode = existsSync(fixture('published')) ? 0 : 1
  const interrupt = process.env.FIXTURE_INTERRUPT
  if (interrupt !== undefined) {
    if (interrupt === 'publisher') process.on('SIGINT', () => {})
    process.kill(process.ppid, 'SIGINT')
    if (interrupt === 'both') process.kill(process.pid, 'SIGINT')
    setTimeout(() => {}, 500)
  }
} else {
  assert.strictEqual(verb, 'create')
  writeFileSync(fixture('create-asked'), latest)
  assert.strictEqual(verify, '--verify-tag')
  assert.strictEqual(latest, '--latest=true')
  assert.ok(existsSync(fixture('allow-create')))
  appendFileSync(fixture('published'), tag + '\n')
}
`

// Stands in for tools/release_version.ts in one checkout: it interrupts the publisher alone, takes the signal passed on,
// and still answers a version.
const INTERRUPTING_VERSION = String.raw`process.on('SIGINT', () => {})
process.kill(process.ppid, 'SIGINT')
setTimeout(() => process.stdout.write('v0.4.5\n'), 500)
`

// Loaded into the publisher itself, for what no program it runs can do, each only where its variable is set:
// FIXTURE_BETWEEN raises that signal after one program has ended and before the next starts (the line that masks the token
// is written between the last tag and the push), FIXTURE_CLEANUP raises that signal as the cleanup's `git worktree remove`
// starts, and FIXTURE_CUT puts a program that SIGINT kills, before it prints, in place of `git rev-parse` of that ref. Once
// a signal is raised, a program started either way, but the cleanup's own, is noted in `started-after-signal`.
const PRELOAD = String.raw`
const fs = require('node:fs')
const programs = require('node:child_process')
const { syncBuiltinESMExports } = require('node:module')
const { FIXTURE_BETWEEN: between, FIXTURE_CLEANUP: cleanup, FIXTURE_CUT: cut, RELEASE_FIXTURE: fixture } = process.env
const { writeSync } = fs
const { spawn, spawnSync } = programs
let isRaised = false
const raise = signal => {
  isRaised = true
  process.kill(process.pid, signal)
}
const isCleanup = args => args[0] === 'worktree' && args[1] === 'remove'
const note = (program, args) => {
  if (isRaised && !isCleanup(args)) fs.writeFileSync(fixture + '/started-after-signal', program)
}
fs.writeSync = (...args) => {
  if (between !== undefined && String(args[1]).startsWith('::add-mask::')) raise(between)
  return writeSync(...args)
}
programs.spawn = (program, args, options) => {
  note(program, args)
  if (cut !== undefined && args[0] === 'rev-parse' && args[1] === cut) {
    return spawn(process.execPath, ['-e', "process.kill(process.pid, 'SIGINT'); setTimeout(() => {}, 1000)"], options)
  }
  return spawn(program, args, options)
}
programs.spawnSync = (program, args, options) => {
  if (cleanup !== undefined && isCleanup(args)) raise(cleanup)
  note(program, args)
  return spawnSync(program, args, options)
}
syncBuiltinESMExports()
`

// The remote's update hook, refusing one of the three refs, which an atomic push must take as refusing all.
const HOOK = `#!/usr/bin/env node
process.exitCode = process.argv[2] === 'refs/tags/plugin-v0.4.5' ? 1 : 0
`

const program = (file: string, text: string): void => writeFileSync(file, text, { mode: 0o755 })

const scratch = mkdtempSync(join(tmpdir(), 'publish-release-'))
const bin = join(scratch, 'bin')
const { GH_TOKEN: _, ...inherited } = process.env
const env = {
  ...inherited,
  RUNNER_TEMP: scratch,
  GITHUB_REPOSITORY: 'fixture/gitlab-pane',
  GITHUB_TOKEN: 'fixture',
  GITHUB_ACTIONS: 'true',
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF: 'refs/heads/main',
  RELEASE_FIXTURE: scratch,
  PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
}

const git = (...args: string[]): string => execFileSync('git', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

try {
  mkdirSync(bin)
  program(join(bin, 'npm'), NPM)
  program(join(bin, 'gh'), GH)
  const preload = join(scratch, 'preload.cjs')
  writeFileSync(preload, PRELOAD)

  const remote = join(scratch, 'remote.git')
  const seed = join(scratch, 'seed')
  const inSeed = (...args: string[]): string => git('-C', seed, ...args)
  const inRemote = (...args: string[]): string => git('-C', remote, ...args)
  git('init', '--quiet', '--bare', '--initial-branch=main', remote)
  git('clone', '--quiet', remote, seed)
  mkdirSync(join(seed, 'tools'))
  for (const file of ['publish_release.ts', 'release_version.ts', 'resolve_ts.ts']) {
    copyFileSync(join(ROOT, 'tools', file), join(seed, 'tools', file))
  }
  writeFileSync(join(seed, 'package.json'), '{"type":"module"}\n')
  inSeed('config', 'user.name', 'Fixture')
  inSeed('config', 'user.email', 'fixture@users.noreply.github.com')
  inSeed('add', '.')
  inSeed('commit', '--quiet', '-m', 'chore: baseline')
  const old = inSeed('rev-parse', 'HEAD')
  inSeed('tag', 'v0.4.4')
  inSeed('tag', 'plugin-v0.4.4')
  inSeed('push', '--quiet', 'origin', 'HEAD:refs/heads/release', '--tags')
  inSeed('commit', '--quiet', '--allow-empty', '-m', 'feat: add a pane action')
  inSeed('push', '--quiet', 'origin', 'main')
  const sha = inSeed('rev-parse', 'HEAD')

  /**
   * One run of the publisher in a fresh checkout of the commit, as the workflow's. `over` changes its environment, `args`
   * are the publisher's, `node` are Node's own, and `version` replaces the checkout's tools/release_version.ts.
   */
  const attempt = (name: string, over: Record<string, string> = {}, { args = [], node = [], version }: { args?: string[]; node?: string[]; version?: string } = {}) => {
    const checkout = join(scratch, name)
    const modules = join(checkout, 'node_modules')
    git('clone', '--quiet', remote, checkout)
    git('-C', checkout, 'switch', '--quiet', '--detach', sha)
    mkdirSync(join(modules, '.bin'), { recursive: true })
    for (const used of ['semantic-release', 'conventional-changelog-conventionalcommits']) {
      symlinkSync(join(ROOT, 'node_modules', used), join(modules, used))
    }
    symlinkSync('/usr/bin/true', join(modules, '.bin', 'claude'))
    if (version !== undefined) {
      writeFileSync(join(checkout, 'tools', 'release_version.ts'), version)
    }
    return spawnSync(process.execPath, [...node, '--import', './tools/resolve_ts.ts', 'tools/publish_release.ts', ...args], {
      cwd: checkout,
      env: { ...env, GITHUB_SHA: sha, ...over },
      stdio: 'inherit',
    })
  }

  /** What a fake noted during a run, or null; taken away, so that the next run starts without it. */
  const noted = (name: string): string | null => {
    const file = join(scratch, name)
    const text = existsSync(file) ? readFileSync(file, 'utf8') : null
    rmSync(file, { force: true })
    return text
  }
  const assertNoRelease = (): void => assert.ok(!existsSync(join(scratch, 'published')), 'no GitHub Release is made')
  const assertNothingPublished = (): void => {
    assert.equal(inRemote('rev-parse', 'release'), old, 'release has not moved')
    assert.equal(inRemote('tag', '--list', '*0.4.5'), '', 'no tag of the new version')
    assertNoRelease()
  }
  /** A run a signal stopped ends by that signal, with its scratch folder gone. */
  const assertStopped = (run: ReturnType<typeof attempt>, signal: string): void => {
    assert.equal(run.signal, signal, `a run sent ${signal} ends by it`)
    assert.deepEqual(
      readdirSync(scratch).filter(name => name.startsWith('gitlab-pane-release.')),
      [],
      'and leaves no scratch folder'
    )
  }

  // With this environment a run publishes, so an argument has to end it before it does anything.
  assert.equal(attempt('help', {}, { args: ['--help'] }).status, 0, '--help only says how the publisher is used')
  assertNothingPublished()
  for (const args of [['--dry-run'], ['--'], ['--help', '--dry-run']]) {
    assert.notEqual(attempt(`argument${args.join('')}`, {}, { args }).status, 0, `${args.join(' ')} is refused`)
    assertNothingPublished()
  }

  assert.notEqual(attempt('wrong-sha', { GITHUB_SHA: old }).status, 0, 'a checkout that is not GITHUB_SHA fails')
  assertNothingPublished()

  const hook = join(remote, 'hooks', 'update')
  program(hook, HOOK)
  assert.notEqual(attempt('rejected').status, 0, 'a push the remote refuses one ref of fails')
  assertNothingPublished()
  // The same refused push, with a signal as it cleans up afterwards: the run still ends by the signal.
  assertStopped(attempt('cleanup', { FIXTURE_CLEANUP: 'SIGTERM' }, { node: ['--require', preload] }), 'SIGTERM')
  assertNothingPublished()
  unlinkSync(hook)

  // A signal while a program runs is passed on to it, and the run stops although that program then succeeds.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    assertStopped(attempt(`build-${signal}`, { FIXTURE_SIGNAL: signal }), signal)
    assert.equal(noted('passed-on'), signal, 'the program running is sent the signal')
    assertNothingPublished()
  }
  // The same while the publisher is reading what a program says.
  assertStopped(attempt('version-SIGINT', {}, { version: INTERRUPTING_VERSION }), 'SIGINT')
  assertNothingPublished()
  // A signal between two programs, the push the next of them.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    assertStopped(attempt(`before-push-${signal}`, { FIXTURE_BETWEEN: signal }, { node: ['--require', preload] }), signal)
    assert.equal(noted('started-after-signal'), null, 'no program but the cleanup starts after the signal')
    assertNothingPublished()
  }
  // One signal there, another as it cleans up: the run ends by the first.
  assertStopped(attempt('two-signals', { FIXTURE_BETWEEN: 'SIGHUP', FIXTURE_CLEANUP: 'SIGTERM' }, { node: ['--require', preload] }), 'SIGHUP')
  assert.equal(noted('started-after-signal'), null, 'no program but the cleanup starts after the signal')
  assertNothingPublished()

  assert.notEqual(attempt('api-failure').status, 0, 'a failed GitHub Release fails the run')
  assert.equal(noted('create-asked'), '--latest=true', 'after asking for it')
  const published = inRemote('rev-parse', 'release')
  assert.notEqual(published, old, 'the refs are pushed before the GitHub Release is made')
  assert.equal(inRemote('rev-parse', 'v0.4.5'), sha)
  assert.equal(inRemote('rev-parse', 'plugin-v0.4.5'), published)
  assert.equal(inRemote('show', 'release:version'), '0.4.5')

  writeFileSync(join(scratch, 'allow-create'), '')
  assert.notEqual(attempt('wrong-ref', { GITHUB_REF: 'refs/heads/other' }).status, 0, 'a ref other than main fails')
  assertNoRelease()
  // The lookup answers "no release", and `gh release create` would succeed: after a signal it is not run.
  assertStopped(attempt('lookup-SIGINT', { FIXTURE_INTERRUPT: 'publisher' }), 'SIGINT')
  assertNoRelease()
  assertStopped(attempt('ctrl-c', { FIXTURE_INTERRUPT: 'both' }), 'SIGINT')
  assertNoRelease()
  // One of the two lookups before `gh release create` is cut short, the publisher itself left alone.
  for (const ref of ['refs/tags/plugin-v0.4.5^{commit}', 'refs/remotes/origin/release']) {
    const run = attempt(`cut-${ref.replaceAll(/\W/gu, '-')}`, { FIXTURE_CUT: ref }, { node: ['--require', preload] })
    assert.notEqual(run.status, 0, `a run fails when rev-parse of ${ref} is cut short`)
    assert.equal(noted('create-asked'), null, 'and does not ask for the GitHub Release')
    assertNoRelease()
  }

  assert.equal(attempt('retry').status, 0, 'a retry makes the GitHub Release of the refs already pushed')
  assert.equal(attempt('repeat').status, 0, 'a run after that changes nothing')
  assert.equal(inRemote('rev-parse', 'release'), published)
  assert.equal(readFileSync(join(scratch, 'published'), 'utf8'), 'v0.4.5\n', 'one GitHub Release')

  console.log(
    'ok: nothing published for --help, from the wrong commit, on a refused push or after a signal; a GitHub Release that failed or was stopped is made by the retry, once; another ref is refused'
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
