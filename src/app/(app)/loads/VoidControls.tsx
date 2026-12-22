'use client'

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { voidAction } from './void-actions'
import { VOID_INITIAL } from './void-state'

// ---------------------------------------------------------------------------
// VOID AND UNDO ON THE LOADS LIST (TMS §6.7 v11.80).
//
// RENDERED INSIDE A FORM WHOSE CHECKBOXES ARE NAMED `load` — the list's own,
// or Needs crew's. What it posts beside the ticks: the mode, the step, and —
// for "Select all N in this view" — the list's query string, which the server
// reads the view from. Never a list of ids it assembled.
//
// SENT FROM CODE, NOT AS A FORM ACTION (owner's bug report 2026-12-21, dev
// 8896e6d). As `formAction` on a submit button, two things went wrong: the
// button's `name=voidStep value=confirm` never reached the FormData, so every
// Confirm was read as another preview and voided nothing; and React RESETS a
// form after its action, unticking every box while the bar still counted
// them, so the next click posted no ids ("Nothing is selected."). `send`
// builds the FormData from the form, sets the step itself, and dispatches —
// no form action, so no reset. `tests/void-browser.test.ts` clicks it through.
// ---------------------------------------------------------------------------

export interface VoidLabels {
  void: string
  restore: string
  selectAll: string
  allSelected: string
  clear: string
  title: string
  restoreTitle: string
  refusedTitle: string
  confirm: string
  restoreConfirm: string
  cancel: string
  undo: string
  working: string
  restoring: string
}

export function VoidControls({
  ticked,
  offered,
  viewTotal,
  scope,
  mode,
  onDone,
  labels,
}: {
  /** Rows ticked on this page. */
  ticked: number
  /** Rows on this page that have a checkbox. */
  offered: number
  /** Every load the view holds, across pages. */
  viewTotal: number
  scope: 'full' | 'single'
  mode: 'void' | 'restore'
  /** Called after a write, so the parent can clear its count. */
  onDone: () => void
  labels: VoidLabels
}) {
  const params = useSearchParams()
  const [state, dispatch, pending] = useActionState(voidAction, VOID_INITIAL)
  // "ALL IN THIS VIEW" IS DERIVED, NOT RESET: it holds while it was chosen
  // since the last write and every box on the page is still ticked. A write
  // bumps `writes`; an untick drops `ticked` below `offered`.
  const [allAt, setAllAt] = useState<number | null>(null)
  const all = allAt === state.writes && ticked > 0 && ticked === offered
  const setAll = (on: boolean) => setAllAt(on ? state.writes : null)
  const [closed, setClosed] = useState(-1)
  /** What is in flight, so the dialog can say it is working (§6.7 v11.82). */
  const [sent, setSent] = useState<'preview' | 'confirm'>('preview')
  const anchor = useRef<HTMLInputElement>(null)

  // AFTER A WRITE the boxes are cleared, and the page has been revalidated.
  useEffect(() => {
    if (state.step !== 'done') return
    anchor.current?.form?.reset()
    onDone()
  }, [state.writes, state.step, onDone])

  /** The form as it stands, with the step set here — never by a submitter. */
  const send = (step: 'preview' | 'confirm') => {
    const form = anchor.current?.form
    if (!form) return
    const data = new FormData(form)
    data.set('voidStep', step)
    setSent(step)
    startTransition(() => dispatch(data))
  }

  /**
   * ONE UNDO FOR THE WHOLE ACTION (§6.7 v11.82): exactly the loads the last
   * Void wrote, as the server returned them — not the boxes, which are clear.
   * The server re-checks them under Undo's own rule (`planRestore`).
   */
  const undo = () => {
    const data = new FormData()
    data.set('voidMode', 'restore')
    data.set('voidStep', 'confirm')
    data.set('voidQuery', params.toString())
    for (const id of state.undoIds) data.append('load', id)
    setSent('preview')
    startTransition(() => dispatch(data))
  }

  const single = scope === 'single'
  const tooManyForScope = single && ticked > 1
  const dialogOpen = state.step === 'confirm' && closed !== state.nonce
  const n = all ? viewTotal : ticked

  return (
    <>
      <input ref={anchor} type="hidden" name="voidMode" value={mode} />
      <input type="hidden" name="voidQuery" value={params.toString()} />
      <input type="hidden" name="voidAll" value={all ? '1' : ''} />

      {ticked > 0 ? (
        <>
          {/* "SELECT ALL N IN THIS VIEW" — the whole filtered tab, not the
           * page. Offered once every box on the page is ticked. */}
          {!single && ticked === offered && viewTotal > offered ? (
            all ? (
              <span className="flex items-center gap-z2 text-sm text-ink">
                {labels.allSelected.replace('{n}', viewTotal.toLocaleString())}
                <button
                  type="button"
                  onClick={() => setAll(false)}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  {labels.clear}
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-void-select-all
                onClick={() => setAll(true)}
                className="text-sm font-medium text-accent hover:underline"
              >
                {labels.selectAll.replace('{n}', viewTotal.toLocaleString())}
              </button>
            )
          ) : null}
          <Button
            type="button"
            onClick={() => send('preview')}
            variant={mode === 'void' ? 'danger' : 'secondary'}
            size="compact"
            disabled={pending || tooManyForScope}
            data-void-button
          >
            {mode === 'void' ? labels.void : labels.restore}
          </Button>
        </>
      ) : null}

      {state.summary !== null || state.error !== null ? (
        <p
          role="status"
          data-void-result
          className={
            state.error !== null
              ? 'basis-full text-sm text-danger'
              : 'basis-full text-sm text-ink'
          }
        >
          {state.error ?? state.summary}
          {state.step === 'done' && state.undoIds.length > 0 ? (
            <button
              type="button"
              onClick={undo}
              disabled={pending}
              data-void-undo
              className="ms-z2 text-sm font-medium text-accent hover:underline"
            >
              {labels.undo}
            </button>
          ) : null}
          {state.refused.length > 0 && state.step === 'done' ? (
            <span className="block text-ink-2">
              {labels.refusedTitle} {state.refused.join(' · ')}
            </span>
          ) : null}
        </p>
      ) : null}

      <Modal
        open={dialogOpen}
        title={mode === 'void' ? labels.title : labels.restoreTitle}
        onClose={() => setClosed(state.nonce)}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setClosed(state.nonce)}
            >
              {labels.cancel}
            </Button>
            {state.count > 0 ? (
              <Button
                type="button"
                onClick={() => send('confirm')}
                variant={mode === 'void' ? 'danger' : 'primary'}
                disabled={pending}
                data-void-confirm
              >
                {(mode === 'void'
                  ? labels.confirm
                  : labels.restoreConfirm
                ).replace('{n}', String(state.count))}
              </Button>
            ) : null}
          </>
        }
      >
        <div className="flex flex-col gap-z3 text-sm">
          {dialogOpen ? (
            <input type="hidden" name="voidExpect" value={state.count} />
          ) : null}
          <p className="text-ink" data-void-body>
            {state.body ?? String(n)}
          </p>
          {pending && sent === 'confirm' ? (
            <p role="status" className="text-ink-2" data-void-working>
              {(mode === 'void' ? labels.working : labels.restoring).replace(
                '{n}',
                String(state.count),
              )}
            </p>
          ) : null}
          {state.refused.length > 0 ? (
            <div>
              <p className="font-medium text-ink">{labels.refusedTitle}</p>
              <ul className="mt-z1 max-h-[240px] overflow-y-auto text-ink-2">
                {state.refused.map((line) => (
                  <li key={line} className="font-mono text-xs">
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </Modal>
    </>
  )
}
