import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../data'
import type { BootstrapResponse, ScoreResult } from '../../types/contracts'
import { OutcomeView } from '../../shell/OutcomeView'
import { useApi } from '../shared/useApi'
import { ActionLink, ArrowLink, Badge, Figure, Mascot, Panel, Steps, buttonClass } from '../../ui/ui'
import { PageHeader } from '../../ui/page'
import { IconArrowUpRight, IconExam, IconSpark } from '../../ui/icons'
import { formatDate, markSeen, readLastResultPointer, readSeen, uidOf } from '../shared/format'

/**
 * Beranda (`/`) — what to do next, and where a returning learner stands (PAGE_SPECIFICATIONS §1).
 *
 * Desktop reads as three bands: the greeting, the primary start panel beside the next-step card,
 * then the standing (per-test accuracy, last session) in a metric rail. Every number below is a field
 * the analytics snapshot or the session result already returned; nothing is derived or ranked.
 */
export default function BerandaPage() {
  const shell = useApi<BootstrapResponse>(() => api.bootstrap(), [])
  const [last, setLast] = useState<ScoreResult | null>(null)
  const pointer = readLastResultPointer()
  const seen = readSeen()

  useEffect(() => {
    // The three starting steps show once; the flag is a plain boolean, no personal data.
    markSeen()
  }, [])

  useEffect(() => {
    if (!pointer) return
    let live = true
    api.sessionResult(pointer.sessionId).then((r) => {
      if (live && r.ok) setLast(r.data)
    })
    return () => {
      live = false
    }
  }, [pointer?.sessionId])

  return (
    <div className="animate-rise space-y-6">
      <PageHeader
        eyebrow="Beranda"
        title="Tryout SKD, satu langkah tiap hari"
        lead="Pilih tryout, kerjakan sesinya, lalu lihat hasil dan pembahasannya."
        actions={
          <ActionLink to="/tryout" size="lg">
            Mulai tryout
          </ActionLink>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] lg:items-stretch">
        <div className="flex flex-col gap-5">
          <OutcomeView state={shell.state} retry={shell.retry} loadingLines={4}>
            {(boot) => <StartPanel boot={boot} />}
          </OutcomeView>
          <ActionRow bankActive={shell.state.phase === 'done' && shell.state.outcome.kind === 'ok' ? shell.state.outcome.data.questionBankSummary.active : null} />
        </div>
        <div className="flex flex-col gap-5">
          {last ? <LastSession last={last} /> : <NoSessions />}
        </div>
      </div>

      {!seen && last === null ? (
        <Panel className="p-6 lg:p-7">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-xl">Cara memulai</h2>
              <p className="mt-0.5 text-base text-muted">Tiga langkah singkat sebelum sesi pertama.</p>
            </div>
            <Badge tone="accent" icon={<IconSpark size={13} />}>
              Sekali saja
            </Badge>
          </div>
          <div className="mt-5">
            <Steps
              items={[
                { title: 'Pilih tryout', body: 'Buka tab Tryout, lalu pilih tahun dan jalur yang tersedia.' },
                { title: 'Baca petunjuk dan mulai', body: 'Petunjuk menjelaskan apa yang berlaku dan apa yang belum.' },
                { title: 'Kerjakan dan kirim', body: 'Jawaban tersimpan saat kamu berpindah soal. Kirim setelah selesai.' },
              ]}
            />
          </div>
        </Panel>
      ) : null}
    </div>
  )
}

/**
 * The hero start panel: the one action that matters, the configuration it will use, and — when a
 * start is blocked — the exact reason instead of a disabled button with no explanation.
 */
