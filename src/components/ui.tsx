// The UI kit. Pages build from these pieces so that sizes, type and
// behaviour stay consistent.
//
// Type scale. 14 px (`text-sm`) is the floor for anything someone must read
// before acting: statuses, deadlines, fees, consequences, privacy notes.
// 12 px (`text-xs`) is only for incidental metadata nobody acts on, such as
// a timestamp in a long list or the footer.
//
// Controls are 36 px tall with a mouse and at least 44 px on touch screens
// (`pointer: coarse`), so phones get full-size tap targets without making
// the desktop layout chunky. Text inputs are 16 px on touch screens, which
// also stops iOS Safari zooming the page when one is focused.

import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactElement, ReactNode, Ref, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

export const text = {
  pageTitle: 'text-2xl font-bold tracking-tight text-arctic-800',
  sectionTitle: 'text-lg font-semibold text-arctic-800',
  body: 'text-base text-slate-900',
  /** The floor for must-read text. */
  small: 'text-sm text-slate-600',
  /** Incidental metadata only. */
  meta: 'text-xs text-slate-500',
} as const

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-arctic-600'
const controlHeight = 'min-h-9 pointer-coarse:min-h-11'

// ------------------------------------------------------------ layout + type

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm print:break-inside-avoid print:shadow-none ${className}`}>{children}</div>
}

export function PageTitle({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <h1 className={`${text.pageTitle} ${className}`}>{children}</h1>
}

/** A section heading; `level={1}` for the page's own title (one h1 per page), same look. */
export function SectionTitle({ children, level = 2 }: { children: ReactNode; level?: 1 | 2 }) {
  const H = level === 1 ? 'h1' : 'h2'
  return <H className={`mb-3 ${text.sectionTitle}`}>{children}</H>
}

const noteTones = {
  plain: 'text-slate-600',
  info: 'rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sky-900',
  warning: 'rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950',
  success: 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900',
  error: 'rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-900',
} as const

/** Supporting text someone must read before acting (deadlines, fees, consequences, privacy). Never smaller than 14 px. */
export function Note({ tone = 'plain', className = '', children }: { tone?: keyof typeof noteTones; className?: string; children: ReactNode }) {
  return <div className={`text-sm ${noteTones[tone]} ${className}`}>{children}</div>
}

const badgeTones: Record<string, string> = {
  slate: 'bg-slate-100 text-slate-700',
  green: 'bg-emerald-100 text-emerald-800',
  amber: 'bg-amber-100 text-amber-900',
  red: 'bg-rose-100 text-rose-800',
  blue: 'bg-sky-100 text-sky-800',
  arctic: 'bg-arctic-100 text-arctic-800',
}

/** A status label. Statuses are read before acting, so they sit at the 14 px floor. */
export function Badge({ tone = 'slate', children }: { tone?: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-sm leading-5 font-medium ${badgeTones[tone] ?? badgeTones.slate}`}>
      {children}
    </span>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <Card className="min-w-36 flex-1">
      <div className="text-2xl font-bold text-arctic-800">{value}</div>
      <div className="text-sm text-slate-600">{label}</div>
      {hint && <div className="mt-1 text-sm text-slate-600">{hint}</div>}
    </Card>
  )
}

// ------------------------------------------------------------------ buttons

const buttonVariants = {
  primary: 'bg-arctic-700 text-white hover:bg-arctic-800 disabled:bg-slate-200 disabled:text-slate-500',
  secondary: 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:text-slate-400',
  ghost: 'text-arctic-700 hover:bg-arctic-50 disabled:text-slate-400',
  // Starts something destructive. Deliberately quiet: the page's most
  // colourful button should be the thing people usually want, and the
  // confirm step is where it turns red.
  danger: 'border border-slate-300 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:text-rose-300',
  // Only for the final button of a ConfirmDialog.
  dangerSolid: 'bg-rose-700 text-white hover:bg-rose-800 disabled:bg-rose-300',
} as const

const buttonSizes = {
  md: `${controlHeight} px-3`,
  /** Square, for a single icon or arrow. Give it an aria-label. */
  icon: `${controlHeight} min-w-9 pointer-coarse:min-w-11 px-2`,
} as const

export type ButtonVariant = keyof typeof buttonVariants

