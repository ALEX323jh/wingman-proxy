import { useEffect, useRef, type ReactNode } from 'react'

export function Modal({
  open,
  title,
  children,
  footer,
  onClose,
  busy = false
}: {
  open: boolean
  title: string
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
  busy?: boolean
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const fallbackRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(busy)
  onCloseRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return

    openerRef.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
    fallbackRef.current = document.querySelector<HTMLElement>('main')

    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    }

    const focusables = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.getAttribute('aria-hidden') !== 'true')

    const focusFirst = () => {
      const firstInput = dialog.querySelector<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
      )
      const firstTab = dialog.querySelector<HTMLElement>('[role="tab"]:not([disabled])')
      const firstFooterButton = dialog.querySelector<HTMLElement>(
        '.modal__footer button:not([disabled])'
      )
      ;(firstInput ?? firstTab ?? firstFooterButton ?? focusables()[0] ?? dialog).focus()
    }
    focusFirst()

    const onCancel = (event: Event) => {
      event.preventDefault()
      if (!busyRef.current) onCloseRef.current()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }

      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault()
        first.focus()
      }
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!dialog.contains(event.target as Node)) focusFirst()
    }

    dialog.addEventListener('cancel', onCancel)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      dialog.removeEventListener('cancel', onCancel)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocusIn)
      if (dialog.open && typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
      if (openerRef.current?.isConnected) {
        openerRef.current.focus()
      } else {
        const fallback = fallbackRef.current
        const focusable = fallback?.querySelector<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
        if (focusable) focusable.focus()
        else fallback?.focus()
      }
      openerRef.current = null
      fallbackRef.current = null
    }
  }, [open])

  if (!open) return null

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      tabIndex={-1}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busyRef.current) onCloseRef.current()
      }}
    >
      <div className="modal__header">
        <h2 id="modal-title">{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onClose}
        >
          <span aria-hidden="true">{'\u00d7'}</span>
        </button>
      </div>
      {children}
      {footer && <div className="modal__footer">{footer}</div>}
    </dialog>
  )
}
