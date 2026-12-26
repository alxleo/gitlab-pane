import { expect, test } from 'vitest'

import { PAGE, TONE_COLOURS, followingTheme, themePaint, tonePaint } from '../hooks/status'
import { raw, svg } from '../hooks/svg'

test("a picture's part is painted in its tone's light shade, and its dark one while the app is dark", () => {
  const { light, dark } = TONE_COLOURS.error
  expect(svg`<circle ${tonePaint('stroke', 'error')}/>`).toBe(`<circle stroke='${light}' style='stroke:light-dark(${light},${dark})'/>`)
  // A fill and a stroke share one style: an element with two style attributes is not drawn at all.
  expect(
    svg`<circle ${themePaint([
      ['fill', TONE_COLOURS.error],
      ['stroke', PAGE],
    ])}/>`
  ).toBe(`<circle fill='${light}' stroke='${PAGE.light}' style='fill:light-dark(${light},${dark});stroke:light-dark(${PAGE.light},${PAGE.dark})'/>`)
  // On a group, so the picture's root stays transparent where it is drawn in a frame.
  expect(svg`<svg>${followingTheme(raw(svg`<circle/>`))}</svg>`).toBe(`<svg><g style='color-scheme:light dark'><circle/></g></svg>`)
})
