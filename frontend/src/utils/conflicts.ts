// Places in a page where a pull found two versions of the same text (#245). Git marks them with
// "<<<<<<<", "=======" and ">>>>>>>" lines; the Editor turns each into a choice, so nobody has to
// know about those lines.

export interface Clash {
  mine: string
  theirs: string
  /** In the page's details (front matter), where keeping both would repeat fields */
  inDetails: boolean
  /** Position of the whole block, markers included */
  start: number
  end: number
}

const isMarker = (line: string, char: string) => new RegExp(`^\\${char}{7}( |\\r?\\n?$)`).test(line)

/** The complete clashes in a page, in order. */
export function findClashes(text: string): Clash[] {
  const clashes: Clash[] = []
  let side: 'mine' | 'base' | 'theirs' | null = null
  let current: Clash = { mine: '', theirs: '', inDetails: false, start: 0, end: 0 }
  let inDetails = /^\uFEFF?---[ \t]*\r?\n/.test(text)
  let pos = 0
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const start = pos
    pos += line.length
    if (isMarker(line, '<')) {
      side = 'mine'
      current = { mine: '', theirs: '', inDetails, start, end: pos }
    } else if (side === 'mine' && isMarker(line, '|')) {
      side = 'base' // the text before either change; not shown
    } else if ((side === 'mine' || side === 'base') && isMarker(line, '=')) {
      side = 'theirs'
    } else if (side === 'theirs' && isMarker(line, '>')) {
      clashes.push({ ...current, end: pos })
      side = null
    } else if (side === 'mine' || side === 'theirs') {
      current[side] += line
    } else if (side === null && start > 0 && /^---[ \t]*\r?\n?$/.test(line)) {
      inDetails = false
    }
  }
  return clashes
}

/** Whether marker lines are left, including incomplete ones that findClashes can't offer as a choice. */
export function hasMarkers(text: string): boolean {
  return /^(<{7}|>{7})( |\r?$)/m.test(text)
}

export function settleClash(text: string, clash: Clash, keep: 'mine' | 'theirs' | 'both'): string {
  const kept = keep === 'both' ? clash.mine + clash.theirs : clash[keep]
  return text.slice(0, clash.start) + kept + text.slice(clash.end)
}
