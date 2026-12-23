// Right-click menu with copy choices, for selected text in a preview or text file (#233).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface CopyMenuItem {
  label: string
  onSelect: () => void
}

interface Props {
  x: number
  y: number
  items: CopyMenuItem[]
  onClose: () => void
}

export default function CopyMenu({ x, y, items, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  // Keep the menu inside the window: near the right or bottom edge it opens left of or above the cursor
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const margin = 8
    const { width, height } = el.getBoundingClientRect()
    setPos({
      left: x + width > window.innerWidth - margin ? Math.max(margin, x - width) : x,
      top: y + height > window.innerHeight - margin ? Math.max(margin, y - height) : y,
    })
  }, [x, y, items.length])

  // Focus the menu so the arrow keys work; the selected text stays selected
  useEffect(() => { menuRef.current?.focus({ preventScroll: true }) }, [x, y])

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('scroll', onClose, true)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('scroll', onClose, true)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    const buttons = Array.from(menuRef.current?.querySelectorAll('button') ?? [])
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let next: number
    if (e.key === 'ArrowDown') next = (at + 1) % buttons.length
    else if (e.key === 'ArrowUp') next = at <= 0 ? buttons.length - 1 : at - 1
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = buttons.length - 1
    else return
    e.preventDefault()
    buttons[next]?.focus({ preventScroll: true })
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Copy"
      tabIndex={-1}
      className="fixed bg-popover text-popover-foreground border border-border rounded-md shadow-lg py-1 z-50 min-w-[150px] outline-none"
      style={{ left: pos.left, top: pos.top }}
      // Pressing the mouse here must not clear the selected text
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
      data-testid="copy-menu"
    >
      {items.map(item => (
        <button
          key={item.label}
          role="menuitem"
          tabIndex={-1}
          onClick={() => { item.onSelect(); onClose() }}
          className="block w-full px-3 py-1.5 text-sm text-left whitespace-nowrap hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground focus:outline-none"
        >
          {item.label}
        </button>
      ))}
    </div>,
    document.body
  )
}
