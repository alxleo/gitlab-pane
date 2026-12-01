import semanticRelease from 'semantic-release'

// The two Git tags and the marketplace branch are published together by publish_release.sh.
// Semantic Release computes the version without writing any refs.
const release = await semanticRelease(
  {
    branches: ['main'],
    dryRun: true,
    plugins: [
      [
        '@semantic-release/commit-analyzer',
        {
          preset: 'conventionalcommits',
          releaseRules: [
            { breaking: true, release: 'minor' },
            { type: 'feat', release: 'patch' },
            { type: 'perf', release: false },
            { revert: true, release: false },
          ],
        },
      ],
    ],
  },
  { stdout: process.stderr }
)

if (release !== false) {
  process.stdout.write(`${release.nextRelease.gitTag}\n`)
}
