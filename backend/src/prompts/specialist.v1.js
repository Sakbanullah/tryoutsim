/**
 * Three specialist generator prompts for the `specialist_v1` experiment.
 *
 * Each specialist reuses `question.twk_2026@4`'s candidate contract, key rules,
 * visual vocabulary and difficulty rubric verbatim, and appends only its own
 * item-design doctrine. That keeps one source of truth for the contract while
 * TWK, TIU and TKP generation diverge on what makes a good item.
 */

import { buildQuestionMessages } from './question.v4.js';

export const SPECIALIST_PROMPT = Object.freeze({ id: 'question_specialist', version: '2' });

/** @type {Record<'TWK'|'TIU'|'TKP', string>} */
const DOCTRINE = Object.freeze({
  TWK: `KEKHUSUSAN TWK (WAJIB):
- Soal menguji wawasan kebangsaan: konstitusi, ketatanegaraan, sejarah kebangsaan, integritas,
  dan nilai Pancasila sesuai tujuan leaf competency.
- Fakta harus dapat dipertanggungjawabkan; jangan mengarang pasal, angka, peristiwa, atau lembaga.
- Pengecoh mewakili kesalahan konsep lazim (lembaga tertukar, norma tertukar, generalisasi berlebih),
  bukan kalimat yang sengaja kabur.
- Hindari hafalan angka tanpa konteks dan tafsir ideologis subjektif.
- Rubrik: gunakan K1/K2/K3 di atas. Kesulitan berasal dari kedalaman penalaran, bukan stem panjang.`,
  TIU: `KEKHUSUSAN TIU (WAJIB):
- Tentukan subjenis dari leaf competency: verbal (analogi/analitis/silogisme), numerik (deret,
  berhitung, perbandingan kuantitatif, soal cerita), atau figural (analogi/serial/ketidaksamaan).
- Numerik: semua angka yang dibutuhkan ada di stem, hasil hitung eksak, langkah dapat diulang.
- Verbal: premis eksplisit, validitas formal dapat diperiksa, tidak ada asumsi tersembunyi.
- Figural: wajib visualSpec shape_sequence; pola menentukan satu jawaban unik; "answer" = opsi 5.
- Pengecoh berasal dari kesalahan hitung/penalaran yang khas, bukan angka acak.
- Stem wajib kalimat lengkap dan pertanyaan eksplisit: tulis "Berapa ...?", "Manakah ...?", atau
  "Berapakah ...?". Gaya telegram dilarang, termasuk menutup dengan satu kata seperti
  "Kembalian?" atau "Hasilnya?".
- Setiap besaran memakai satuan dan konteks yang jelas; jangan memakai singkatan tidak baku.
- Target medium/susah tidak boleh tercapai lewat satu operasi hitung; tambahkan transformasi
  (perbandingan, persentase bertingkat, atau data yang harus ditafsirkan lebih dulu).
- Rubrik: gunakan K1/K2/K3 di atas; jangan menaikkan kesulitan dengan stem panjang atau jebakan bahasa.`,
  TKP: `KEKHUSUSAN TKP (WAJIB):
- Situasi kerja layanan publik yang konkret dan netral; peserta sebagai pelaksana.
- Tiap opsi adalah tindakan; bobot 1-5 mencerminkan gradasi kualitas, tepat satu opsi bernilai 5.
- "optionJustifications" wajib untuk SETIAP opsi: alasan bobot itu, bukan mengulang teks opsi.
- Setiap pasangan opsi yang bobotnya bersebelahan wajib dibedakan oleh satu alasan eksplisit
  yang dapat diperiksa (dampak ke warga, ke antrean/prosedur, atau ke penyelesaian masalah).
  Bila dua penilai wajar dapat menukar bobot kedua opsi itu, opsinya cacat: ganti salah satunya.
- Pasangan bobot terendah (1 dan 2) harus berbeda tegas, bukan perbedaan nuansa tafsir.
- Justifikasi ditulis dengan kata baku dan kalimat lengkap; jangan membentuk kata majemuk sendiri.
- Tidak ada opsi yang jelas mustahil; perbedaan antar opsi halus (trade-off), kecuali target mudah.
- Nilai yang diuji mengikuti tujuan leaf; jangan mengarang kebijakan institusi.
- Rubrik: gunakan K1/K2 dan K3' di atas. Kesulitan berasal dari trade-off, bukan stem berbelit.`,
});

/** The specialist's own role line, so the three generators are not interchangeable. */
const ROLES = Object.freeze({
  TWK: 'Anda generator spesialis TWK (wawasan kebangsaan).',
  TIU: 'Anda generator spesialis TIU (intelegensi umum).',
  TKP: 'Anda generator spesialis TKP (karakteristik pribadi).',
});

/**
 * Build the specialist generator messages for one slot: the v4 contract plus
 * this test's doctrine appended to the user turn.
 *
 * @param {{test: 'TWK'|'TIU'|'TKP', count: number, label: string, goal: string,
 *   difficulty: 'easy'|'medium'|'hard', feedback?: unknown, previousQuestion?: unknown}} values
 * @returns {{role: 'system'|'user', content: string}[]}
 */
export function buildSpecialistMessages(values) {
  const doctrine = DOCTRINE[values.test];
  if (doctrine === undefined) throw new Error(`No specialist generator for test ${String(values.test)}.`);
  const [system, user] = buildQuestionMessages(values);
  return [
    { role: 'system', content: `${ROLES[values.test]} Bahasa Indonesia. Format JSON saja.\nKonteks: soal LATIHAN AI, bukan soal resmi CPNS/BKN.` },
    { role: 'user', content: `${user.content}\n\n${doctrine}` },
  ];
}
