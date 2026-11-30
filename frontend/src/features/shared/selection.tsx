import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Dialog, Notice } from '../../ui/ui'
import { IconTrash } from '../../ui/icons'

/**
 * Multi-select for a list (PURGE_SPEC §6, UI UX Pro Max: density and touch targets).
 *
 * One behaviour on every page: a checkbox per row, "Pilih semua" / "Batalkan pilihan", the selected count, and one
 * destructive action behind a confirmation. The hook owns the set; the bar owns the affordances. On a phone the bar
 * wraps instead of shrinking the buttons, and the count is announced (`role="status"`) so a screen reader hears it.
 */

/**
 * The selection set for a list of ids. `toggleAll` takes the ids currently eligible, so a filtered list can never
 * select a row the user cannot see.
 * @param {string[]} eligible ids that may be selected now
 */
export function useSelection(eligible: string[]) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  // A row that leaves the list (filter change, deletion) leaves the selection with it.
  const live = new Set(eligible)
  const ids = [...selected].filter((id) => live.has(id))
  const allSelected = eligible.length > 0 && ids.length === eligible.length

  return {
    ids,
    count: ids.length,
    allSelected,
    has: (id: string) => selected.has(id),
    toggle(id: string) {
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    },
    toggleAll() {
      setSelected(allSelected ? new Set() : new Set(eligible))
    },
    clear() {
      setSelected(new Set())
    },
  }
}

/** The result of a bulk delete, as the bar reports it. */
export type BulkOutcome = { deleted: number; failed: number }

/**
 * The selection bar: count, select-all, clear, and the confirmed delete.
 *
 * The delete is disabled while nothing is selected, and the confirmation names the count and says the deletion cannot
 * be undone — the archive actions elsewhere in the app keep their own, softer wording.
 */
/** Above this many rows, "select all" asks first: one click must not arm a 1000-row deletion. */
const CONFIRM_SELECT_ALL_ABOVE = 100

export function SelectionBar({
  selection,
  noun,
  eligibleCount,
  busy,
  onDelete,
  children,
}: {
  selection: ReturnType<typeof useSelection>
  /** The particle-correct noun for the rows: "soal", "paket", "sesi". */
  noun: string
  eligibleCount: number
  busy: boolean
  onDelete: (ids: string[]) => Promise<BulkOutcome | null>
  /** Extra actions for this page (archive, retire), shown beside the delete. */
  children?: ReactNode
}) {
  const [confirming, setConfirming] = useState(false)
  const [confirmingAll, setConfirmingAll] = useState(false)
  const [outcome, setOutcome] = useState<BulkOutcome | null>(null)
  const hasSelection = selection.count > 0
  const selectAllNeedsConfirm = eligibleCount > CONFIRM_SELECT_ALL_ABOVE

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-primary-wash px-4 py-2.5">
        <p className="min-w-0 flex-1 text-md font-medium" role="status" aria-live="polite">
          {hasSelection ? `${selection.count} ${noun} dipilih` : `Pilih ${noun} untuk tindakan massal`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="quiet"
            onClick={() => (selectAllNeedsConfirm && !selection.allSelected ? setConfirmingAll(true) : selection.toggleAll())}
            disabled={eligibleCount === 0}
          >
            {selection.allSelected ? 'Batalkan pilihan' : `Pilih semua (${eligibleCount})`}
          </Button>
          {hasSelection ? (
            <Button size="sm" variant="quiet" onClick={selection.clear}>
              Batalkan pilihan
            </Button>
          ) : null}
          {children}
          <Button
            size="sm"
            variant="danger"
            disabled={!hasSelection || busy}
            reason={!hasSelection ? `Pilih minimal satu ${noun} dulu.` : undefined}
            onClick={() => setConfirming(true)}
          >
            <IconTrash size={15} />
            Hapus yang dipilih
          </Button>
        </div>
      </div>

      {outcome ? (
        <div className="border-b border-border p-3">
          <Notice tone={outcome.failed === 0 ? 'success' : 'warning'}>
            {outcome.deleted === 0
              ? `Tidak ada ${noun} yang terhapus.`
              : `${outcome.deleted} ${noun} dihapus.`}
            {outcome.failed > 0 ? ` ${outcome.failed} ${noun} gagal dihapus.` : ''}
          </Notice>
        </div>
      ) : null}

      <Dialog
        open={confirmingAll}
        title={`Pilih semua ${eligibleCount} ${noun}?`}
        onClose={() => setConfirmingAll(false)}
        footer={
          <>
            <Button variant="quiet" onClick={() => setConfirmingAll(false)}>
              Batal
            </Button>
            <Button
              onClick={() => {
                selection.toggleAll()
                setConfirmingAll(false)
              }}
            >
              Pilih semua
            </Button>
          </>
        }
      >
        <p className="text-base text-muted">
          Semua {eligibleCount} {noun} yang tampil akan terpilih. Hapus hanya setelah memeriksa jumlahnya.
        </p>
      </Dialog>

      <Dialog
        open={confirming}
        title={`Hapus ${selection.count} ${noun}?`}
        onClose={() => {
          if (!busy) setConfirming(false)
        }}
        footer={
          <>
            <Button variant="quiet" onClick={() => setConfirming(false)} disabled={busy}>
              Batal
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={async () => {
                const result = await onDelete(selection.ids)
                if (result !== null) {
                  setOutcome(result)
                  setConfirming(false)
                }
              }}
            >
              {busy ? 'Menghapus…' : `Hapus ${selection.count} ${noun}`}
            </Button>
          </>
        }
      >
        <p className="text-base text-muted">
          {selection.count} {noun} terpilih akan dihapus permanen dari database lokal ini. Tindakan ini tidak dapat
          dibatalkan.
        </p>
      </Dialog>
    </>
  )
}

/**
 * A checkbox sized for a row, with a label that names the row (never just "select").
 * @param {{checked: boolean, onChange: () => void, label: string, className?: string}} props
 */
export function RowCheckbox({ checked, onChange, label, className }: { checked: boolean; onChange: () => void; label: string; className?: string }) {
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      aria-label={label}
      className={`h-4 w-4 shrink-0 accent-[var(--primary)] ${className ?? ''}`}
    />
  )
}
