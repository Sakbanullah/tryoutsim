import { Button, Panel, buttonClass } from '../../ui/ui'
import { Block, PageHeader } from '../../ui/page'
import { FONT_SCALE_LABEL, FONT_SCALES, DEFAULT_FONT_SCALE, useFontScale } from '../../state/fontScale'

/**
 * Pengaturan (`/lainnya/pengaturan`) — PAGE_SPECIFICATIONS §18; rules in DEPLOYMENT_AND_BACKUP §2–§3.
 * The backup/restore section is hidden in this build: the backend does not serve the `/backups`,
 * `/restores` or `/settings/backup` routes yet (FRONTEND_API_MAPPING), so the screen shows the honest
 * unavailable state instead of forms that cannot succeed. Text-size settings work without it.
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
      <Panel tone="muted" className="p-6">
        <Block title="Backup dan data">
          <p className="text-base leading-relaxed text-muted">
            Backup otomatis belum tersedia di versi backend saat ini. Data tersimpan di perangkat ini bersama
            basis datanya; untuk salinan manual, gunakan alat basis data pada folder data aplikasi.
          </p>
        </Block>
      </Panel>
    </div>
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
