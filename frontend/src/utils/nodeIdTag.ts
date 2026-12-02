import toast from 'react-hot-toast'

// Copy a node's ID tag ("node-<id>") to the clipboard, for pasting a link into another page
export async function copyNodeIdTag(id: string) {
  const core = String(id || '').replace(/^node-/, '')
  const tag = `node-${core}`
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(tag)
    } else {
      const ta = document.createElement('textarea')
      ta.value = tag
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.focus()
      ta.select()
      try { document.execCommand('copy') } catch { /* copy not supported */ }
      document.body.removeChild(ta)
    }
    toast.success('Copied node ID tag')
  } catch {
    toast.error('Copy failed')
  }
}
