// "Create Template" window (#237): a Node template (pages start from it) or a Compiler template
// (lays out an exported document). Writes the files, then the caller opens the result in the Editor.
import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import clsx from 'clsx'
import toast from 'react-hot-toast'
import { isElectron } from '@verbweaver/shared'
import { useProjectStore } from '../../store/projectStore'
import { useNodeStore } from '../../store/nodeStore'
import { listProjectTemplates } from '../../api/projectTemplates'
import { compilerApi } from '../../api/compilerApi'
import { FILE_EXISTS_MESSAGE, createProjectFile, errorMessage, projectFileExists, readProjectFile } from '../../api/projectFiles'
import { readPageDetails } from '../../utils/frontMatter'
import {
  COMPILER_TEMPLATES_DIR,
  COMPILER_TEMPLATE_FORMATS,
  MINIMAL_COMPILER_TEMPLATE,
  NODE_TEMPLATES_DIR,
  TemplateFile,
  TemplateKind,
  cleanFileName,
  compilerTemplateFiles,
  fileNameProblem,
  finishNodeTemplate,
  templateTextFromPage,
} from '../../utils/createTemplate'
import PageDetailsPanel from '../editor/PageDetailsPanel'

interface Props {
  isOpen: boolean
  onClose: () => void
  /** Called with the project-relative path of the file to open and edit */
  onCreated: (path: string) => void
  initialKind?: TemplateKind
  /** Compiler format to tick */
  initialFormat?: string
}

interface Choice { path: string; label: string }

const BLANK = 'blank'
const MANAGED_HERE = ['title', 'description']
const inputCls = 'w-full px-3 py-2 text-sm border border-input rounded-md bg-background'
const labelCls = 'block text-sm font-medium mb-1'

/** Global templates folder (Settings → Templates), which new projects copy. Desktop only. */
async function globalTemplatesDir(): Promise<string> {
  const dir = await window.electronAPI!.getStoreValue('globalTemplatesDir')
  if (!dir) throw new Error('Choose a templates folder in Settings → Templates first')
  return String(dir).replace(/\\/g, '/').replace(/\/$/, '')
}

export default function CreateTemplateDialog(props: Props) {
  // Mounted only while open, so every opening starts fresh
  return props.isOpen ? <CreateTemplateForm {...props} /> : null
}