/** A `tel:` link for a phone number as typed ("867 979 0101"): digits only, +1 added to a 10-digit local number. */
export function telHref(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '')
  return `tel:${/^\d{10}$/.test(digits) ? `+1${digits}` : digits}`
}

/** A button's look, for a link that acts like one (a `tel:` or `mailto:` link, say). */
export function buttonClass(variant: ButtonVariant = 'primary', size: keyof typeof buttonSizes = 'md'): string {
  return `inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors disabled:cursor-not-allowed ${focusRing} ${buttonSizes[size]} ${buttonVariants[variant]}`
}

export function Button({
  variant = 'primary',
  size = 'md',
  busy = false,
  className = '',
  disabled,
  onClick,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: keyof typeof buttonSizes
  /**
   * The request is in flight: shows a spinner and blocks a second tap. The
   * button stays focusable (aria-disabled, not disabled), so a keyboard
   * user who pressed it keeps their place; the tap is refused here, and for
   * a submit button so is the form's submission, Enter in a field included
   * (2027-01-02; it used to be `disabled`, which dropped focus to the page).
   */
  busy?: boolean
  ref?: Ref<HTMLButtonElement>
}) {
  const blocked = busy && !disabled
  return (
    <button
      disabled={disabled}
      aria-disabled={blocked || undefined}
      aria-busy={busy || undefined}
      className={`${buttonClass(variant, size)} ${blocked ? 'cursor-wait opacity-80' : ''} ${className}`}
      onClick={blocked ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {busy && <Spinner className="size-4" />}
      {children}
    </button>
  )
}

export function Spinner({ className = 'size-5' }: { className?: string }) {
  return <span aria-hidden="true" className={`inline-block shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent ${className}`} />
}

// ------------------------------------------------------------------- fields

/** For <input>, <select> and <textarea>. Use inside a Field so it gets a label. */
export const inputClass = `block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm pointer-coarse:text-base text-slate-900 ${controlHeight} placeholder:text-slate-400 focus:border-arctic-600 focus:outline-none focus:ring-2 focus:ring-arctic-600/30 aria-[invalid=true]:border-rose-600 aria-[invalid=true]:ring-rose-600/20 disabled:bg-slate-100 disabled:text-slate-500`

export interface ControlProps {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
  'aria-required'?: true
}

/**
 * Label, optional hint and inline error around one control. Pass the control
 * as the only child (it receives id and aria props), or as a function of
 * those props. Invalid controls get aria-invalid, so a form can focus the
 * first one with `querySelector('[aria-invalid="true"]')`.
 */
export function Field({
  label,
  hint,
  error,
  required,
  className = '',
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  className?: string
  children: ReactElement<ControlProps> | ((control: ControlProps) => ReactNode)
}) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const control: ControlProps = {
    id,
    'aria-describedby': [hintId, errorId].filter(Boolean).join(' ') || undefined,
    ...(error ? { 'aria-invalid': true as const } : {}),
    ...(required ? { 'aria-required': true as const } : {}),
  }
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-800">
        {label}
        {required && (
          <span aria-hidden="true" className="text-rose-700">
            {' '}
            *
          </span>
        )}
      </label>
      {hint && (
        <p id={hintId} className="mb-1.5 text-sm text-slate-600">
          {hint}
        </p>
      )}
      {typeof children === 'function' ? children(control) : isValidElement(children) ? cloneElement(children, control) : children}
      {error && (
        <p id={errorId} className="mt-1.5 text-sm font-medium text-rose-700">
          {error}
        </p>
      )}
    </div>
  )
}

