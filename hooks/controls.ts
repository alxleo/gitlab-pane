// The characters the engine refuses to draw. One label or text that holds one makes it refuse the whole drawing, so the pane is
// blank, and most of what the pane draws is written by someone else: titles, comments, errors, a pasted reply. So a drawing is
// cleaned once, whole, as it leaves the pane (`cleanDrawing`, in the render hook), and nothing that makes a part of it has to.
import { isRecord } from './decode'

/** Text with a space for each run of control characters, so no two words become one; tabs and line ends stay, as they are drawn. */
const cleanText = (text: string): string => text.replace(/(?:(?![\t\n\r])\p{Cc})+/gu, ' ')

/** A part of a drawing with its text clean: the part itself where it is clean already, else a copy, as the engine's elements are frozen. */
function clean(part: unknown): unknown {
  if (typeof part === 'string') {
    return cleanText(part)
  }
  if (Array.isArray(part)) {
    const parts: unknown[] = part.map(clean)
    return parts.some((one, i) => one !== part[i]) ? parts : part
  }
  if (isRecord(part)) {
    const changed = Object.entries(part).flatMap(([key, value]) => {
      const cleaned = clean(value)
      return cleaned !== value ? [[key, cleaned] as const] : []
    })
    return changed.length > 0 ? { ...part, ...Object.fromEntries(changed) } : part
  }
  return part
}

/** A drawing the engine takes: no text in it, however deep, holds a control character but a tab or a line end. */
export const cleanDrawing = <Tree extends object>(tree: Tree): Tree => {
  const cleaned = clean(tree)
  return isRecord(cleaned) && cleaned !== tree ? Object.assign({}, tree, cleaned) : tree
}
