// "Links" pane under a page: the nodes this page links to. Shared by the Editor and the
// Viewer (#189); without `onRemove` it has no way to change anything. Open Task and Open Graph
// go to the Tasks or Graph tab (opening one if needed), not the tab you're in.
import { ChevronDown, ChevronRight, Link as LinkIcon } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { copyNodeIdTag } from '../../utils/nodeIdTag'
import { useTabStore } from '../../store/tabStore'

export const NOT_A_NODE_TITLE = 'This file is not a node.'

export interface LinkedNode { path: string; name: string; title: string; id: string }

interface Props {
  links: LinkedNode[]
  isNode: boolean
  expanded: boolean
  onToggle: () => void
  /** Open a linked node (project-relative path) */
  onOpenNode: (path: string) => void
  /** Ask to remove a link. Leave out for a read-only pane. */
  onRemove?: (path: string) => void
  removeDisabled?: boolean
  removeTitle?: string
}

const smallBtn = 'text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent'

export default function LinksPane({ links, isNode, expanded, onToggle, onOpenNode, onRemove, removeDisabled, removeTitle }: Props) {
  const navigate = useNavigate()
  return (
    <div className="border-t border-border px-4 py-2 bg-muted/40" data-testid="links-pane">
      <button className="flex items-center gap-1 text-xs hover:underline" onClick={onToggle}>
        {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Links ({links.length})
      </button>
      {expanded && links.length > 0 && (
        <ul className="mt-2 space-y-2">
          {links.map((ln) => (
            <li key={ln.path} className="flex items-center justify-between border border-border rounded px-2 py-1 bg-background">
              <div className="flex-1 flex items-center gap-2 min-w-0">
                <button
                  className="text-xs text-primary hover:underline inline-flex items-center gap-1 min-w-0 truncate"
                  onClick={() => onOpenNode(ln.path)}
                  title={ln.path}
                >
                  <LinkIcon className="w-3 h-3" />
                  {ln.title}
                </button>
                {ln.id && (
                  <button
                    className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent text-muted-foreground whitespace-nowrap"
                    onClick={() => copyNodeIdTag(ln.id)}
                    title={`Copy node ID tag (${String(ln.id).replace(/^node-/, '')})`}
                  >
                    {String(ln.id).replace(/^node-/, '')}
                  </button>
                )}
              </div>
              <div className="ml-2 flex items-center gap-1">
                <button
                  className={smallBtn}
                  onClick={() => navigate(useTabStore.getState().openViewTab('tasks', `/tasks/${encodeURIComponent(ln.path)}`, 'Tasks', { override: true }))}
                  title="Open Task"
                >Open Task</button>
                <button
                  className={smallBtn}
                  onClick={() => navigate(useTabStore.getState().openViewTab('graph', `/graph?focus=${encodeURIComponent(ln.path)}`, 'Graph', { override: true }))}
                  title="Open Graph"
                >Open Graph</button>
                {onRemove && (
                  <button
                    className={`${smallBtn} text-destructive disabled:opacity-50 disabled:cursor-not-allowed`}
                    onClick={() => onRemove(ln.path)}
                    title={removeTitle}
                    disabled={removeDisabled}
                  >Remove</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {expanded && links.length === 0 && (
        <div className="text-xs text-muted-foreground mt-2">{isNode ? 'No links' : NOT_A_NODE_TITLE}</div>
      )}
    </div>
  )
}