/** A checkbox whose whole row is the tap target (44 px on touch). */
export function Checkbox({ label, hint, className = '', ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 py-2 text-sm text-slate-800 ${controlHeight} ${className}`}>
      <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-arctic-700" {...rest} />
      <span>
        {label}
        {hint && <span className="mt-0.5 block text-slate-600">{hint}</span>}
      </span>
    </label>
  )
}

// ------------------------------------------------------------------ dialogs

// Only the top-most open dialog reacts to Escape and Tab.
const dialogStack: symbol[] = []

function focusables(root: HTMLElement): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
  ].filter((el) => el.offsetParent !== null || el === document.activeElement)
}

/** Focus in, Tab kept inside, Escape to close, page scroll locked, focus restored on close. */
function useDialog(ref: RefObject<HTMLElement | null>, onEscape: () => void) {
  const escapeRef = useRef(onEscape)
  useEffect(() => {
    escapeRef.current = onEscape
  })

  useEffect(() => {
    const me = Symbol('dialog')
    dialogStack.push(me)
    const previous = document.activeElement as HTMLElement | null
    const root = ref.current
    if (root) (root.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(root)[0] ?? root).focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKey = (e: KeyboardEvent) => {
      if (dialogStack[dialogStack.length - 1] !== me || !ref.current) return
      if (e.key === 'Escape') {
        e.preventDefault()
        escapeRef.current()
      } else if (e.key === 'Tab') {
        const items = focusables(ref.current)
        if (items.length === 0) return e.preventDefault()
        const first = items[0]
        const last = items[items.length - 1]
        if (e.shiftKey && (document.activeElement === first || !ref.current.contains(document.activeElement))) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      dialogStack.splice(dialogStack.indexOf(me), 1)
      if (dialogStack.length === 0) document.body.style.overflow = overflow
      previous?.focus?.()
    }
  }, [ref])
}

function DialogShell({
  role = 'dialog',
  titleId,
  bodyId,
  onDismiss,
  children,
}: {
  role?: 'dialog' | 'alertdialog'
  titleId: string
  bodyId?: string
  onDismiss: () => void
  children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  // A press that starts inside the panel and ends on the backdrop (say,
  // selecting text) must not close it.
  const pressedBackdrop = useRef(false)
  useDialog(panel, onDismiss)
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onPointerDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedBackdrop.current && e.target === e.currentTarget) onDismiss()
      }}
    >
      <div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl outline-none sm:max-w-lg sm:rounded-2xl sm:pb-5"
      >
        {children}
      </div>
    </div>,
    document.body
  )
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const { t } = useTranslation()
  const titleId = useId()
  return (
    <DialogShell titleId={titleId} onDismiss={onClose}>
      <div className="mb-3 flex items-start justify-between gap-4">
        <h2 id={titleId} className={text.sectionTitle}>
          {title}
        </h2>
        <Button variant="ghost" size="icon" className="-mr-2 -mt-1 text-slate-500" onClick={onClose} aria-label={t('ui.close', 'Close')}>
          <CloseIcon />
        </Button>
      </div>
      {children}
    </DialogShell>
  )
}

/**
 * One choice in an action sheet: a Modal that lists what can be done to one
 * thing (a child on a waitlist, say), so a phone row needs only one "⋯"
 * button. Full width and at least 48 px tall, with an optional hint under
 * the label: when it's disabled, the hint is the place to say why.
 * `danger` starts something destructive; its confirm step comes next.
 * `busy` shows a spinner and ignores taps but keeps focus on the button,
 * so a sheet that stays open after an action doesn't lose the keyboard.
 */
export function SheetAction({
  tone = 'default',
  hint,
  busy = false,
  disabled,
  children,
  className = '',
  onClick,
  ref,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'default' | 'danger'; hint?: ReactNode; busy?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? undefined : onClick}
      className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors enabled:hover:bg-slate-50 disabled:cursor-not-allowed ${focusRing} ${className}`}
      {...rest}
    >
      {busy && <Spinner className="size-4 text-slate-500" />}
      <span className="min-w-0 flex-1">
        <span className={`block text-base font-medium ${disabled ? 'text-slate-400' : tone === 'danger' ? 'text-rose-700' : 'text-slate-900'}`}>{children}</span>
        {/* Not faded when disabled: it's often the reason why. */}
        {hint && <span className="mt-0.5 block text-sm text-slate-600">{hint}</span>}
      </span>
    </button>
  )
}

/**
 * Asks before a consequential action. The body says what will happen in
 * plain words; the confirm button names the action ("Decline the spot",
 * never "OK"). If onConfirm returns a promise, the button shows progress and
 * ignores further taps until it settles; on failure the dialog stays open
 * and says so. On success it calls onClose.
 */
export function ConfirmDialog({
  open = true,
  title,
  children,
  confirmLabel,
  cancelLabel,
  tone = 'primary',
  onConfirm,
  onClose,
}: {
  open?: boolean
  title: string
  children: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'primary' | 'danger'
  onConfirm: () => void | Promise<unknown>
  onClose: () => void
}) {
  if (!open) return null
  return (
    <ConfirmDialogPanel title={title} confirmLabel={confirmLabel} cancelLabel={cancelLabel} tone={tone} onConfirm={onConfirm} onClose={onClose}>
      {children}
    </ConfirmDialogPanel>
  )
}

