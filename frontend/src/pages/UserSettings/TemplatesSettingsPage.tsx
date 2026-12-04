import { useEffect, useState } from 'react'
import Editor from '@monaco-editor/react'
import { Save, RefreshCcw, RotateCcw } from 'lucide-react'
import { apiClient } from '../../api/client'
import toast from 'react-hot-toast'
import { isElectron } from '@verbweaver/shared'
import ConfirmDialog from '../../components/ConfirmDialog'

// Admin-only for web; desktop allows local editing freely

type TemplateItem = { path: string; name: string }

export default function TemplatesSettingsPage() {
  const [items, setItems] = useState<TemplateItem[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [dirty, setDirty] = useState(false)
  const [desktopDir, setDesktopDir] = useState<string | null>(null)
  // Desktop: global templates that have a shipped default, and which of them differ from it
  const [withDefault, setWithDefault] = useState<string[]>([])
  const [changed, setChanged] = useState<string[]>([])
  const [confirmRestore, setConfirmRestore] = useState<'one' | 'all' | null>(null)

  const refreshDefaults = async (base: string) => {
    try {
      const d = await window.electronAPI!.describeTemplateDefaults(base)
      setWithDefault(d.withDefault)
      setChanged(d.changed)
    } catch (e) {
      console.warn('[TemplatesSettingsPage] Could not compare templates with the defaults:', e)
    }
  }

  const listDesktopTemplates = async (root: string): Promise<TemplateItem[]> => {
    // Recursively list *.md under root
    const results: TemplateItem[] = []
    console.log(`[TemplatesSettingsPage] listDesktopTemplates called with root: "${root}"`)
    
    const walk = async (sub: string) => {
      const dir = `${root.replace(/\\/g,'/')}/${sub}`.replace(/\/+$/,'')
      console.log(`[TemplatesSettingsPage] Walking directory: "${dir}"`)
      try {
        const entries = await window.electronAPI!.readDirectory(dir)
        console.log(`[TemplatesSettingsPage] Found ${entries?.length || 0} entries in "${dir}":`, entries?.map((e: any) => e.name) || [])
        for (const ent of entries || []) {
          if (ent.name.startsWith('.')) continue
          const rel = sub ? `${sub}/${ent.name}` : ent.name
          if (ent.type === 'directory') {
            await walk(rel)
          } else if (ent.type === 'file' && ent.name.toLowerCase().endsWith('.md')) {
            console.log(`[TemplatesSettingsPage] Found template file: "${rel}"`)
            results.push({ path: rel.replace(/\\/g,'/'), name: ent.name })
          }
        }
      } catch (error) {
        console.error(`[TemplatesSettingsPage] Error reading directory "${dir}":`, error)
      }
    }
    await walk('')
    // Stable sort
    results.sort((a,b) => a.path.localeCompare(b.path))
    console.log(`[TemplatesSettingsPage] Final results for "${root}":`, results)
    return results
  }

  const loadList = async () => {
    try {
      if (isElectron()) {
        let base = await window.electronAPI!.getStoreValue('globalTemplatesDir')
        console.log(`[TemplatesSettingsPage] Initial globalTemplatesDir: "${base}"`)
        
        if (!base || base === '/templates' || base === 'templates') {
          // Default to userData/templates
          const userData = (await window.electronAPI!.getStoreValue('userDataPath')) || ''
          console.log(`[TemplatesSettingsPage] userDataPath: "${userData}"`)
          
          if (!userData) {
            // As a last resort, do nothing to avoid showing "/templates"
            console.warn('[Templates] Could not resolve userData path; skip default base')
          } else {
            base = `${String(userData).replace(/\\/g,'/')}/templates`
            console.log(`[TemplatesSettingsPage] Setting base to: "${base}"`)
            await window.electronAPI!.setStoreValue('globalTemplatesDir', base)
          }
        }
        
        if (base) {
          setDesktopDir(base)
          console.log(`[TemplatesSettingsPage] Using base directory: "${base}"`)
          
          // Add missing templates and update untouched ones from the shipped defaults.
          // This never replaces a template you've edited.
          try {
            await window.electronAPI!.seedGlobalTemplates(base)
          } catch (error) {
            console.error(`[TemplatesSettingsPage] Seeding failed:`, error)
          }
          await refreshDefaults(base)

          // Only the templates new projects and Re-seed use: project/ (README) and templates/
          const filesProject = await listDesktopTemplates(`${base}/project`)
          const filesTemplates = await listDesktopTemplates(`${base}/templates`)
          const files = [
            ...filesProject.map(i => ({ path: `project/${i.path}`, name: i.name })),
            ...filesTemplates.map(i => ({ path: `templates/${i.path}`, name: i.name })),
          ]
          // Deduplicate by path to avoid duplicate React keys and confusing duplicates in UI
          const seen = new Set<string>()
          const dedup: TemplateItem[] = []
          for (const f of files) {
            if (!seen.has(f.path)) { seen.add(f.path); dedup.push(f) }
          }
          dedup.sort((a,b) => a.path.localeCompare(b.path))
          console.log(`[TemplatesSettingsPage] Final combined files (deduped ${files.length - dedup.length} duplicates):`, dedup)
          setItems(dedup)
        } else {
          console.warn(`[TemplatesSettingsPage] No base directory available, setting empty items`)
          setItems([])
        }
      } else {
        const res = await apiClient.get('/templates/global')
        setItems(res.data.templates || [])
      }
    } catch (e) {
      console.error(`[TemplatesSettingsPage] Error in loadList:`, e)
      toast.error(isElectron() ? 'Failed to load templates' : 'Failed to load templates. Only admins can manage them.')
    }
  }

  const loadFile = async (relPath: string) => {
    try {
      if (isElectron()) {
        const base = await window.electronAPI!.getStoreValue('globalTemplatesDir')
        if (!base) throw new Error('No desktop templates directory configured')
        const abs = `${base.replace(/\\/g,'/')}/${relPath}`
        const text = await window.electronAPI!.readFile(abs)
        setContent(text || '')
        setActivePath(relPath)
        setDirty(false)
      } else {
        const res = await apiClient.get(`/templates/global/${encodeURIComponent(relPath)}`)
        setContent(res.data.content || '')
        setActivePath(relPath)
        setDirty(false)
      }
    } catch (e) {
      toast.error('Failed to load template')
    }
  }

  const saveFile = async () => {
    if (!activePath) return
    try {
      if (isElectron()) {
        const base = await window.electronAPI!.getStoreValue('globalTemplatesDir')
        if (!base) throw new Error('No desktop templates directory configured')
        const abs = `${base.replace(/\\/g,'/')}/${activePath}`
        await window.electronAPI!.createDirectory(abs.split('/').slice(0,-1).join('/'))
        await window.electronAPI!.writeFile(abs, content)
        toast.success('Saved')
        setDirty(false)
        await refreshDefaults(base)
      } else {
        await apiClient.put(`/templates/global/${encodeURIComponent(activePath)}`, { content })
        toast.success('Saved')
        setDirty(false)
        loadList()
      }
    } catch (e) {
      toast.error('Save failed')
    }
  }

  // Replace the open template, or every changed one, with Verbweaver's default
  const restore = async (which: 'one' | 'all') => {
    setConfirmRestore(null)
    try {
      const base = await window.electronAPI!.getStoreValue('globalTemplatesDir')
      if (!base) throw new Error('No desktop templates directory configured')
      const { restored } = await window.electronAPI!.restoreTemplateDefaults(base, which === 'one' && activePath ? [activePath] : undefined)
      if (which === 'one') {
        toast.success('Default restored')
      } else {
        toast.success(restored.length === 1 ? 'Restored 1 template' : `Restored ${restored.length} templates`)
      }
      await loadList()
      if (activePath && (which === 'one' || restored.includes(activePath))) await loadFile(activePath)
    } catch (e) {
      toast.error('Could not restore the default')
    }
  }

  const activeHasDefault = !!activePath && withDefault.includes(activePath)
  const activeDiffers = !!activePath && (dirty || changed.includes(activePath))

  useEffect(() => { loadList() }, [])

  return (
    <div>
      <h2 className="text-xl font-semibold mb-2">Templates</h2>
      <p className="text-sm text-muted-foreground mb-2">Global templates used when creating new projects.{isElectron() ? '' : ' Only admins can edit them.'}</p>
      {isElectron() && (
        <div className="text-xs bg-accent/40 border border-border rounded p-2 mb-3 flex items-center gap-2">
          <span className="font-medium">Folder:</span>
          <span className="truncate" title={desktopDir || 'Not set'}>{desktopDir || 'Not set'}</span>
          <div className="ml-auto flex items-center gap-2">
            <button
              className="px-2 py-0.5 border rounded"
              title="Open folder"
              disabled={!desktopDir}
              onClick={async () => {
                if (!desktopDir) return
                const api = window.electronAPI
                try {
                  if (api?.showItemInFolder) {
                    await api.showItemInFolder(desktopDir)
                    return
                  }
                } catch {}
                try {
                  if (api?.openExternal) {
                    const url = `file://${desktopDir.replace(/\\/g,'/')}`
                    await api.openExternal(url)
                    return
                  }
                } catch {}
                try {
                  if (api?.openPath) {
                    await api.openPath(desktopDir)
                    return
                  }
                } catch {}
                toast.error('Unable to open folder')
              }}
            >Open</button>
            <button
              className="px-2 py-0.5 border rounded"
              title="Copy path"
              disabled={!desktopDir}
              onClick={async () => {
                if (!desktopDir) return
                if (navigator?.clipboard?.writeText) {
                  await navigator.clipboard.writeText(desktopDir)
                  toast.success('Path copied to clipboard')
                } else {
                  const ta = document.createElement('textarea')
                  ta.value = desktopDir
                  ta.style.position = 'fixed'
                  ta.style.opacity = '0'
                  document.body.appendChild(ta)
                  ta.focus()
                  ta.select()
                  try { document.execCommand('copy') } catch {}
                  document.body.removeChild(ta)
                  toast.success('Path copied to clipboard')
                }
              }}
            >Copy</button>
            <button
              className="px-2 py-0.5 border rounded"
              title="Replace every template you've changed with Verbweaver's default"
              onClick={() => {
                if (changed.length === 0) { toast.success('All templates already match the defaults'); return }
                setConfirmRestore('all')
              }}
            ><RotateCcw className="w-3 h-3 inline"/> Restore All Defaults</button>
          </div>
        </div>
      )}
      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-4 border rounded p-2 h-[60vh] overflow-auto">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium">Files</span>
            <div className="flex items-center gap-2">
              {isElectron() && (
                <button className="text-xs px-2 py-1 border rounded" title="Choose a folder on your computer where Verbweaver will store and read global templates. These templates are used to seed new projects." onClick={async () => {
                  const sel = await window.electronAPI!.openDirectory()
                  if (sel && sel.filePaths && sel.filePaths[0]) {
                    const base = sel.filePaths[0]
                    await window.electronAPI!.setStoreValue('globalTemplatesDir', base)
                    setDesktopDir(base)
                    await loadList()
                  }
                }}>Choose Folder</button>
              )}
              <button className="text-xs px-2 py-1 border rounded" onClick={loadList}><RefreshCcw className="w-3 h-3 inline"/> Refresh</button>
            </div>
          </div>
          <ul className="text-sm">
            {items.map((t) => (
              <li key={t.path}>
                <button className={`w-full text-left px-2 py-1 rounded hover:bg-accent ${activePath===t.path?'bg-accent':''}`} onClick={() => loadFile(t.path)}>
                  {t.path}
                </button>
              </li>
            ))}
            {items.length === 0 && (
              <li className="text-xs text-muted-foreground px-2 py-1">{isElectron() ? 'No templates found. Use Choose Folder to select or create a templates directory.' : 'No templates available.'}</li>
            )}
          </ul>
        </div>
        <div className="col-span-8 flex flex-col">
          <div className="flex items-center gap-2 mb-2">
            <button className="px-2 py-1 border rounded disabled:opacity-50" disabled={!activePath || !dirty} onClick={saveFile}><Save className="w-4 h-4 inline"/> Save</button>
            {isElectron() && (
              <button
                className="px-2 py-1 border rounded disabled:opacity-50"
                disabled={!activeHasDefault || !activeDiffers}
                title={activeHasDefault ? "Replace this template with Verbweaver's default" : 'This template has no default'}
                onClick={() => setConfirmRestore('one')}
              ><RotateCcw className="w-4 h-4 inline"/> Restore Default</button>
            )}
            <div className="ml-auto text-xs text-muted-foreground">{activePath || 'Select a template'}</div>
          </div>
          <div className="flex-1 border rounded overflow-hidden">
            <Editor
              value={content}
              onChange={(v) => { setContent(v || ''); setDirty(true) }}
              language="markdown"
              theme="vs-dark"
              options={{ wordWrap: 'on', minimap: { enabled: false } }}
            />
          </div>
        </div>
      </div>
      <div className="mt-3 text-xs text-muted-foreground">
        Tips:
        <ul className="list-disc ml-4">
          <li>Project README supports {'{{ PROJECT_NAME }}'} and {'{{ PROJECT_DESCRIPTION }}'} variables.</li>
          <li>Compiler templates use Pandoc variables and conditionals.</li>
        </ul>
      </div>
      <ConfirmDialog
        isOpen={confirmRestore === 'one'}
        title="Restore Default"
        message={`Replace ${activePath ?? 'this template'} with Verbweaver's default? Your changes to it will be lost.`}
        confirmLabel="Restore"
        onConfirm={() => restore('one')}
        onCancel={() => setConfirmRestore(null)}
      />
      <ConfirmDialog
        isOpen={confirmRestore === 'all'}
        title="Restore All Defaults"
        message={changed.length === 1
          ? "Replace this template with Verbweaver's default? Your changes to it will be lost."
          : `Replace these ${changed.length} templates with Verbweaver's defaults? Your changes to them will be lost.`}
        items={changed.map((p) => ({ label: p }))}
        confirmLabel="Restore"
        onConfirm={() => restore('all')}
        onCancel={() => setConfirmRestore(null)}
      />
    </div>
  )
}


