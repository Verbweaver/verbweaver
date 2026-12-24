import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle } from 'lucide-react'
import { findClashes, hasMarkers, settleClash } from '../../utils/conflicts'

interface ClashPanelProps {
  text: string
  onChange: (text: string) => void
  /** Bring the next clash into view in the text below */
  onShowNext: () => void
  /** Save the page and return to Version Control */
  onDone: () => void
}

function Version({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex-1 min-w-0">
      <div className="font-medium mb-1">{title}</div>
      <pre className="max-h-40 overflow-auto rounded border bg-background p-2 whitespace-pre-wrap break-words font-mono text-xs">
        {text.trim() ? text : <span className="italic text-muted-foreground">(nothing here)</span>}
      </pre>
    </div>
  )
}

/**
 * Settle a page that both sides changed, one place at a time (#245). Mounted while the page is part
 * of an unfinished pull; the text itself stays editable below.
 */
export default function ClashPanel({ text, onChange, onShowNext, onDone }: ClashPanelProps) {
  const clashes = findClashes(text)
  const [total, setTotal] = useState(clashes.length)
  useEffect(() => { setTotal((prev) => Math.max(prev, clashes.length)) }, [clashes.length])
  useEffect(() => { onShowNext() }, [clashes.length, onShowNext])

  const clash = clashes[0]
  const button = 'px-3 py-1 rounded-md border text-sm hover:bg-accent'

  if (!clash) {
    const leftover = hasMarkers(text)
    return (
      <section aria-label="Combine changes" className={`border-b p-3 text-sm ${leftover ? 'bg-amber-500/10' : 'bg-green-500/10'}`}>
        <p className="font-medium flex items-center gap-2">
          {leftover ? <AlertTriangle className="h-4 w-4 text-amber-600" /> : <CheckCircle className="h-4 w-4 text-green-600" />}
          {leftover ? 'Some leftover marks need deleting' : 'This page is ready'}
        </p>
        <p className="mt-1">
          {leftover
            ? 'Delete any lines below that start with <<<<<<<, ======= or >>>>>>>. They are not part of your text.'
            : 'Read it through and make any other changes you like. Then save it and go back to finish.'}
        </p>
        {!leftover && (
          <button onClick={onDone} className="mt-2 px-3 py-1 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90">
            Save and Go to Version Control
          </button>
        )}
      </section>
    )
  }

  const place = total - clashes.length + 1
  return (
    <section aria-label="Combine changes" className="border-b p-3 text-sm bg-amber-500/10">
      <p className="font-medium flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        {total === 1 ? 'You both changed the same place' : `You both changed the same places: ${place} of ${total}`}
      </p>
      <p className="mt-1">
        {clash.inDetails
          ? 'These are the page\'s details, such as its title or task status. Choose which version to keep.'
          : 'Choose which version to keep. If you keep both, yours comes first, and you can edit the text below afterwards.'}
      </p>
      <div className="mt-2 flex flex-wrap gap-3">
        <Version title="Your version" text={clash.mine} />
        <Version title="Their version" text={clash.theirs} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        The lines starting with &lt;&lt;&lt;&lt;&lt;&lt;&lt;, ======= and &gt;&gt;&gt;&gt;&gt;&gt;&gt; in the text below only mark this place. They
        disappear when you choose.
      </p>
      <div className="mt-2 flex gap-2">
        <button className={button} onClick={() => onChange(settleClash(text, clash, 'mine'))}>Keep mine</button>
        <button className={button} onClick={() => onChange(settleClash(text, clash, 'theirs'))}>Keep theirs</button>
        {!clash.inDetails && (
          <button className={button} onClick={() => onChange(settleClash(text, clash, 'both'))}>Keep both</button>
        )}
      </div>
    </section>
  )
}