function ConfirmDialogPanel({
  title,
  children,
  confirmLabel,
  cancelLabel,
  tone,
  onConfirm,
  onClose,
}: {
  title: string
  children: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone: 'primary' | 'danger'
  onConfirm: () => void | Promise<unknown>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const bodyId = useId()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const busyRef = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    // Set here too: StrictMode runs effects twice, with a cleanup in between.
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  async function confirm() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setFailed(null)
    try {
      await onConfirm()
    } catch (e) {
      busyRef.current = false
      if (mounted.current) {
        setBusy(false)
        setFailed(e instanceof Error && e.message ? e.message : '')
      }
      return
    }
    busyRef.current = false
    if (mounted.current) setBusy(false)
    onClose()
  }

  const cancel = () => {
    if (!busyRef.current) onClose()
  }

  return (
    <DialogShell role="alertdialog" titleId={titleId} bodyId={bodyId} onDismiss={cancel}>
      <h2 id={titleId} className={text.sectionTitle}>
        {title}
      </h2>
      <div id={bodyId} className="mt-2 space-y-2 text-base text-slate-700">
        {children}
      </div>
      {failed !== null && (
        <Note tone="error" className="mt-4">
          <p role="alert">
            {t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}
            {failed && <span className="mt-1 block text-rose-800">{failed}</span>}
          </p>
        </Note>
      )}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {/* Destructive: start on the safe choice. */}
        <Button variant="secondary" onClick={cancel} disabled={busy} data-autofocus={tone === 'danger' ? true : undefined}>
          {cancelLabel ?? t('ui.cancel', 'Cancel')}
        </Button>
        <Button variant={tone === 'danger' ? 'dangerSolid' : 'primary'} onClick={confirm} busy={busy} data-autofocus={tone === 'danger' ? undefined : true}>
          {confirmLabel}
        </Button>
      </div>
    </DialogShell>
  )
}

// ------------------------------------------------------------------- toasts

type ToastTone = 'success' | 'error' | 'info'
export interface ToastOptions {
  /** One follow-up, such as "Undo". Tapping it runs onClick and closes the toast. */
  action?: { label: string; onClick: () => void }
  /** Replaces a toast still showing with the same key, so a run of quick actions (say, reordering) updates one toast instead of stacking. */
  key?: string
}
interface ToastItem extends ToastOptions {
  id: number
  tone: ToastTone
  message: ReactNode
}
export interface ToastApi {
  success: (message: ReactNode, options?: ToastOptions) => void
  error: (message: ReactNode, options?: ToastOptions) => void
  info: (message: ReactNode, options?: ToastOptions) => void
}

const ToastContext = createContext<ToastApi | null>(null)
const TOAST_MS = 6000
// Long enough to read the message and reach the button.
const TOAST_ACTION_MS = 10000

