import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../../data'
import type { Acknowledgement, ConfigDeletionImpact, ExamConfig, ExamConfigDraft, EvidenceTier, ThresholdMode } from '../../types/contracts'
import { OutcomeView } from '../../shell/OutcomeView'
import { useApi } from '../shared/useApi'
import { actionMessage, useAction } from '../shared/useAction'
import { Badge, Button, Dialog, EmptyState, Field, Notice, Panel, buttonClass, controlClass } from '../../ui/ui'
import { ConfigStateBadge, PathwayBadge, tierLabel } from '../shared/badges'
import { BackLink } from '../../shell/Layout'
import { PageHeader } from '../../ui/page'
import { useFlash } from '../../state/shell'
import { IconAlert, IconArrowUpRight, IconCheckCircle, IconLock, IconShield, IconTrash } from '../../ui/icons'

/** Konfigurasi ujian — daftar (`/lainnya/ujian`), detail, buat — PAGE_SPECIFICATIONS §14. */

export function ConfigList() {
  const configs = useApi<ExamConfig[]>(() => api.examConfigs(), [])
  return (
    <div className="animate-rise space-y-5">
      <BackLink to="/lainnya">Lainnya</BackLink>
      <PageHeader
        eyebrow="Aturan & persetujuan"
        title="Konfigurasi ujian"
        lead="Aturan yang diikuti setiap tryout. Konfigurasi yang belum disetujui tidak bisa dinilai."
        actions={
          <Link to="/lainnya/ujian/baru" className={buttonClass('primary')}>
            Buat konfigurasi
          </Link>
        }
      />
      <OutcomeView state={configs.state} retry={configs.retry} loadingLines={3}>
        {(rows) =>
          rows.length === 0 ? (
            <EmptyState
              title="Belum ada konfigurasi"
              action={
                <Link to="/lainnya/ujian/baru" className={buttonClass('primary')}>
                  Buat konfigurasi
                </Link>
              }
            >
              Tanpa konfigurasi, tryout tidak bisa dinilai. Buat satu konfigurasi sementara lebih dulu.
            </EmptyState>
          ) : (
            <ul className="grid gap-4 md:grid-cols-2">
              {rows.map((c) => (
                <li key={c.id}>
                  <Link
                    to={`/lainnya/ujian/${c.id}`}
                    className="group flex h-full flex-col rounded-[24px] border border-border bg-surface p-5 shadow-panel transition-[box-shadow,transform,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-panel-hover"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="font-display text-lg">
                        {c.examYear} · {c.pathway === 'CPNS' ? 'CPNS' : 'Sekolah Kedinasan'}
                      </span>
                      <ConfigStateBadge config={c} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">v{c.configVersion}</Badge>
                      <PathwayBadge config={c} />
                    </div>
                    <p className="mt-3 line-clamp-2 flex-1 text-base leading-relaxed text-muted">{c.notice}</p>
                    {c.thresholds && c.thresholds.mode !== 'none' ? (
                      <p className="mt-3 border-t border-border pt-3 text-sm text-muted">
                        Ambang batas ditetapkan · {tierLabel(c.thresholds.source.tier)}
                      </p>
                    ) : (
                      <p className="mt-3 border-t border-border pt-3 text-sm text-muted">Tanpa ambang batas</p>
                    )}
                    <span className="mt-2 inline-flex items-center gap-1 text-base font-semibold text-primary-ink">
                      Buka konfigurasi
                      <IconArrowUpRight size={16} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </OutcomeView>
    </div>
  )
}

/** Detail + persetujuan + zona hapus (`/lainnya/ujian/:id`). */
export function ConfigDetail() {
  const { id = '' } = useParams()
  const config = useApi<ExamConfig>(() => api.examConfig(id), [id])
  return (
    <OutcomeView state={config.state} retry={config.retry}>
      {(c) => <DetailBody config={c} onChanged={config.setData} />}
    </OutcomeView>
  )
}

function DetailBody({ config, onChanged }: { config: ExamConfig; onChanged: (c: ExamConfig) => void }) {
  const needsApproval = config.state === 'provisional' && !config.approval
  const warnings = config.acknowledgements ?? []

  return (
    <div className="animate-rise space-y-5">
      <BackLink to="/lainnya/ujian">Konfigurasi ujian</BackLink>
      <PageHeader
        eyebrow={`${config.pathway === 'CPNS' ? 'CPNS' : 'Sekolah Kedinasan'} · v${config.configVersion}`}
        title={`${config.examYear} · ${config.pathway === 'CPNS' ? 'CPNS' : 'Sekolah Kedinasan'}`}
        actions={
          <>
            <ConfigStateBadge config={config} />
            <PathwayBadge config={config} />
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Notice tone="warning" title="Pemberitahuan">
            {config.notice}
          </Notice>

          <Panel className="p-6">
            <h2 className="inline-flex items-center gap-2 text-lg">
              <IconShield size={17} className="text-primary-ink" />
              Dasar hukum
            </h2>
            <ul className="mt-3 space-y-3 text-base">
              {config.regulatoryBasis.map((b) => (
                <li key={`${b.document}-${b.number}`} className="rounded-[12px] bg-surface-muted px-3.5 py-2.5">
                  <p className="font-medium">
                    {b.document} Nomor {b.number}
                  </p>
                  <p className="text-sm text-muted">
                    {tierLabel(b.tier)}
                    {b.scope ? ` · ${b.scope}` : ''}
                  </p>
                </li>
              ))}
              {config.regulatoryBasis.length === 0 ? (
                <li className="text-base text-muted">Tidak ada rujukan yang dilampirkan pada konfigurasi ini.</li>
              ) : null}
            </ul>
          </Panel>

          <Panel className="p-6">
            <h2 className="text-lg">Ambang batas</h2>
            {config.thresholds && config.thresholds.mode !== 'none' ? (
              <ul className="mt-3 grid gap-1.5 text-base sm:grid-cols-2">
                {config.thresholds.TWK !== undefined ? (
                  <li className="flex justify-between rounded-[10px] bg-surface-muted px-3 py-1.5">
                    <span>Wawasan Kebangsaan</span>
                    <strong className="tabular-nums">{config.thresholds.TWK}</strong>
                  </li>
                ) : null}
                {config.thresholds.TIU !== undefined ? (
                  <li className="flex justify-between rounded-[10px] bg-surface-muted px-3 py-1.5">
                    <span>Kemampuan Berpikir</span>
                    <strong className="tabular-nums">{config.thresholds.TIU}</strong>
                  </li>
                ) : null}
                {config.thresholds.TKP !== undefined ? (
                  <li className="flex justify-between rounded-[10px] bg-surface-muted px-3 py-1.5">
                    <span>Situasi dan Perilaku Kerja</span>
                    <strong className="tabular-nums">{config.thresholds.TKP}</strong>
                  </li>
                ) : null}
                {config.thresholds.total !== undefined ? (
                  <li className="flex justify-between rounded-[10px] bg-surface-muted px-3 py-1.5">
                    <span>Total</span>
                    <strong className="tabular-nums">{config.thresholds.total}</strong>
                  </li>
                ) : null}
              </ul>
            ) : (
              <p className="mt-1 text-base text-muted">Konfigurasi ini tidak menetapkan ambang batas.</p>
            )}
            {config.thresholds?.source ? (
              <p className="mt-3 text-sm text-muted">
                Sumber: {config.thresholds.source.document} {config.thresholds.source.number} ·{' '}
                {tierLabel(config.thresholds.source.tier)}
              </p>
            ) : null}
          </Panel>

          <DangerZone config={config} />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-6">
          <Panel className="p-5">
            <h2 className="text-lg">Persetujuan</h2>
            {config.approval ? (
              <p className="mt-1 inline-flex items-start gap-2 text-base leading-relaxed text-muted">
                <IconCheckCircle size={17} className="mt-0.5 shrink-0 text-success" />
                <span>
                  Disetujui pada {config.approval.approvedByUserAt.slice(0, 10)}. Setiap perubahan pada aturan akan
                  membatalkan persetujuan ini.
                </span>
              </p>
            ) : needsApproval ? (
              <>
                <p className="mt-1 inline-flex items-start gap-2 text-base leading-relaxed text-muted">
                  <IconLock size={17} className="mt-0.5 shrink-0" />
                  {/* AUD-75: an unapproved provisional config stays startable; only the verdict is withheld. */}
                  <span>Belum disetujui. Tryout tetap bisa dimulai, tetapi hasil tidak memuat lulus/tidak lulus.</span>
                </p>
                <ApproveDialog config={config} warnings={warnings} onApproved={onChanged} />
              </>
            ) : (
              <p className="mt-1 text-base text-muted">Konfigurasi ini tidak memerlukan persetujuan.</p>
            )}

            <dl className="mt-4 space-y-2 border-t border-border pt-3 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Versi aturan</dt>
                <dd className="font-medium tabular-nums">v{config.configVersion}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Versi penilaian</dt>
                <dd className="font-medium tabular-nums">v{config.scoringVersion}</dd>
              </div>
            </dl>
          </Panel>
        </aside>
      </div>
    </div>
  )
}

/**
 * The approve action. The checklist is exactly `config.acknowledgements` — the server's list, not a local copy — and
 * every id is sent back. An empty list means nothing needs acknowledging here.
 */
function ApproveDialog({ config, warnings, onApproved }: { config: ExamConfig; warnings: Acknowledgement[]; onApproved: (c: ExamConfig) => void }) {
  const [open, setOpen] = useState(false)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const action = useAction()
  const allChecked = warnings.length > 0 && warnings.every((w) => checked.has(w.id))

  /** Sends only what the contract takes: the config id and the server's own acknowledgement ids. */
  async function approve() {
    const done = await action.run(() => api.approveConfig(config.id, { configId: config.id, acknowledgedWarnings: warnings.map((w) => w.id) }))
    if (!done) return
    onApproved({
      ...config,
      approval: {
        configId: config.id,
        configVersion: config.configVersion,
        scoringVersion: config.scoringVersion,
        regulatoryBasisHash: '',
        approvedByUserAt: done.approvedByUserAt,
        approvedBy: '',
        acknowledgedWarnings: warnings.map((w) => w.id),
      },
    })
    setOpen(false)
  }

  return (
    <>
      {warnings.length === 0 ? (
        <Notice tone="info" className="mt-3">
          Tidak ada peringatan yang perlu dicentang untuk konfigurasi ini. Statusnya bukan sementara.
        </Notice>
      ) : (
        <Button className="mt-3 w-full" onClick={() => setOpen(true)}>
          Tinjau persetujuan
        </Button>
      )}
      <Dialog
        open={open}
        title="Setujui konfigurasi sementara?"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Batal
            </Button>
            <Button
              onClick={() => void approve()}
              disabled={action.busy || !allChecked}
              reason={allChecked ? undefined : 'Centang semua peringatan dulu.'}
            >
              {action.busy ? 'Menyimpan…' : 'Setujui'}
            </Button>
          </>
        }
      >
        <p className="text-base">
          Aturan ini masih sementara. Dengan menyetujui, kamu menyatakan sudah membaca semua peringatan berikut.
          Persetujuan bisa dibatalkan dengan mengubah konfigurasi.
        </p>
        <ul className="mt-3 space-y-2">
          {warnings.map((w) => (
            <li key={w.id}>
              <label className="flex min-h-10 cursor-pointer items-start gap-2.5 rounded-[12px] border border-border px-3 py-2 text-base hover:bg-surface-muted">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4"
                  checked={checked.has(w.id)}
                  onChange={(e) =>
                    setChecked((prev) => {
                      const next = new Set(prev)
                      if (e.target.checked) next.add(w.id)
                      else next.delete(w.id)
                      return next
                    })
                  }
                />
                <span>
                  <span className="font-semibold tabular-nums">{w.id}</span> — {w.text}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {action.failure ? (
          <div className="mt-3">
            <Notice tone="danger">{actionMessage(action.failure)}</Notice>
          </div>
        ) : null}
      </Dialog>
    </>
  )
}

/**
 * The destructive area at the bottom of the detail page. The impact is `GET /exam-configs/:id/deletion-impact`,
 * read when the confirm dialog opens; the button is disabled while the server says `deletable: false` and the
 * blockers are the reason. Deleting never navigates on failure.
 */
function DangerZone({ config }: { config: ExamConfig }) {
  const navigate = useNavigate()
  const flash = useFlash()
  const [open, setOpen] = useState(false)
  const impact = useApi<ConfigDeletionImpact>(() => api.configDeletionImpact(config.id), [config.id, open])
  const action = useAction()
  const loading = impact.state.phase === 'loading'
  const data = impact.state.phase === 'done' && impact.state.outcome.kind === 'ok' ? impact.state.outcome.data : null
  const reason = loading ? 'Memuat dampak penghapusan…' : data && !data.deletable ? data.blockers.map((b) => b.message).join(' ') : undefined

  /** Runs the delete; on success leaves the page, on failure stays and states the server's reason. */
  async function confirm() {
    const done = await action.run(() => api.deleteExamConfig(config.id))
    if (!done) return
    flash({ kind: 'info', text: 'Konfigurasi dihapus.' })
    navigate('/lainnya/ujian')
  }

  return (
    <Panel className="border-danger/40 p-6 shadow-none">
      <h2 className="inline-flex items-center gap-2 text-lg text-danger">
        <IconAlert size={18} />
        Zona bahaya
      </h2>
      <p className="mt-1.5 text-base leading-relaxed text-muted">
        Menghapus konfigurasi {config.id} tidak bisa dibatalkan. Dasar hukum dan ambang batasnya ikut terhapus; sesi
        yang sudah dinilai tidak diubah.
      </p>
      <div className="mt-3 space-y-2" aria-live="polite">
        <p className="text-sm text-muted">
          {loading
            ? 'Memeriksa dampak penghapusan…'
            : data
              ? `Akan terhapus: ${data.impact.basisRefsRemoved} rujukan dasar hukum, ${data.impact.thresholdsRemoved} set ambang batas.`
              : null}
        </p>
        {data?.blockers.length ? (
          <ul className="space-y-1.5">
            {data.blockers.map((b) => (
              <li key={b.reason} className="flex items-start gap-2 text-base">
                <IconLock size={16} className="mt-0.5 shrink-0 text-muted" />
                <span>{b.message}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {action.failure ? <Notice tone="danger">{actionMessage(action.failure)}</Notice> : null}
      </div>
      <Button
        variant="danger"
        className="mt-4"
        onClick={() => setOpen(true)}
        disabled={action.busy || loading || !data?.deletable}
        reason={reason}
      >
        <IconTrash size={17} />
        Hapus konfigurasi
      </Button>

      <Dialog
        open={open}
        title="Hapus konfigurasi ini?"
        onClose={() => {
          if (action.busy) return
          setOpen(false)
          action.clear()
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={action.busy}>
              Batal
            </Button>
            <Button variant="danger" onClick={() => void confirm()} disabled={action.busy || !data?.deletable}>
              {action.busy ? 'Menghapus…' : 'Hapus permanen'}
            </Button>
          </>
        }
      >
        <p className="text-base">
          <span className="font-semibold">{config.id}</span> — {config.notice}
        </p>
        <p className="mt-2 text-base">Yang ikut terhapus: {data?.impact.basisRefsRemoved ?? 0} rujukan dasar hukum dan {data?.impact.thresholdsRemoved ?? 0} set ambang batas.</p>
        {data && data.blockers.length > 0 ? (
          <div className="mt-3">
            <Notice tone="danger">{data.blockers.map((b) => b.message).join(' ')}</Notice>
          </div>
        ) : null}
        {action.failure ? (
          <div className="mt-3">
            <Notice tone="danger">{actionMessage(action.failure)}</Notice>
          </div>
        ) : null}
      </Dialog>
    </Panel>
  )
}

/* ── Create (`/lainnya/ujian/baru`) ─────────────────────────────────────────────────── */

const THRESHOLD_MODES: Array<{ value: ThresholdMode | 'none'; label: string; keys: Array<'TWK' | 'TIU' | 'TKP' | 'total'> }> = [
  { value: 'none', label: 'Tanpa ambang batas', keys: [] },
  { value: 'per_subtest_only', label: 'Per subtes saja', keys: ['TWK', 'TIU', 'TKP'] },
  { value: 'total_only', label: 'Total saja', keys: ['total'] },
  { value: 'per_subtest_and_total', label: 'Per subtes dan total', keys: ['TWK', 'TIU', 'TKP', 'total'] },
]

const THRESHOLD_LABEL = { TWK: 'Wawasan Kebangsaan', TIU: 'Kemampuan Berpikir', TKP: 'Situasi dan Perilaku Kerja', total: 'Total' } as const

const TIERS: EvidenceTier[] = ['VERIFIED-2026', 'VERIFIED-CURRENT', 'HISTORICAL', 'VERIFIED-ABSENCE', 'UNVERIFIED']

type BasisRow = { document: string; number: string; tier: EvidenceTier; examYear: string; scope: string; sourceUrl: string }
type TextFields = Record<string, string>

const emptyBasis = (examYear: number): BasisRow => ({ document: '', number: '', tier: 'UNVERIFIED', examYear: String(examYear), scope: '', sourceUrl: '' })

/**
 * `POST /exam-configs`. The body carries exactly the documented fields; `acknowledgedWarnings` is the checked
 * acknowledgement ids. Nothing here computes a score or a threshold — it only transcribes what was typed.
 */
export function ConfigCreate() {
  const navigate = useNavigate()
  const action = useAction()
  const warnings = useApi<Acknowledgement[]>(async () => {
    const res = await api.examConfig('skd-cpns-2026-provisional')
    return res.ok ? { ok: true, data: res.data.acknowledgements ?? [] } : res
  }, [])
  const [text, setText] = useState<TextFields>({
    id: '',
    examYear: '2026',
    durationMinutes: '',
    twk: '',
    tiu: '',
    tkp: '',
    weightTwk: '',
    weightTiu: '',
    tkpMin: '',
    tkpMax: '',
    maxScore: '',
    scoringVersion: '1',
    notice: '',
  })
  const [mode, setMode] = useState<ThresholdMode | 'none'>('none')
  const [thresholdValues, setThresholdValues] = useState<Record<string, string>>({})
  const [basis, setBasis] = useState<BasisRow[]>([emptyBasis(2026)])
  const [checked, setChecked] = useState<Set<string>>(new Set())

  const set = (key: string) => (value: string) => setText((prev) => ({ ...prev, [key]: value }))
  const digits = (key: string) => (value: string) => set(key)(value.replace(/\D/g, ''))
  const required = ['id', 'examYear', 'twk', 'tiu', 'tkp', 'weightTwk', 'weightTiu', 'tkpMin', 'tkpMax', 'maxScore', 'scoringVersion', 'notice']
  const thresholdKeys = THRESHOLD_MODES.find((m) => m.value === mode)?.keys ?? []
  const warningList = warnings.state.phase === 'done' && warnings.state.outcome.kind === 'ok' ? warnings.state.outcome.data : []
  const complete =
    warnings.state.phase === 'done'
    && warnings.state.outcome.kind === 'ok'
    && required.every((k) => text[k].trim() !== '')
    && thresholdKeys.every((k) => /^\d+$/.test(thresholdValues[k] ?? ''))
    && warningList.every((w) => checked.has(w.id))

  /** Builds the documented body; an empty acknowledgement set is sent as `[]`, which the server refuses alone. */
  function buildBody(): ExamConfigDraft {
    return {
      id: text.id.trim(),
      examYear: Number(text.examYear),
      state: 'provisional',
      durationMinutes: text.durationMinutes === '' ? null : Number(text.durationMinutes),
      counts: { twk: Number(text.twk), tiu: Number(text.tiu), tkp: Number(text.tkp) },
      weights: { twk: Number(text.weightTwk), tiu: Number(text.weightTiu), tkpMin: Number(text.tkpMin), tkpMax: Number(text.tkpMax) },
      maxScore: Number(text.maxScore),
      scoringVersion: Number(text.scoringVersion),
      thresholds:
        mode === 'none'
          ? { mode }
          : { mode, ...Object.fromEntries(thresholdKeys.map((k) => [k, Number(thresholdValues[k])])) },
      basisRefs: basis
        .filter((b) => b.document.trim() !== '' || b.number.trim() !== '')
        .map((b) => ({
          document: b.document.trim(),
          number: b.number.trim(),
          tier: b.tier,
          pathway: 'CPNS' as const,
          examYear: Number(b.examYear),
          scope: b.scope.trim(),
          sourceUrl: b.sourceUrl.trim(),
        })),
      notice: text.notice.trim(),
      acknowledgedWarnings: warningList.filter((w) => checked.has(w.id)).map((w) => w.id),
    }
  }

  async function submit() {
    const created = await action.run(() => api.createExamConfig(buildBody()))
    if (created) navigate(`/lainnya/ujian/${created.id}`)
  }

  const num = (key: string, label: string, hint?: string) => (
    <Field key={key} label={label} hint={hint} error={action.fieldErrors[key]}>
      {({ id, invalid }) => (
        <input
          id={id}
          inputMode="numeric"
          value={text[key]}
          onChange={(e) => digits(key)(e.target.value)}
          className={`${controlClass(invalid)} tabular-nums`}
        />
      )}
    </Field>
  )

  return (
    <div className="animate-rise mx-auto max-w-page space-y-5">
      <BackLink to="/lainnya/ujian">Konfigurasi ujian</BackLink>
      <PageHeader
        eyebrow="Aturan & persetujuan"
        title="Buat konfigurasi"
        lead="Konfigurasi baru selalu disimpan sebagai versi sementara dan perlu ditinjau serta disetujui sendiri. Nilai yang belum punya dasar hukum wajib diketahui lewat peringatan di bawah."
      />

      <Panel as="form" className="space-y-6 p-6">
        <section aria-labelledby="identitas" className="space-y-3">
          <h2 id="identitas" className="text-lg">Identitas</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Id konfigurasi" hint="Huruf, angka, dan tanda hubung. Tidak bisa diubah setelah dibuat." error={action.fieldErrors.id}>
              {({ id, invalid }) => (
                <input id={id} value={text.id} onChange={(e) => set('id')(e.target.value)} className={controlClass(invalid)} />
              )}
            </Field>
            {num('examYear', 'Tahun ujian')}
            {num('durationMinutes', 'Durasi (menit)', 'Kosongkan bila durasi belum ditetapkan.')}
          </div>
          <Field label="Pemberitahuan" hint="Satu kalimat tentang aturan yang dipakai konfigurasi ini." error={action.fieldErrors.notice}>
            {({ id, invalid }) => (
              <textarea
                id={id}
                rows={2}
                value={text.notice}
                onChange={(e) => set('notice')(e.target.value)}
                className={`${controlClass(invalid)} py-2.5`}
              />
            )}
          </Field>
        </section>

        <section aria-labelledby="soal" className="space-y-3 border-t border-border pt-5">
          <h2 id="soal" className="text-lg">Jumlah soal</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {num('twk', 'TWK')}
            {num('tiu', 'TIU')}
            {num('tkp', 'TKP')}
          </div>
        </section>

        <section aria-labelledby="bobot" className="space-y-3 border-t border-border pt-5">
          <h2 id="bobot" className="text-lg">Bobot dan skor</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {num('weightTwk', 'Bobot TWK')}
            {num('weightTiu', 'Bobot TIU')}
            {num('tkpMin', 'Bobot TKP minimum')}
            {num('tkpMax', 'Bobot TKP maksimum')}
            {num('maxScore', 'Skor maksimum')}
            {num('scoringVersion', 'Versi penilaian')}
          </div>
        </section>

        <section aria-labelledby="ambang" className="space-y-3 border-t border-border pt-5">
          <h2 id="ambang" className="text-lg">Ambang batas</h2>
          <Field label="Jenis ambang batas">
            {({ id }) => (
              <select id={id} value={mode} onChange={(e) => setMode(e.target.value as ThresholdMode | 'none')} className={`${controlClass()} py-2.5`}>
                {THRESHOLD_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {thresholdKeys.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {thresholdKeys.map((k) => (
                <Field key={k} label={THRESHOLD_LABEL[k]} error={action.fieldErrors[`thresholds.${k}`]}>
                  {({ id, invalid }) => (
                    <input
                      id={id}
                      inputMode="numeric"
                      value={thresholdValues[k] ?? ''}
                      onChange={(e) => setThresholdValues((prev) => ({ ...prev, [k]: e.target.value.replace(/\D/g, '') }))}
                      className={`${controlClass(invalid)} tabular-nums`}
                    />
                  )}
                </Field>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">Konfigurasi tanpa ambang batas tidak menghasilkan putusan kelulusan.</p>
          )}
        </section>

        <section aria-labelledby="dasar" className="space-y-3 border-t border-border pt-5">
          <h2 id="dasar" className="text-lg">Dasar hukum</h2>
          {basis.map((row, i) => (
            <fieldset key={i} className="space-y-3 rounded-[16px] border border-border p-4">
              <legend className="px-1 text-sm font-semibold">Rujukan {i + 1}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Dokumen" error={action.fieldErrors[`basisRefs.${i}.document`]}>
                  {({ id, invalid }) => (
                    <input id={id} value={row.document} onChange={(e) => setBasis((prev) => prev.map((b, j) => (j === i ? { ...b, document: e.target.value } : b)))} className={controlClass(invalid)} />
                  )}
                </Field>
                <Field label="Nomor" error={action.fieldErrors[`basisRefs.${i}.number`]}>
                  {({ id, invalid }) => (
                    <input id={id} value={row.number} onChange={(e) => setBasis((prev) => prev.map((b, j) => (j === i ? { ...b, number: e.target.value } : b)))} className={controlClass(invalid)} />
                  )}
                </Field>
                <Field label="Tingkat bukti">
                  {({ id }) => (
                    <select id={id} value={row.tier} onChange={(e) => setBasis((prev) => prev.map((b, j) => (j === i ? { ...b, tier: e.target.value as EvidenceTier } : b)))} className={`${controlClass()} py-2.5`}>
                      {TIERS.map((t) => (
                        <option key={t} value={t}>
                          {tierLabel(t)}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <Field label="Tahun ujian rujukan">
                  {({ id }) => (
                    <input
                      id={id}
                      inputMode="numeric"
                      value={row.examYear}
                      onChange={(e) => setBasis((prev) => prev.map((b, j) => (j === i ? { ...b, examYear: e.target.value.replace(/\D/g, '') } : b)))}
                      className={`${controlClass()} tabular-nums`}
                    />
                  )}
                </Field>
                <Field label="Cakupan" className="sm:col-span-2">
                  {({ id }) => (
                    <input id={id} value={row.scope} onChange={(e) => setBasis((prev) => prev.map((b, j) => (j === i ? { ...b, scope: e.target.value } : b)))} className={controlClass()} />
                  )}
                </Field>
                <Field label="Tautan sumber" className="sm:col-span-2">
                  {({ id }) => (
                    <input id={id} type="url" value={row.sourceUrl} onChange={(e) => setBasis((prev) => prev.map((b, j) => (j === i ? { ...b, sourceUrl: e.target.value } : b)))} className={controlClass()} />
                  )}
                </Field>
              </div>
              {basis.length > 1 ? (
                <Button variant="quiet" size="sm" onClick={() => setBasis((prev) => prev.filter((_, j) => j !== i))}>
                  Hapus rujukan ini
                </Button>
              ) : null}
            </fieldset>
          ))}
          <Button variant="secondary" size="sm" onClick={() => setBasis((prev) => [...prev, emptyBasis(Number(text.examYear) || 2026)])}>
            Tambah rujukan
          </Button>
        </section>

        <section aria-labelledby="peringatan" className="space-y-3 border-t border-border pt-5">
          <h2 id="peringatan" className="text-lg">Peringatan yang dipahami</h2>
          <OutcomeView state={warnings.state} retry={warnings.retry} loadingLines={2}>
            {(list) =>
              list.length === 0 ? (
                <p className="text-sm text-muted">Tidak ada peringatan yang perlu dicentang.</p>
              ) : (
                <ul className="space-y-2">
                  {list.map((w) => (
                    <li key={w.id}>
                      <label className="flex min-h-10 cursor-pointer items-start gap-2.5 rounded-[12px] border border-border px-3 py-2 text-sm hover:bg-surface-muted">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={checked.has(w.id)}
                          onChange={(e) =>
                            setChecked((prev) => {
                              const next = new Set(prev)
                              if (e.target.checked) next.add(w.id)
                              else next.delete(w.id)
                              return next
                            })
                          }
                        />
                        <span>
                          <span className="font-semibold tabular-nums">{w.id}</span> — {w.text}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )
            }
          </OutcomeView>
          {action.failure ? <Notice tone="danger">{actionMessage(action.failure)}</Notice> : null}
        </section>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-5">
          <Link to="/lainnya/ujian" className={buttonClass('secondary')}>
            Batal
          </Link>
          <Button
            onClick={() => void submit()}
            disabled={action.busy || !complete}
            reason={complete ? undefined : 'Lengkapi isian wajib dan centang semua peringatan.'}
          >
            {action.busy ? 'Menyimpan…' : 'Simpan sebagai sementara'}
          </Button>
        </div>
      </Panel>
    </div>
  )
}
