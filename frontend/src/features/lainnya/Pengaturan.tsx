import { useEffect, useState } from 'react'
import type { BackupRecord, BackupSettings, RestoreValidation } from '../../types/contracts'
import { api } from '../../data'
import { useApi } from '../shared/useApi'
import { actionMessage, useAction } from '../shared/useAction'
import { formatDate } from '../shared/format'
import { Badge, Button, Field, Notice, Panel, buttonClass, controlClass } from '../../ui/ui'
import { Block, PageHeader } from '../../ui/page'
import { IconDownload, IconShield } from '../../ui/icons'
import { FONT_SCALE_LABEL, FONT_SCALES, DEFAULT_FONT_SCALE, useFontScale } from '../../state/fontScale'

/**
 * Pengaturan (`/lainnya/pengaturan`) — PAGE_SPECIFICATIONS §18; rules in DEPLOYMENT_AND_BACKUP §2–§3.
 * Backup settings, the verified-run history and the restore wizard read the backend contracts directly;
 * a restore is destructive, so its button stays disabled until the archive validates and the user ticks
 * the explicit confirmation.
 */
export default function Pengaturan() {
  return (
    <div className="animate-rise space-y-6">
      <PageHeader
        eyebrow="Pengaturan"
        title="Pengaturan"
        lead="Pengaturan bacaan dan data aplikasi di perangkat ini."
      />
      <TextSizeBlock />
      <BackupBlock />
      <RestoreBlock />
    </div>
  )
}

/* ── Backup ─────────────────────────────────────────────────────────────────────────── */

