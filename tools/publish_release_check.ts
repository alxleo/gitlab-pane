// Checks tools/publish_release.ts against real Git. The workflow's other steps build and validate the real tree with both
// clients, so here the build and GitHub are fakes: a rejected atomic push and a failed GitHub Release are tried against a
// bare repository on this disk.
//
//   node --import ./tools/resolve_ts.ts tools/publish_release_check.ts
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

// Stands in for `npm run release-tree -- build <tree> 0.4.5`. With FIXTURE_SIGNAL it sends the publisher that signal
// instead, and stays alive meanwhile, so that the publisher is signalled while a program of its own is running.
const NPM = String.raw`#!/usr/bin/env node
const assert = require('node:assert')
const { mkdirSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
const [, , , , tree, version] = args
assert.deepStrictEqual(args, ['run', 'release-tree', '--', 'build', tree, '0.4.5'])
if (process.env.FIXTURE_SIGNAL !== undefined) {
  process.kill(process.ppid, process.env.FIXTURE_SIGNAL)
  setTimeout(() => {}, 1000)
} else {
  mkdirSync(tree)
  writeFileSync(tree + '/version', version + '\n')
}
`

// Stands in for `gh release view` and `gh release create`; the release can be made only once `allow-create` is there.
// With FIXTURE_INTERRUPT, a lookup sends the publisher SIGINT: at 'both' it takes one too, as Ctrl-C sends it to both.
const GH = String.raw`#!/usr/bin/env node
const assert = require('node:assert')
const { appendFileSync, existsSync } = require('node:fs')
const [release, verb, tag, verify, , latest] = process.argv.slice(2)
const fixture = name => process.env.RELEASE_FIXTURE + '/' + name
assert.strictEqual(release, 'release')
assert.strictEqual(tag, 'v0.4.5')
if (verb === 'view') {
  process.exitCode = existsSync(fixture('published')) ? 0 : 1
  if (process.env.FIXTURE_INTERRUPT !== undefined) {
    process.kill(process.ppid, 'SIGINT')
    if (process.env.FIXTURE_INTERRUPT === 'both') {
      process.kill(process.pid, 'SIGINT')
      setTimeout(() => {}, 1000)
    }
  }
} else {
  assert.strictEqual(verb, 'create')
  assert.strictEqual(verify, '--verify-tag')
  assert.strictEqual(latest, '--latest=true')
  assert.ok(existsSync(fixture('allow-create')))
  appendFileSync(fixture('published'), tag + '\n')
}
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

  /** One run of the publisher in a fresh checkout of the commit, as the workflow's; `over` changes its environment. */
  const attempt = (name: string, over: Record<string, string> = {}) => {
    const checkout = join(scratch, name)
    const modules = join(checkout, 'node_modules')
    git('clone', '--quiet', remote, checkout)
    git('-C', checkout, 'switch', '--quiet', '--detach', sha)
    mkdirSync(join(modules, '.bin'), { recursive: true })
    for (const used of ['semantic-release', 'conventional-changelog-conventionalcommits']) {
      symlinkSync(join(ROOT, 'node_modules', used), join(modules, used))
    }
    symlinkSync('/usr/bin/true', join(modules, '.bin', 'claude'))
    return spawnSync(process.execPath, ['--import', './tools/resolve_ts.ts', 'tools/publish_release.ts'], {
      cwd: checkout,
      env: { ...env, GITHUB_SHA: sha, ...over },
      stdio: 'inherit',
    })
  }

  const assertNothingPublished = (): void => {
    assert.equal(inRemote('rev-parse', 'release'), old, 'release has not moved')
    assert.equal(inRemote('tag', '--list', '*0.4.5'), '', 'no tag of the new version')
  }

  assert.notEqual(attempt('wrong-sha', { GITHUB_SHA: old }).status, 0, 'a checkout that is not GITHUB_SHA fails')
  assertNothingPublished()

  const hook = join(remote, 'hooks', 'update')
  program(hook, HOOK)
  assert.notEqual(attempt('rejected').status, 0, 'a push the remote refuses one ref of fails')
  assertNothingPublished()
  unlinkSync(hook)

  for (const signal of ['SIGTERM', 'SIGHUP']) {
    assert.equal(attempt(signal, { FIXTURE_SIGNAL: signal }).signal, signal, `a run sent ${signal} dies of it`)
    assert.deepEqual(
      readdirSync(scratch).filter(name => name.startsWith('gitlab-pane-release.')),
      [],
      'and no run so far has left its scratch folder behind'
    )
    assertNothingPublished()
  }

  assert.notEqual(attempt('api-failure').status, 0, 'a failed GitHub Release fails the run')
  const published = inRemote('rev-parse', 'release')
  assert.notEqual(published, old, 'the refs are pushed before the GitHub Release is made')
  assert.equal(inRemote('rev-parse', 'v0.4.5'), sha)
  assert.equal(inRemote('rev-parse', 'plugin-v0.4.5'), published)
  assert.equal(inRemote('show', 'release:version'), '0.4.5')

  writeFileSync(join(scratch, 'allow-create'), '')
  assert.notEqual(attempt('wrong-ref', { GITHUB_REF: 'refs/heads/other' }).status, 0, 'a ref other than main fails')
  assert.ok(!existsSync(join(scratch, 'published')), 'and makes no GitHub Release')
  assert.equal(attempt('interrupted', { FIXTURE_INTERRUPT: 'both' }).signal, 'SIGINT', 'an interrupted run dies of the signal')
  assert.ok(!existsSync(join(scratch, 'published')), 'and takes a lookup cut short for no answer, not for "no release"')
  assert.equal(attempt('retry').status, 0, 'a retry makes the GitHub Release of the refs already pushed')
  assert.equal(attempt('repeat').status, 0, 'a run after that changes nothing')
  assert.equal(inRemote('rev-parse', 'release'), published)
  assert.equal(readFileSync(join(scratch, 'published'), 'utf8'), 'v0.4.5\n', 'one GitHub Release')
  assert.equal(attempt('undisturbed', { FIXTURE_INTERRUPT: 'publisher' }).status, 0, 'an interrupt its program survives does not stop a run')

  console.log(
    'ok: nothing published from the wrong commit, on a refused push or on a signal; a failed or interrupted GitHub Release is made by the retry, once; another ref is refused'
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