/** Mount once near the root. Success and info toasts clear themselves; errors stay until dismissed. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(0)
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), [])
  const show = useCallback(
    (tone: ToastTone, message: ReactNode, options?: ToastOptions) => {
      const id = ++nextId.current
      const key = options?.key
      setItems((xs) => [...xs.filter((x) => !key || x.key !== key).slice(-2), { id, tone, message, action: options?.action, key }])
      if (tone !== 'error') setTimeout(() => dismiss(id), options?.action ? TOAST_ACTION_MS : TOAST_MS)
    },
    [dismiss]
  )
  const api = useMemo<ToastApi>(
    () => ({
      success: (m, o) => show('success', m, o),
      error: (m, o) => show('error', m, o),
      info: (m, o) => show('info', m, o),
    }),
    [show]
  )
  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastRegion items={items} onDismiss={dismiss} />
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext)
  if (!api) throw new Error('useToast() needs a <ToastProvider> above it')
  return api
}

const toastTones: Record<ToastTone, { box: string; icon: string; glyph: string }> = {
  success: { box: 'bg-slate-900 text-white', icon: 'bg-emerald-500 text-white', glyph: '✓' },
  info: { box: 'bg-slate-900 text-white', icon: 'bg-sky-500 text-white', glyph: 'i' },
  error: { box: 'bg-rose-800 text-white', icon: 'bg-white text-rose-800', glyph: '!' },
}

function ToastRegion({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: number) => void }) {
  const { t } = useTranslation()
  // The region is always in the page so screen readers announce what's added to it.
  // It sits under dialogs (z-50): a dialog reports its own errors inline.
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:items-end print:hidden"
    >
      {items.map((item) => {
        const tone = toastTones[item.tone]
        return (
          <div
            key={item.id}
            role={item.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl py-2 pl-4 pr-1 shadow-lg motion-safe:animate-toast-in ${tone.box}`}
          >
            <span aria-hidden="true" className={`mt-2.5 flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${tone.icon}`}>
              {tone.glyph}
            </span>
            <div className="min-w-0 flex-1 py-2 text-sm">{item.message}</div>
            {item.action && (
              <button
                className={`shrink-0 rounded-lg px-3 text-sm font-semibold text-white underline underline-offset-2 hover:bg-white/10 ${focusRing} min-h-9 pointer-coarse:min-h-11`}
                onClick={() => {
                  onDismiss(item.id)
                  item.action!.onClick()
                }}
              >
                {item.action.label}
              </button>
            )}
            <button
              className={`flex shrink-0 items-center justify-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white ${focusRing} min-h-9 min-w-9 pointer-coarse:min-h-11 pointer-coarse:min-w-11`}
              onClick={() => onDismiss(item.id)}
              aria-label={t('ui.dismiss', 'Dismiss')}
            >
              <CloseIcon />
            </button>
          </div>
        )
      })}
    </div>
  )
}

// -------------------------------------------------------- page-level states

/** Waiting for data. Appears after a short delay so fast loads don't flash. */
export function Loading({ label, delayMs = 300 }: { label?: string; delayMs?: number }) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(delayMs <= 0)
  useEffect(() => {
    if (delayMs <= 0) return
    const timer = setTimeout(() => setVisible(true), delayMs)
    return () => clearTimeout(timer)
  }, [delayMs])
  return (
    <div role="status" className="flex min-h-40 items-center justify-center gap-3 text-sm text-slate-600">
      {visible && (
        <>
          <Spinner className="size-5 text-arctic-700" />
          {label ?? t('ui.loading', 'Loading…')}
        </>
      )}
    </div>
  )
}

/** Data didn't arrive. Says so plainly and offers to try again. */
export function ErrorState({ title, children, onRetry }: { title?: string; children?: ReactNode; onRetry?: () => void }) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-center">
      <p className="text-base font-semibold text-rose-900">{title ?? t('ui.errorTitle', 'This didn’t load')}</p>
      <div className="mt-1 text-sm text-rose-900">{children ?? t('ui.errorBody', 'Check your connection, then try again.')}</div>
      {onRetry && (
        <Button variant="secondary" className="mt-4" onClick={onRetry}>
          {t('ui.retry', 'Try again')}
        </Button>
      )}
    </div>
  )
}

/** Nothing here yet. Say why, and what to do next if there's something to do. */
/**
 * What to show for a query that has no data yet: `ErrorState` (with "Try
 * again") if it failed, else `Loading`. Null once data is there, so a page
 * reads `const wait = queryFallback(q); if (wait) return wait`. Data that
 * loaded once stays on screen through a later failed refresh.
 */
export function queryFallback(q: { data: unknown; error: string | null; reload: () => void }, label?: string): ReactElement | null {
  if (q.data !== undefined) return null
  if (q.error) return <ErrorState onRetry={q.reload} />
  return <Loading label={label} />
}

export function EmptyState({
  title,
  titleTag: Title = 'p',
  children,
  action,
}: {
  title?: ReactNode
  /** 'h1' when the empty state is the whole page (a not-found page, say). */
  titleTag?: 'p' | 'h1' | 'h2'
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
      {title && <Title className="text-base font-semibold text-slate-800">{title}</Title>}
      {children && <div className={`text-sm text-slate-600 ${title ? 'mt-1' : ''}`}>{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

// -------------------------------------------------------------------- icons

export function CloseIcon({ className = 'size-5' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className}>
      <path d="M5 5l10 10M15 5L5 15" />
    </svg>
  )
}

export function MenuIcon({ className = 'size-6' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  )
}

/** "⋯": opens an action sheet. */
export function MoreIcon({ className = 'size-6' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={className}>
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </svg>
  )
}

export function BellIcon({ className = 'size-6' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 01-3.4 0" />
    </svg>
  )
}
