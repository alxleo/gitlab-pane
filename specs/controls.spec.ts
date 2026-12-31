import fc from 'fast-check'
import { expect, test } from 'vitest'

import { cleanDrawing } from '../hooks/controls'

const KEPT = ['\t', '\n', '\r']
const textOf = (text: string): unknown => cleanDrawing({ children: text }).children

test('each control character but a tab and a line end is drawn as a space, a run of them as one', () => {
  for (const code of Array(0x100).keys()) {
    const char = String.fromCodePoint(code)
    expect(textOf(`a${char}b`)).toBe(/\p{Cc}/u.test(char) && !KEPT.includes(char) ? 'a b' : `a${char}b`)
  }
  expect(textOf('one\u0000\u0007\u001B[31m two\u0085\n')).toBe('one [31m two \n')
})

test('text is cleaned however deep it is, and the rest of the drawing is what it was', () => {
  const onPress = () => undefined
  const cleanRow = { type: 'Text', props: { color: 'error' }, children: ['as it was'] }
  const label = { type: 'Button', props: { label: 'a\u0007b', onPress, isOn: true, size: 7, none: null }, children: [['c\u001Bd', cleanRow]] }
  const drawing = { type: 'Box', children: [label, cleanRow] }
  const cleaned = cleanDrawing(drawing)
  expect(cleaned).toEqual({
    type: 'Box',
    children: [{ type: 'Button', props: { label: 'a b', onPress, isOn: true, size: 7, none: null }, children: [['c d', cleanRow]] }, cleanRow],
  })
  // The engine's elements are frozen, so one is copied, not written to; a part that is clean is not even copied.
  expect(label.props.label).toBe('a\u0007b')
  expect(cleaned.children[1]).toBe(cleanRow)
})

test('a drawing with nothing to clean is the same drawing', () => {
  fc.assert(
    fc.property(fc.object({ values: [fc.string({ unit: 'grapheme' }).filter(text => !/\p{Cc}/u.test(text)), fc.integer(), fc.constant(null)] }), drawing => {
      expect(cleanDrawing(drawing)).toBe(drawing)
    })
  )
})
