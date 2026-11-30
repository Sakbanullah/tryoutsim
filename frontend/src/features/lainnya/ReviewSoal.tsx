import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../data'
import type { Question, QuestionReport } from '../../types/contracts'
import { OutcomeView } from '../../shell/OutcomeView'
import { useApi } from '../shared/useApi'
import { actionMessage, useAction } from '../shared/useAction'
import { formatDate } from '../shared/format'
import { labelOf } from '../shared/taxonomy'
import { Badge, Button, Dialog, EmptyState, Notice, Panel } from '../../ui/ui'
import { PageHeader } from '../../ui/page'
import { IconChevronRight, IconRefresh } from '../../ui/icons'

/**
 * Review Soal (`/lainnya/review`) — PAGE_SPECIFICATIONS §12.
 * Two queues: reported questions awaiting a decision, and questions currently quarantined. The batch
 * sampling queue is gone with the sampling workflow (AUD-95): generated questions enter the bank directly.
 */
export default function ReviewSoal() {
  const reports = useApi<QuestionReport[]>(() => api.questionReports(), [])
  const quarantined = useApi<Question[]>(() => api.questions({ lifecycle: 'quarantined' }), [])

  const reloadAll = () => {
    reports.retry()
    quarantined.retry()
  }

  return (
    <div className="animate-rise space-y-6">
      <PageHeader
        eyebrow="Kelola"
        title="Review soal"
        lead="Tindak lanjuti yang ditandai aplikasi: soal yang dilaporkan dan soal dalam karantina."
        actions={
          <Button variant="secondary" onClick={reloadAll}>
            <IconRefresh size={17} />
            Muat ulang
          </Button>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:items-start">
        <div className="space-y-6">
          <section aria-labelledby="quarantine-title">
            <h2 id="quarantine-title" className="mb-3 text-xl">
              Karantina
            </h2>
            <OutcomeView state={quarantined.state} retry={quarantined.retry} loadingLines={3}>
              {(rows) =>
                rows.length === 0 ? (
                  <EmptyState title="Tidak ada soal dalam karantina" action={<Link className="font-semibold text-primary-ink underline" to="/lainnya/soal?lifecycle=quarantined">Lihat di kumpulan soal</Link>}>
                    Soal dikarantina ketika ada laporan kritis atau ditemukan cacat.
                  </EmptyState>
                ) : (
                  <ul className="divide-y divide-border rounded-[16px] border border-border bg-surface">
                    {rows.map((q) => (
                      <li key={q.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                          <p className="truncate text-md font-medium">{q.stem}</p>
                          <p className="mt-0.5 text-sm text-muted">
                            {q.test} · {labelOf(q.competencyId)}
                          </p>
                        </div>
                        <Link
                          to={`/lainnya/soal/${q.id}`}
                          className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-primary-ink underline"
                        >
                          Perbaiki
                          <IconChevronRight size={15} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )
              }
            </OutcomeView>
          </section>
        </div>

        <section aria-labelledby="reports-title">
          <h2 id="reports-title" className="mb-3 text-xl">
            Laporan soal
          </h2>
          <OutcomeView state={reports.state} retry={reports.retry} loadingLines={4}>
            {(rows) =>
              rows.length === 0 ? (
                <EmptyState title="Tidak ada laporan" action={<Link className="font-semibold text-primary-ink underline" to="/lainnya/soal">Buka kumpulan soal</Link>}>
                  Laporan dari halaman hasil atau kumpulan soal muncul di sini.
                </EmptyState>
              ) : (
                <ul className="space-y-3">
                  {rows.map((r) => (
                    <li key={r.id}>
                      <ReportRow report={r} onDecided={() => { reports.retry(); quarantined.retry() }} />
                    </li>
                  ))}
                </ul>
              )
            }
          </OutcomeView>
        </section>
      </div>
    </div>
  )
}

/* ── One report: excerpt, severity, then the final decision ─────────────────────────── */

/**
 * A report row. `repaired` opens the question editor, as the page spec says; `withdrawn` and
 * `rejected` are recorded directly. The decision is confirmed in a dialog that states what it means.
 */
function ReportRow({ report, onDecided }: { report: QuestionReport; onDecided: () => void }) {
  const [pending, setPending] = useState<'repaired' | 'withdrawn' | 'rejected' | null>(null)
  const action = useAction()

  async function decide(decision: 'repaired' | 'withdrawn' | 'rejected') {
    const done = await action.run(() => api.decideReport(report.id, { decision }))
    if (done) {
      setPending(null)
      onDecided()
    }
  }

  return (
    <Panel className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={`/lainnya/soal/${report.questionId}`} className="block truncate text-md font-semibold underline decoration-border-strong underline-offset-2 hover:text-primary-ink">
            {report.questionId}
          </Link>
          <p className="mt-1 text-base leading-relaxed">{report.note}</p>
        </div>
        <Badge tone={report.severity === 'critical' ? 'danger' : report.severity === 'major' ? 'warning' : 'neutral'}>
          {report.severity === 'critical' ? 'Kritis' : report.severity === 'major' ? 'Penting' : 'Ringan'}
        </Badge>
      </div>
      <p className="mt-2 text-sm text-muted">
        {report.category} · versi {report.targetContentVersion} · {formatDate(report.createdAt)}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => setPending('repaired')}>
          Sudah diperbaiki
        </Button>
        <Button size="sm" variant="quiet" onClick={() => setPending('withdrawn')}>
          Tarik laporan
        </Button>
        <Button size="sm" variant="quiet" onClick={() => setPending('rejected')}>
          Tolak laporan
        </Button>
      </div>

      <Dialog
        open={pending !== null}
        title={
          pending === 'repaired' ? 'Buka editor soal?' : pending === 'withdrawn' ? 'Tarik laporan ini?' : 'Tolak laporan ini?'
        }
        onClose={() => { setPending(null); action.clear() }}
        footer={
          pending === 'repaired' ? (
            <Link
              to={`/lainnya/soal/${report.questionId}`}
              className="inline-flex min-h-[46px] items-center rounded-[14px] bg-primary px-5 text-md font-semibold text-white hover:bg-primary-hover"
            >
              Buka soal
            </Link>
          ) : (
            <Button
              variant={pending === 'rejected' ? 'danger' : 'primary'}
              disabled={action.busy}
              onClick={() => pending && void decide(pending)}
            >
              {action.busy ? 'Menyimpan…' : 'Ya, lanjutkan'}
            </Button>
          )
        }
      >
        <p>
          {pending === 'repaired'
            ? 'Laporan tercatat diperbaiki. Soal yang sudah diperbaiki mendapat versi baru dan perlu ditinjau ulang.'
            : pending === 'withdrawn'
              ? 'Pelapor menarik laporan. Soal tidak berubah.'
              : 'Laporan ditolak sebagai tidak beralasan. Soal tidak berubah.'}
        </p>
        {action.failure ? (
          <Notice tone="danger" className="mt-3">
            {actionMessage(action.failure)}
          </Notice>
        ) : null}
      </Dialog>
    </Panel>
  )
}
