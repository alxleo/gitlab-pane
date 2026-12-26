import { expect, test } from 'vitest'
import fc from 'fast-check'

import { CI_STATUSES } from '../hooks/gitlab-status'
import { TONE_COLOURS, stageTone } from '../hooks/status'
import { stripModel } from '../hooks/strip-model'
import type { CiStatus } from '../types'

test('a stage strip follows the theme, and paints each stage in its tone in both shades', () => {
  const statuses = Object.keys(CI_STATUSES).filter((status): status is CiStatus => status in CI_STATUSES)
  const stage = fc.record({ name: fc.constantFrom('build', 'test', 'deploy'), status: fc.constantFrom(...statuses) })
  fc.assert(
    fc.property(fc.array(stage, { minLength: 1, maxLength: 12 }), stages => {
      const { source } = stripModel(
        stages.map(each => ({ ...each, jobs: [], ran: { done: [], running: [] } })),
        0
      )
      // Every painted part is inside the group that follows the theme, and the root takes no scheme.
      const [, themed = ''] = /<g style='color-scheme:light dark'>(.*)<\/g><\/svg>$/u.exec(source) ?? []
      expect(source.replace(themed, '')).not.toContain('light-dark(')
      expect(source).toMatch(/^<svg [^>]*height='10'>/u)
      for (const { status } of stages) {
        const { light, dark } = TONE_COLOURS[stageTone(status)]
        expect(source).toContain(`fill='${light}' style='fill:light-dark(${light},${dark})'`)
      }
      // No part is painted one shade alone, which would stay put as the theme switches.
      expect(source.match(/fill='#/gu)?.length ?? 0).toBe(source.match(/light-dark\(/gu)?.length ?? 0)
    })
  )
})
