import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { HELP_DOCS, HELP_VERSION_CONTROL_SECTIONS } from '@verbweaver/shared'
import { useOpenHelp } from '../../hooks/useOpenHelp'
import { ADDED_LINE_CLASS, REMOVED_LINE_CLASS } from './diffLines'

function Sample({ className = '', children }: { className?: string; children: ReactNode }) {
  return <code className={`block rounded px-2 py-1 font-mono text-xs whitespace-pre-wrap ${className}`}>{children}</code>
}

/** Beside the list of differences in Version Control: how to read it, for people new to Git. */
export default function DiffGuidePanel({ onClose }: { onClose: () => void }) {
  const openHelp = useOpenHelp()
  return (
    <aside aria-label="How to read this" className="h-full flex flex-col bg-background">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/30">
        <h4 className="text-sm font-semibold flex-1 truncate">How to Read This</h4>
        <button
          className="text-xs text-primary underline underline-offset-2"
          onClick={() => openHelp(HELP_DOCS.VERSION_CONTROL, HELP_VERSION_CONTROL_SECTIONS.READING_CHANGES)}
        >
          Open in Help
        </button>
        <button className="p-1 rounded hover:bg-accent" title="Close the guide" onClick={onClose}>
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4 text-sm">
        <p>This compares the page as it is now with the last version you committed.</p>
        <section>
          <h5 className="font-medium mb-1">Green, starting with +</h5>
          <Sample className={ADDED_LINE_CLASS}>+The door was open.</Sample>
          <p className="mt-1 text-muted-foreground">Text you added.</p>
        </section>
        <section>
          <h5 className="font-medium mb-1">Red, starting with -</h5>
          <Sample className={REMOVED_LINE_CLASS}>-The door was shut.</Sample>
          <p className="mt-1 text-muted-foreground">Text you removed.</p>
        </section>
        <section>
          <h5 className="font-medium mb-1">Red, then green</h5>
          <Sample className={REMOVED_LINE_CLASS}>-The door was shut.</Sample>
          <Sample className={ADDED_LINE_CLASS}>+The door was open.</Sample>
          <p className="mt-1 text-muted-foreground">
            Text you edited: the old wording, then the new. A whole paragraph can show up this way even if you changed one word.
          </p>
        </section>
        <section>
          <h5 className="font-medium mb-1">No colour</h5>
          <p className="text-muted-foreground">Text that hasn&apos;t changed, shown so you can find your place. The rest of the page is left out.</p>
        </section>
        <section>
          <h5 className="font-medium mb-1">Lines you can ignore</h5>
          <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
            <li>The first few lines, from <code>diff --git</code> to <code>+++</code>, only name the file.</li>
            <li>A line starting with <code>@@</code> begins each changed part and says where in the page it is.</li>
            <li><code>\ No newline at end of file</code> only means there is no blank line at the end of the page.</li>
          </ul>
        </section>
        <p className="text-muted-foreground">Looking here never changes your page.</p>
      </div>
    </aside>
  )
}
