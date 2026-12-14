# Proposal — Aset Figural dengan SVG Inline

Status: **PROPOSAL — menunggu keputusan Product Owner** · Disusun 2026-12-14.
Dokumen ini **belum mengubah** dokumen kanonik mana pun. Bila disetujui, aturannya dipindahkan ke
dokumen kanonik yang disebut di §6, dan entri audit di §8 diterapkan ke [AUDIT.md](../AUDIT.md).

Konteks yang mendasari proposal ini:

- [MVP_SCOPE.md](../product/MVP_SCOPE.md) §2 menempatkan *"Image generation for figural items"* di luar
  MVP (*"post-MVP"*). Alasan tercatat: biaya dan cakupan.
- [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1 sudah mendeklarasikan
  `asset?: { ref, kind: 'image' | 'table', alt }` pada record soal.
- [COMPETENCY_TAXONOMY.md](../examination/COMPETENCY_TAXONOMY.md) §6 aturan 4: soal figural merujuk
  aset gambar.

Proposal ini merevisi satu keputusan MVP di atas dengan alasan teknis yang berbeda dari asalnya:
**SVG adalah teks**, dapat dibuat tanpa provider image-generation, dan dapat dibekukan bersama isi soal.

---

## 1. Masalah yang harus diselesaikan

Aturan beku-sesi ([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §7.1,
[SCORING_METHODOLOGY](../examination/SCORING_METHODOLOGY.md) §7) menuntut agar tampilan yang dinilai
dapat direproduksi persis dari snapshot. Kondisi hari ini:

| Fakta (kode/dokumen) | Akibat |
|---|---|
| `contentHash` dihitung atas `[stem, options, explanation]` saja (`backend/src/domain/question-validation.js`) | `stimulus` dan `asset` tidak ikut ter-hash; dua soal dengan teks sama tetapi gambar berbeda tidak terdeteksi duplikat |
| `buildSnapshot` menyalin `stem`, `options`, kunci, versi dan hash ke `questionsJson` (`backend/src/repositories/session.js`) | `stimulus`/`asset` tidak dibekukan; runner hanya menampilkan teks |
| `session_snapshot` hanya menyimpan teks ([DATABASE_SCHEMA](../backend/DATABASE_SCHEMA.md) §`session_snapshot`) | `asset.ref` (path file) tidak punya tempat di snapshot |
| `question` tidak punya kolom aset ([DATABASE_SCHEMA](../backend/DATABASE_SCHEMA.md) §`question`) | `asset` di §1 hanya kontrak, belum ada storage |

**Kesimpulan.** Desain `asset.ref` → file di server **melanggar** jaminan konten beku: file dapat
diganti, dipindah, atau hilang tanpa mengubah `contentHash` maupun snapshot, sehingga hasil yang dinilai
tidak lagi menunjuk gambar yang sama. Selain itu file harus ikut backup/restore
([DEPLOYMENT_AND_BACKUP](../architecture/DEPLOYMENT_AND_BACKUP.md)) — satu sumber kebenaran tambahan
yang bisa lepas sinkron dari baris soal.

---

## 2. Keputusan storage — RECOMMENDATION: SVG inline

**Markup SVG disimpan sebagai teks di dalam record soal, bukan sebagai referensi file.**

```ts
// Bentuk yang diusulkan menggantikan §1 `asset` (hanya saat disetujui)
type QuestionAsset = {
  kind: 'image';
  markup: string;     // elemen <svg> utuh, < 16 KiB, lolos V-14
  alt: string;        // wajib; deskripsi gambar untuk pembaca layar
};
```

Tempat penyimpanan:

| Lapis | Perubahan yang diusulkan |
|---|---|
| `question` | kolom baru `assetJson` TEXT (nullable). `asset.ref` di §1 diganti `asset.markup` |
| `question_version` | kolom `assetJson` (append-only) sehingga versi lama tetap memuat gambarnya |
| `session_snapshot.questionsJson` | setiap soal membawa `asset` yang dibekukan, sama seperti `stem` |
| `contentHash` | untuk baris yang **punya** aset: `sha256([stem, options, explanation, asset.markup, asset.alt])`. Baris tanpa aset tetap memakai rumus lama, sehingga hash dan `validation_record` yang sudah ada tidak berubah |
| `GET /sessions/:id/questions` | `asset` dibaca dari snapshot, bukan dari bank ([API_SPECIFICATION](../backend/API_SPECIFICATION.md) §7.7) |
| Backup | tidak ada objek baru; aset ikut baris soal yang sudah dicakup backup |

**Catatan hash.** Rumus diperluas hanya untuk baris beraset karena baris lama tidak punya aset. V-00
harus memilih rumus berdasarkan keberadaan `asset` dan mencatatnya di `validatorVersion`. Ini menghindari
migrasi ulang hash seluruh bank, dengan konsekuensi: menambah/mengubah aset = perubahan konten, sehingga
`contentVersion` naik dan validasi dijalankan ulang.

### Alternatif yang dipertimbangkan

| Alternatif | Kenapa tidak dipilih |
|---|---|
| `asset.ref` → file PNG/SVG di server | Melanggar konten beku (§1); file harus di-backup dan tidak ter-hash |
| `data:` URI base64 di dalam `asset.ref` | Secara teknis inline, tetapi markup SVG jadi tak terbaca, tidak bisa divalidasi elemen-per-elemen, dan ukurannya membengkak |
| Render gambar di sisi klien dari data terstruktur | Menambah format baru dan logika render di luar kontrak backend; tidak perlu untuk MVP |
| Image generation (jalur MVP lama) | Butuh provider tambahan, biaya, dan tetap menghasilkan file — masalah §1 tidak hilang |

---

## 3. Aturan render frontend

**Dokumen kanonik tunggal: [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1.3
("Aset figural — SVG inline").** [DESIGN_SYSTEM.md](../frontend/DESIGN_SYSTEM.md) §6 hanya menunjuk ke
sana untuk aturan keamanan render; aturan visual (ukuran, warna) tetap milik DESIGN_SYSTEM dan tidak
diulang di sini.

Aturan yang diusulkan:

1. **SVG tidak pernah dirender lewat `innerHTML` / `dangerouslySetInnerHTML`.** Markup di-parse sebagai
   XML/DOM, disaring dengan whitelist yang sama dengan V-14, lalu dipasang sebagai elemen SVG yang dibuat
   programatik.
2. **Whitelist elemen:** `svg`, `path`, `circle`, `rect`, `line`, `polyline`, `polygon`, `g`, `defs`,
   `use`. Elemen lain dibuang.
3. **Whitelist atribut presentasi:** `d`, `cx`, `cy`, `r`, `rx`, `ry`, `x`, `y`, `width`, `height`,
   `x1`, `y1`, `x2`, `y2`, `points`, `transform`, `viewBox`, `xmlns`, `fill`, `fill-rule`, `fill-opacity`,
   `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-dasharray`, `stroke-opacity`,
   `opacity`, `clip-rule`, `id`. Atribut `class` dan `style` tidak diizinkan.
4. **Dilarang mutlak:** `script`, `foreignObject`, `image`, `a`, `style`, `animate*`, semua atribut
   event-handler (`on*`), `href`/`xlink:href` eksternal, dan `url(...)` di atribut mana pun.
   `use` hanya boleh menunjuk fragmen internal (`#id` di dalam markup yang sama).
5. **Warna** memakai `currentColor` atau token DESIGN_SYSTEM; tidak ada warna hard-code di luar token,
   sehingga Light/Dark tetap konsisten. Tidak ada font eksternal (teks di dalam SVG dibuang bersama
   elemen `<text>`).
6. **Ukuran:** `alt` wajib dan tidak boleh kosong; `.svg` dirender dengan `role="img"` dan
   `aria-label={alt}`. Gambar deskriptif tidak pernah menjadi satu-satunya pembawa informasi tanpa
   alternatif teks.
7. **Batas ukuran markup:** 16 KiB per soal (usulan; nilai final oleh PO). Soal di atas batas ditolak
   V-14, bukan dipotong.

---

## 4. AI generation

- Prompt milik [PROMPT_SPECIFICATION](../ai/PROMPT_SPECIFICATION.md); perubahan prompt adalah
  pointer, bukan salinan di sini. Isinya: untuk kompetensi `TIU.FIGURAL.*`, provider mengembalikan
  `asset: { kind: 'image', markup: '<svg …>', alt: '…' }` bersama `stem`, opsi, kunci dan penjelasan.
  Untuk kompetensi non-figural, `asset` harus absen.
- **Pemeriksaan baru V-14 (blocking, kategori technical):** *"`asset.markup` hanya memuat elemen dan
  atribut dalam whitelist §1.3; `alt` tidak kosong; markup ter-parse sebagai dokumen XML dengan satu akar
  `<svg>`; tidak ada referensi eksternal; ukuran ≤ batas."* V-14 dijalankan pada setiap soal, bukan hanya
  soal AI. Nomor ini melanjutkan daftar V yang sudah dipakai (terakhir V-13) dan tidak menggantikan nomor
  yang ada.
- Soal yang gagal V-14 mengikuti jalur yang sudah ada: **tidak disimpan**, dihitung `rejected` dengan
  `V-14` di daftar check yang gagal ([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md)
  §6.2, [QUESTION_GENERATION](../ai/QUESTION_GENERATION.md) §1). Tidak ada perbaikan otomatis dan tidak
  ada fallback ke gambar bawaan.
- Parser AI tidak menerima markup sebagai string bebas tanpa pemeriksaan; teks non-SVG (mis. puisi, HTML)
  yang lolos ke `asset.markup` tetap gagal V-14.

---

## 5. Authoring manual (Kelola → Bank Soal)

1. Form tambah soal ([FRONTEND_PAGE_SPECIFICATIONS](../frontend/FRONTEND_PAGE_SPECIFICATIONS.md) §Kelola)
   mendapat bagian **Aset Figural** yang hanya tampil untuk kompetensi `TIU.FIGURAL.*`.
2. Isi: textarea markup SVG, input `alt` (wajib), dan preview yang dirender dengan aturan §3 (**preview
   pun tidak memakai `innerHTML`**).
3. Simpan memakai jalur validasi yang sama: V-14 berjalan di server; gagal → soal tidak tersimpan
   (kategori technical, sama dengan V-01/V-02).
4. Tidak ada upload file dan tidak ada editor gambar; hanya markup teks. Ini menjaga aset tetap inline
   dan beku.
5. Soal figural tanpa aset tetap dapat dibuat (mis. deret huruf), selama aturan figural yang berlaku
   tidak mewajibkannya. Apakah aset **wajib** untuk `TIU.FIGURAL.*` adalah keputusan PO (D-2 di §7).

---

## 6. Ringkasan dampak bila disetujui

| Dokumen / area | Perubahan (setelah persetujuan) |
|---|---|
| `MVP_SCOPE.md` §2 | baris *Image generation for figural items* direvisi: SVG inline masuk MVP; image generation tetap di luar |
| `QUESTION_SPECIFICATION.md` §1, §1.3, §5.1, §7.1 | bentuk `asset` inline, aturan render, V-14, aset ikut snapshot |
| `DATABASE_SCHEMA.md` | `question.assetJson`, `question_version.assetJson`, isi `questionsJson` |
| `API_SPECIFICATION.md` §7.7, kontrak soal | `asset` pada review/runner |
| `DESIGN_SYSTEM.md` §6 | satu baris pointer ke QUESTION_SPECIFICATION §1.3 |
| `PROMPT_SPECIFICATION.md`, `AI_VALIDATION.md` | prompt aset figural; V-14 pada daftar check AI |
| `AUDIT.md` | entri §8 di bawah |
| Kode | divalidasi di Gate backend; **tidak** boleh dimulai sebelum PO menyetujui proposal ini |

---

## 7. Open Product Owner decisions

- **D-1 — Storage.** Apakah aset disimpan inline (`asset.markup` di `assetJson` + snapshot + hash
  diperluas) atau tetap memakai rujukan file? Rekomendasi: inline. Tanpa keputusan ini, proposal tidak
  dapat diterapkan.
- **D-2 — Kewajiban aset.** Apakah setiap soal `TIU.FIGURAL.*` wajib membawa `asset`, atau soal figural
  tekstual (mis. deret huruf) tetap sah?
- **D-3 — AI-generated SVG di MVP.** Apakah provider boleh menghasilkan SVG pada MVP, atau hanya
  authoring manual (dengan AI hanya diminta soal tekstual) sampai kualitas gambarnya dinilai?
- **D-4 — 33 soal figural lama.** Apakah 33 soal figural tekstual yang sudah ada di bank saat proposal ini
  disusun (angka dari sesi kerja, bukan dari seed repo) diretrofit dengan aset, atau dibiarkan apa adanya?
  Rekomendasi: dibiarkan — mereka sah dan tidak dirugikan; retrofitting adalah pekerjaan konten, bukan
  migrasi teknis.
- **D-5 — Batas ukuran.** 16 KiB per markup: disetujui, atau nilai lain?
- **D-6 — Cakupan hash.** Setuju bahwa rumus hash diperluas hanya untuk baris beraset (baris lama tidak
  dihitung ulang), dengan konsekuensi menambah aset = versi konten baru?

---

## 8. Entri AUDIT.md — draf (belum diterapkan)

Format mengikuti register [AUDIT.md](../AUDIT.md) (kolom: id · severity · category · documents · finding ·
decision/status · status).

| AUD-104 | proposed | high | Product decision (proposal) | `QUESTION_SPECIFICATION.md` §1, `MVP_SCOPE.md` §2, `DATABASE_SCHEMA.md` `session_snapshot`, `backend/src/domain/question-validation.js`, `backend/src/repositories/session.js` | `asset: { ref, kind, alt }` di §1 dirancang sebagai rujukan file, sedangkan `contentHash` hanya mencakup `stem+options+explanation` dan `session_snapshot.questionsJson` hanya membekukan teks (`stem`, opsi, kunci). Aset berbasis file karenanya tidak ter-hash dan tidak beku: gambar dapat berubah tanpa versi konten naik, sehingga tampilan yang dinilai tidak dapat direproduksi. MVP_SCOPE §2 juga menempatkan gambar figural di luar MVP. | **Proposal**: aset disimpan inline sebagai `asset.markup` (`assetJson` pada `question` dan `question_version`), dibekukan ke `questionsJson`, masuk `contentHash` untuk baris beraset, dirender hanya lewat whitelist elemen/atribut (§1.3) dan tidak lewat `innerHTML`; pemeriksaan blocking baru V-14; MVP_SCOPE §2 direvisi untuk SVG inline, image generation tetap di luar. Lihat `docs/proposals/FIGURAL_SVG_ASSET_PROPOSAL.md`. | PROPOSED — menunggu keputusan PO D-1…D-6 |

---

## 9. Batasan proposal ini

- Tidak ada kode, migrasi, perubahan skema, atau perubahan prompt yang disertakan; semuanya menunggu
  keputusan PO dan gate backend ([DEVELOPMENT_ROADMAP](../roadmap/DEVELOPMENT_ROADMAP.md)).
- Belum diverifikasi: apakah semua provider yang dikonfigurasi mampu menghasilkan SVG yang lolos
  whitelist secara konsisten. Ini alasan D-3, bukan asumsi yang sudah terbukti.
- Angka "33 soal figural" berasal dari sesi kerja saat proposal disusun dan belum diverifikasi terhadap
  isi bank; seed repo hanya memuat 4 soal `TIU.FIGURAL.SERIAL` tekstual. D-4 menunggu angka final.
- V-14 belum punya implementasi maupun kasus uji; bentuk akhirnya mengikuti persetujuan §1.3.