/** A byte count in the unit a person reads. */
function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function BackupBlock() {
  const loaded = useApi<BackupSettings>(() => api.backupSettings(), [])
  const runs = useApi<BackupRecord[]>(() => api.backups(), [])
  const save = useAction()
  const run = useAction()
  const [form, setForm] = useState<BackupSettings | null>(null)
  const [flash, setFlash] = useState<string | null>(null)

  useEffect(() => {
    if (loaded.state.phase === 'done' && loaded.state.outcome.kind === 'ok') setForm(loaded.state.outcome.data)
  }, [loaded.state])

  if (loaded.state.phase === 'loading' || form === null) {
    return (
      <Block title="Cadangan" hint="Arsip basis data yang sudah diverifikasi, disimpan di folder pilihanmu.">
        <Panel tone="muted" className="p-4 text-muted">
          Memuat pengaturan cadangan…
        </Panel>
      </Block>
    )
  }
  if (loaded.state.outcome.kind !== 'ok') {
    return (
      <Block title="Cadangan">
        <Notice tone="danger" title="Pengaturan cadangan tidak bisa dimuat">
          {actionMessage(loaded.state.outcome) ?? 'Coba muat ulang halaman ini.'}
        </Notice>
      </Block>
    )
  }

  const list = runs.state.phase === 'done' && runs.state.outcome.kind === 'ok' ? runs.state.outcome.data : []

  return (
    <Block
      title="Cadangan"
      hint="Satu arsip berisi seluruh data. Kunci API tidak ikut; masukkan ulang setelah memulihkan di perangkat lain."
    >
      <Panel className="space-y-5 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Folder cadangan" error={save.fieldErrors.folder} className="sm:col-span-2" hint="Jalur absolut yang sudah ada dan bisa ditulis.">
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="text"
                value={form.folder}
                onChange={(event) => setForm({ ...form, folder: event.target.value })}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                className={`${controlClass(invalid)} h-11`}
                spellCheck={false}
              />
            )}
          </Field>
          <Field label="Simpan cadangan terakhir" error={save.fieldErrors.keepLastN} hint="1–365 arsip otomatis.">
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="number"
                min={1}
                max={365}
                value={form.keepLastN}
                onChange={(event) => setForm({ ...form, keepLastN: Number(event.target.value) })}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                className={`${controlClass(invalid)} h-11`}
              />
            )}
          </Field>
          <Field label="Hapus otomatis setelah (hari)" error={save.fieldErrors.maxAgeDays} hint="1–3650 hari.">
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="number"
                min={1}
                max={3650}
                value={form.maxAgeDays}
                onChange={(event) => setForm({ ...form, maxAgeDays: Number(event.target.value) })}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                className={`${controlClass(invalid)} h-11`}
              />
            )}
          </Field>
        </div>
        <p className="text-sm text-muted">Data aplikasi: <span className="font-mono text-ink">{form.dataLocation}</span></p>

        {save.failure ? <Notice tone="danger">{actionMessage(save.failure)}</Notice> : null}
        {flash ? <Notice tone="success">{flash}</Notice> : null}

        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button
            variant="secondary"
            disabled={save.busy}
            onClick={async () => {
              setFlash(null)
              const saved = await save.run(() => api.saveBackupSettings(form))
              if (saved) setFlash('Pengaturan cadangan disimpan.')
            }}
          >
            Simpan pengaturan
          </Button>
          <Button
            disabled={run.busy}
            onClick={async () => {
              setFlash(null)
              const record = await run.run(() => api.runBackup())
              if (record) {
                setFlash(record.status === 'succeeded' ? `Cadangan terverifikasi: ${formatSize(record.sizeBytes)}.` : `Cadangan gagal: ${record.reason ?? 'tidak diketahui'}.`)
                runs.retry()
              }
            }}
          >
            <IconDownload size={18} className="mr-2" />
            {run.busy ? 'Mencadangkan…' : 'Cadangkan sekarang'}
          </Button>
        </div>
        {run.failure ? <Notice tone="danger">{actionMessage(run.failure)}</Notice> : null}

        <div className="border-t border-border pt-4">
          <h3 className="text-lg">Riwayat cadangan</h3>
          {list.length === 0 ? (
            <p className="mt-2 text-muted">Belum ada cadangan. Jalankan satu kali untuk memastikan folder ini bekerja.</p>
          ) : (
            <ul className="mt-2 divide-y divide-border">
              {list.slice(0, 5).map((record) => (
                <li key={record.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="text-sm">{formatDate(record.createdAt)}</span>
                  <span className="flex items-center gap-3 text-sm text-muted">
                    {record.status === 'succeeded' ? formatSize(record.sizeBytes) : record.reason}
                    <Badge tone={record.status === 'succeeded' ? 'success' : 'warning'}>
                      {record.status === 'succeeded' ? 'Berhasil' : 'Gagal'}
                    </Badge>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
    </Block>
  )
}

/* ── Restore ────────────────────────────────────────────────────────────────────────── */

function RestoreBlock() {
  const [archivePath, setArchivePath] = useState('')
  const [validation, setValidation] = useState<RestoreValidation | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const check = useAction()
  const restore = useAction()
  const [done, setDone] = useState<string | null>(null)

  return (
    <Block
      title="Pulihkan dari arsip"
      hint="Mengganti seluruh data saat ini. Kunci API tidak ikut dipulihkan."
    >
      <Panel className="space-y-4 p-5">
        <Notice tone="warning" title="Tindakan ini mengganti data">
          Sebelum memulihkan, aplikasi menyimpan salinan data saat ini. Setelah selesai, muat ulang halaman dan
          periksa kembali kunci API setiap penyedia.
        </Notice>

        <Field label="Berkas arsip" hint="Jalur lengkap ke berkas .sql hasil pencadangan.">
          {({ id, describedBy }) => (
            <input
              id={id}
              type="text"
              value={archivePath}
              onChange={(event) => {
                setArchivePath(event.target.value)
                setValidation(null)
                setConfirmed(false)
              }}
              aria-describedby={describedBy}
              className={`${controlClass()} h-11`}
              spellCheck={false}
            />
          )}
        </Field>

        {check.failure ? <Notice tone="danger">{actionMessage(check.failure)}</Notice> : null}
        {validation ? (
          <div>
            <Notice tone={validation.compatible ? 'success' : 'danger'}>
              {validation.compatible
                ? `Arsip kompatibel dengan skema saat ini (versi arsip ${validation.schemaVersion}).`
                : 'Arsip belum bisa dipulihkan; periksa hasil pemeriksaan di bawah.'}
            </Notice>
            <ul className="mt-2 space-y-1 text-sm">
              {validation.checks.map((entry) => (
                <li key={entry.name} className="flex gap-2">
                  <span aria-hidden="true">{entry.passed ? '✓' : '✗'}</span>
                  <span>
                    <span className="font-medium">{entry.name}</span>
                    {entry.message ? ` — ${entry.message}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            disabled={check.busy || archivePath.trim() === ''}
            onClick={async () => {
              setDone(null)
              setConfirmed(false)
              const result = await check.run(() => api.validateRestore(archivePath.trim()))
              if (result) setValidation(result)
            }}
          >
            <IconShield size={18} className="mr-2" />
            {check.busy ? 'Memeriksa…' : 'Periksa arsip'}
          </Button>
        </div>

        {validation?.compatible ? (
          <div className="space-y-3 border-t border-border pt-4">
            <label className="flex items-start gap-3 text-base">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                className="mt-1 h-5 w-5 shrink-0"
              />
              <span>Saya paham seluruh data saat ini akan diganti oleh isi arsip ini.</span>
            </label>
            {restore.failure ? <Notice tone="danger">{actionMessage(restore.failure)}</Notice> : null}
            {done ? <Notice tone="success">{done}</Notice> : null}
            <Button
              variant="primary"
              disabled={!confirmed || restore.busy}
              onClick={async () => {
                setDone(null)
                const result = await restore.run(() => api.restore(archivePath.trim()))
                if (result) {
                  setDone('Pemulihan selesai. Muat ulang halaman, lalu periksa kunci API setiap penyedia.')
                  setConfirmed(false)
                }
              }}
            >
              {restore.busy ? 'Memulihkan…' : 'Pulihkan sekarang'}
            </Button>
          </div>
        ) : null}
      </Panel>
    </Block>
  )
}

/* ── Reading text size ──────────────────────────────────────────────────────────────── */

/**
 * Ukuran teks bacaan (Settings). Three steps applied by one attribute on <html>; only reading text
 * (stems, options, materials, explanations, results) scales — icons, navigation and controls do not.
 * Applies and persists immediately: `useFontScale` writes on every change.
 */
function TextSizeBlock() {
  const { scale, setScale, reset } = useFontScale()
  const atMin = scale === DEFAULT_FONT_SCALE

  return (
    <Block
      title="Ukuran teks"
      hint="Berlaku untuk soal, pilihan jawaban, materi, dan pembahasan. Menu dan tombol tetap sama."
    >
      <Panel className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap gap-2">
            {FONT_SCALES.map((s) => (
              <button key={s} type="button" aria-pressed={s === scale} onClick={() => setScale(s)} className={buttonClass(s === scale ? 'primary' : 'secondary', 'sm')}>
                {FONT_SCALE_LABEL[s]}
              </button>
            ))}
          </div>
          <Button variant="secondary" size="sm" type="button" onClick={reset} disabled={atMin}>
            Kembalikan ke ukuran normal
          </Button>
        </div>
        <p className="mt-3 text-reading leading-relaxed text-muted">
          Contoh teks soal: “Bacalah pernyataan berikut, lalu tentukan pilihan yang paling tepat.” Perubahan langsung
          terlihat, termasuk saat tryout sedang terbuka.
        </p>
      </Panel>
    </Block>
  )
}