function StartPanel({ boot }: { boot: BootstrapResponse }) {
  // Bootstrap carries no config list (decision B3): the start is gated by the bank's own active stock.
  const ready = boot.questionBankSummary.active > 0
  const bankEmpty = !ready
  // No config in the payload (B3), so the year and version chips have no value to show — the bank count stands alone.

  return (
    <Panel tone="wash" className="relative overflow-hidden p-6 lg:p-8">
      <Mascot size={132} className="pointer-events-none absolute -right-2 -top-3 opacity-90 lg:right-6 lg:top-8" />
      <div className="relative max-w-[38rem] lg:pr-40">
        <Badge tone="accent">Sesi berikutnya</Badge>
        <h2 className="mt-3 font-display text-[26px] font-bold leading-[1.15] tracking-[-0.02em] lg:text-[30px]">
          {ready ? 'Pilih tryout dan mulai sesi' : 'Tryout belum bisa dimulai'}
        </h2>
        <p className="mt-2 max-w-[48ch] text-md leading-relaxed text-muted">
          {ready
            ? 'Setiap tryout memakai aturan tahun dan jalur tertentu. Baca petunjuknya, lalu mulai saat siap.'
            : 'Kumpulan soal belum memiliki soal yang bisa dipakai. Tambahkan soal dengan AI atau tulis sendiri.'}
        </p>

        {ready ? (
          <div className="mt-5 flex flex-wrap gap-2">
            <ConfigChip label="Soal aktif" value={String(boot.questionBankSummary.active)} />
          </div>
        ) : null}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {ready ? (
            <ActionLink to="/tryout" size="lg">
              Pilih tryout
            </ActionLink>
          ) : bankEmpty ? (
            <>
              <Link to="/lainnya/generasi" className={buttonClass('secondary')}>
                Buat soal dengan AI
              </Link>
              <Link to="/lainnya/soal" className={buttonClass('quiet')}>
                Kumpulan soal
              </Link>
            </>
          ) : null}
        </div>
      </div>
    </Panel>
  )
}

/** One read-only configuration fact on the hero panel: a label and the contract value. */
function ConfigChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-baseline gap-2 rounded-full border border-border bg-surface/90 px-3 py-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <span className="font-semibold text-ink tabular-nums">{value}</span>
    </span>
  )
}

/** The primary learner entry: a full tryout, with active stock shown when known. */
function ActionRow({ bankActive }: { bankActive: number | null }) {
  return (
    <div className="grid gap-4">
      <ActionTile
        to="/tryout"
        icon={<IconExam size={22} />}
        title="Tryout penuh"
        body="Kerjakan satu sesi lengkap dan lihat hasil per bidang."
        foot={bankActive !== null ? `${bankActive} soal aktif` : undefined}
      />
    </div>
  )
}

/** A large clickable surface: icon, title, sentence, and an arrow that says it goes somewhere. */
function ActionTile({
  to,
  icon,
  title,
  body,
  foot,
}: {
  to: string
  icon: React.ReactNode
  title: string
  body: string
  foot?: string
}) {
  return (
    <Link
      to={to}
      className="group flex items-start gap-4 rounded-[24px] border border-border bg-surface p-5 shadow-panel transition-[box-shadow,transform,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-panel-hover"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-primary-wash text-primary-ink">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-lg font-semibold">{title}</span>
        <span className="mt-0.5 block text-base leading-relaxed text-muted">{body}</span>
        {foot ? <span className="mt-2 block text-sm font-medium text-muted">{foot}</span> : null}
      </span>
      <IconArrowUpRight size={18} className="mt-1 shrink-0 text-muted transition-colors group-hover:text-primary-ink" />
    </Link>
  )
}

/** Last scored session — the only history the frontend may reopen (GAP-F1). */
function LastSession({ last }: { last: ScoreResult }) {
  const when = uidOf(last.sessionId)
  return (
    <Panel className="flex flex-col p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg">Sesi terakhir</h2>
        {when ? <span className="text-sm text-muted">{formatDate(when)}</span> : null}
      </div>
      <div className="mt-3 flex-1">
        <Figure value={last.total.earned} unit={`dari ${last.total.possible} poin`} size="lg" />
      </div>
      <ArrowLink to={`/tryout/sesi/${last.sessionId}/hasil`} className="mt-4">
        Lihat hasilnya
      </ArrowLink>
    </Panel>
  )
}

/** No session yet: the empty state says what will appear here, not a zero. */
function NoSessions() {
  return (
    <Panel className="p-5">
      <h2 className="text-lg">Sesi terakhir</h2>
      <p className="mt-2 text-base leading-relaxed text-muted">
        Belum ada sesi yang dikerjakan. Setelah tryout pertama selesai, hasilnya bisa dibuka
        dari sini.
      </p>
    </Panel>
  )
}