function CreateTemplateForm({ onClose, onCreated, initialKind = 'node', initialFormat }: Props) {
  const { currentProject, currentProjectPath } = useProjectStore()
  const nodes = useNodeStore(s => s.nodes)
  const [kind, setKind] = useState<TemplateKind>(initialKind)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [formats, setFormats] = useState<string[]>([initialFormat || 'pdf'])
  const [alsoGlobal, setAlsoGlobal] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)

  // Node template: `blank`, `template:<path>` or `page:<path>`, and the text it gives
  const [nodeStart, setNodeStart] = useState(BLANK)
  const [draft, setDraft] = useState('')
  const [isLoadingDraft, setIsLoadingDraft] = useState(false)
  const [nodeTemplates, setNodeTemplates] = useState<Choice[]>([])

  // Compiler template: `blank` or a template's path under templates/compiler/
  const [compilerStart, setCompilerStart] = useState<string | null>(null)
  const [compilerTemplates, setCompilerTemplates] = useState<Array<{ name: string; path: string; format: string }>>([])

  const pages = useMemo<Choice[]>(() => Array.from(nodes.values())
    .filter(n => !n.isDirectory && n.path.startsWith('nodes/') && n.path.endsWith('.md'))
    .map(n => ({ path: n.path, label: `${n.metadata?.title || n.name} (${n.path.slice('nodes/'.length)})` }))
    .sort((a, b) => a.label.localeCompare(b.label)), [nodes])
  const pageDetails = useMemo(() => Array.from(nodes.values()).map(n => n.metadata as Record<string, unknown> | undefined), [nodes])

  useEffect(() => {
    if (useNodeStore.getState().nodes.size === 0) void useNodeStore.getState().loadNodes()
  }, [])

  useEffect(() => {
    let cancelled = false
    listProjectTemplates(currentProjectPath, currentProject?.id)
      .then(list => {
        if (cancelled || !list) return
        setNodeTemplates(list.map(t => ({
          path: isElectron() ? `${NODE_TEMPLATES_DIR}/${t.name}.md` : t.path,
          label: String(t.metadata.title || t.name),
        })))
      })
      .catch(e => console.error('Could not list node templates:', e))
    return () => { cancelled = true }
  }, [currentProject?.id, currentProjectPath])

  const projectId = currentProject?.id
  useEffect(() => {
    if (kind !== 'compiler' || !projectId) return
    let cancelled = false
    compilerApi.getTemplates(String(projectId))
      .then(list => { if (!cancelled) setCompilerTemplates(list.map(t => ({ ...t, path: t.path.replace(/\\/g, '/') }))) })
      .catch(e => console.error('Could not list compiler templates:', e))
    return () => { cancelled = true }
  }, [kind, projectId])

  // Offer the main format's templates, starting from "simple" until something else is picked
  const startChoices = useMemo(
    () => compilerTemplates.filter(t => t.format === formats[0]).sort((a, b) => a.name.localeCompare(b.name)),
    [compilerTemplates, formats]
  )
  const simple = startChoices.find(t => t.name === 'simple')
  const effectiveStart = compilerStart === BLANK || startChoices.some(t => t.path === compilerStart)
    ? compilerStart as string
    : simple?.path || BLANK

  const startRequest = useRef(0)
  const chooseNodeStart = async (value: string) => {
    const request = ++startRequest.current
    setNodeStart(value)
    setError(null)
    if (value === BLANK) { setDraft(''); setIsLoadingDraft(false); return }
    setIsLoadingDraft(true)
    try {
      const path = value.slice(value.indexOf(':') + 1)
      const text = await readProjectFile(path)
      if (request !== startRequest.current) return
      if (readPageDetails(text).invalid) {
        setNodeStart(BLANK)
        setDraft('')
        setError(`The details block at the top of ${path} has a mistake. Fix it in the Editor first.`)
        return
      }
      setDraft(value.startsWith('page:') ? templateTextFromPage(text) : text)
    } catch (e) {
      if (request !== startRequest.current) return
      setNodeStart(BLANK)
      setDraft('')
      setError(errorMessage(e, 'Could not read that file'))
    } finally {
      if (request === startRequest.current) setIsLoadingDraft(false)
    }
  }

  const toggleFormat = (id: string) => setFormats(prev => {
    const next = prev.includes(id) ? prev.filter(f => f !== id) : [...prev, id]
    return COMPILER_TEMPLATE_FORMATS.map(f => f.id as string).filter(f => next.includes(f))
  })

  const cleanName = cleanFileName(name)
  const shownName = cleanName || 'name'
  const mainPath = kind === 'node'
    ? `${NODE_TEMPLATES_DIR}/${shownName}.md`
    : formats.length ? `${COMPILER_TEMPLATES_DIR}/${formats[0]}/${shownName}.md` : null

  const buildFiles = async (): Promise<TemplateFile[]> => {
    if (kind === 'node') {
      return [{ path: `${NODE_TEMPLATES_DIR}/${cleanName}.md`, content: finishNodeTemplate(draft, cleanName, description) }]
    }
    let text = MINIMAL_COMPILER_TEMPLATE
    if (effectiveStart !== BLANK) {
      // Includes filled in: many templates only point at another file, which leaves nothing to edit
      const source = await compilerApi.getTemplateContent(String(projectId), effectiveStart)
      text = source.resolved_content ?? source.content
    }
    return compilerTemplateFiles(cleanName, formats, text)
  }

  const create = async () => {
    const problem = fileNameProblem(name) || (kind === 'compiler' && formats.length === 0 ? 'Pick at least one format.' : null)
    setError(problem)
    if (problem || isBusy || isLoadingDraft) return
    setIsBusy(true)
    try {
      const files = await buildFiles()
      // Check every place first, so a clash doesn't leave half a template behind
      for (const f of files) {
        if (await projectFileExists(f.path)) throw new Error(`${FILE_EXISTS_MESSAGE}: ${f.path}`)
      }
      const globalDir = alsoGlobal && isElectron() ? await globalTemplatesDir() : null
      if (globalDir) {
        for (const f of files) {
          if (await window.electronAPI!.pathExists(`${globalDir}/${f.path}`)) {
            throw new Error('Settings → Templates already has a template with that name. Pick another name, or untick "Also use in new projects".')
          }
        }
      }
      const created: string[] = []
      for (const f of files) created.push(await createProjectFile(f.path, f.content))
      if (globalDir) {
        for (const f of files) await window.electronAPI!.writeFile(`${globalDir}/${f.path}`, f.content)
      }
      toast.success('Template created')
      onClose()
      onCreated(created[0])
    } catch (e) {
      console.error('Could not create the template:', e)
      setError(errorMessage(e, 'Could not create the template'))
    } finally {
      setIsBusy(false)
    }
  }

  const kindButton = (value: TemplateKind, title: string, text: string) => (
    <button
      type="button"
      aria-pressed={kind === value}
      onClick={() => { setKind(value); setError(null) }}
      className={clsx('flex-1 text-left p-3 rounded-md border', kind === value ? 'border-primary bg-accent' : 'border-border hover:bg-accent/50')}
    >
      <span className="block text-sm font-medium">{title}</span>
      <span className="block text-xs text-muted-foreground mt-0.5">{text}</span>
    </button>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-label="Create Template"
        className="bg-background border border-border rounded-lg shadow-lg w-full max-w-2xl max-h-full flex flex-col"
        onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-lg font-semibold">Create Template</h2>
          <button onClick={onClose} className="p-1 hover:bg-accent rounded-md" title="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          <div className="flex gap-2">
            {kindButton('node', 'Node template', 'A starting point for new pages.')}
            {kindButton('compiler', 'Compiler template', 'The layout of an exported document.')}
          </div>

          <div>
            <label htmlFor="template-name" className={labelCls}>Name</label>
            <input
              id="template-name"
              autoFocus
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter') void create() }}
              placeholder={kind === 'node' ? 'Character' : 'Manuscript'}
              className={inputCls}
            />
          </div>

          {kind === 'node' ? (
            <>
              <div>
                <label htmlFor="template-description" className={labelCls}>Description (optional)</label>
                <input
                  id="template-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void create() }}
                  className={inputCls}
                />
                <p className="text-xs text-muted-foreground mt-1">Shown when you pick a template. New pages start with it too.</p>
              </div>
              <div>
                <label htmlFor="template-start" className={labelCls}>Start from</label>
                <select id="template-start" value={nodeStart} onChange={(e) => void chooseNodeStart(e.target.value)} className={inputCls}>
                  <option value={BLANK}>Blank</option>
                  {nodeTemplates.length > 0 && (
                    <optgroup label="Templates">
                      {nodeTemplates.map(t => <option key={t.path} value={`template:${t.path}`}>{t.label}</option>)}
                    </optgroup>
                  )}
                  {pages.length > 0 && (
                    <optgroup label="Pages">
                      {pages.map(p => <option key={p.path} value={`page:${p.path}`}>{p.label}</option>)}
                    </optgroup>
                  )}
                </select>
                {nodeStart.startsWith('page:') && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Copies the page's text and details. Its links, attached files, dates and who it's assigned to are left out.
                  </p>
                )}
              </div>
              <div>
                <span className={labelCls}>Default details</span>
                <p className="text-xs text-muted-foreground mb-1">Every page made from this template starts with these. Leave a value empty to fill it in on each page.</p>
                <div className="border border-border rounded-md overflow-hidden">
                  <PageDetailsPanel content={draft} onChange={setDraft} otherPages={pageDetails} hiddenDetails={MANAGED_HERE} alwaysOpen />
                </div>
              </div>
            </>
          ) : (
            <>
              <fieldset>
                <legend className={labelCls}>Use it for</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {COMPILER_TEMPLATE_FORMATS.map(f => (
                    <label key={f.id} className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" className="accent-primary" checked={formats.includes(f.id)} onChange={() => { toggleFormat(f.id); setError(null) }} />
                      {f.name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div>
                <label htmlFor="compiler-template-start" className={labelCls}>Start from</label>
                <select id="compiler-template-start" value={effectiveStart} onChange={(e) => setCompilerStart(e.target.value)} className={inputCls}>
                  <option value={BLANK}>Minimal (a title and your pages)</option>
                  {startChoices.length > 0 && (
                    <optgroup label="Templates">
                      {startChoices.map(t => <option key={t.path} value={t.path}>{t.name}</option>)}
                    </optgroup>
                  )}
                </select>
              </div>
            </>
          )}

          {isElectron() && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="accent-primary mt-0.5" checked={alsoGlobal} onChange={(e) => { setAlsoGlobal(e.target.checked); setError(null) }} />
              <span>
                Also use in new projects
                <span className="block text-xs text-muted-foreground">Adds a copy to Settings → Templates.</span>
              </span>
            </label>
          )}
        </div>

        <div className="px-6 py-4 border-t border-border">
          {error && <p className="text-sm text-destructive mb-2 break-words" role="alert">{error}</p>}
          <div className="flex items-center justify-between gap-4">
            <p className="text-xs text-muted-foreground min-w-0 break-words">
              {mainPath && <>Opens in the Editor as <code>{mainPath}</code>.</>}
              {kind === 'compiler' && formats.length > 1 && ' The other formats use the same file, so you only edit it once.'}
            </p>
            <div className="flex gap-2 shrink-0">
              <button onClick={onClose} className="px-4 py-2 text-sm border border-border rounded-md hover:bg-accent">Cancel</button>
              <button
                onClick={() => void create()}
                disabled={isBusy || isLoadingDraft}
                className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
              >
                Create
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
