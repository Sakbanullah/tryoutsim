/**
 * One central Quality Judge for the `specialist_v1` experiment.
 *
 * The judge consumes the same solver output as `question_review@1` plus one
 * consolidated audit of every quality dimension across TWK/TIU/TKP. It emits
 * only PASS or REJECT with issues and regeneration instructions; it is never
 * allowed to rewrite the answer key, explanation or visual asset.
 */

export const CENTRAL_JUDGE_PROMPT = Object.freeze({ id: 'central_quality_judge', version: '2' });

const RUBRIC_ANCHORS = `Rubrik kesulitan (wajib; jumlahkan K1+K2+K3, atau K1+K2+K3' untuk TKP):
K1 langkah: 0 = satu recall/operasi; 1 = 2-3 langkah jelas; 2 = >=4 langkah, bercabang, atau dua aturan digabung.
K2 transformasi: 0 = jawaban langsung; 1 = satu terjemahan (teks->tabel, rumus->nilai, premis->kesimpulan);
   2 = beberapa terjemahan atau representasi antara (encoding, urutan, model).
K3 distraktor (TWK/TIU): 0 = jelas salah; 1 = masuk akal tetapi gugur dengan satu cek;
   2 = near-miss, memakai kesalahan umum, tiap opsi harus diperiksa.
K3' opsi (TKP): 0 = satu opsi jelas terbaik; 1 = dua opsi bersaing; 2 = >=3 opsi dapat dipertahankan, trade-off halus.
Total 0-2 = mudah, 3-4 = sedang, 5-6 = susah.`;

/**
 * Build the single central judge's decision call.
 *
 * @param {{question: object, test?: string, competency?: string | object,
 *   targetDifficulty: 'easy'|'medium'|'hard', solver: object | string}} values
 * @returns {{role: 'system'|'user', content: string}[]}
 */
export function buildCentralJudgeMessages({ question, test, competency, targetDifficulty, solver }) {
  if (question === null || typeof question !== 'object' || Array.isArray(question)) {
    throw new Error('question must be a candidate object.');
  }
  if (!['easy', 'medium', 'hard'].includes(targetDifficulty)) {
    throw new Error('targetDifficulty must be easy, medium or hard.');
  }
  if (solver === undefined || solver === null) throw new Error('solver output is required for the judge.');
  const resolvedTest = typeof test === 'string' && test.trim() !== '' ? test : question.test;
  if (typeof resolvedTest !== 'string' || resolvedTest.trim() === '') throw new Error('test is required.');
  const competencyView = typeof competency === 'string' && competency.trim() !== ''
    ? { id: competency }
    : competency !== null && typeof competency === 'object' && !Array.isArray(competency) ? competency : { id: question.competencyId };
  const solverText = typeof solver === 'string' ? solver : JSON.stringify(solver, null, 2);

  const user = `Anda Quality Judge pusat untuk soal latihan CPNS SKD. Anda menerima kandidat LENGKAP
dari salah satu generator spesialis (TWK, TIU, atau TKP) serta hasil penyelesaian independen
dari peninjau buta yang tidak melihat kunci. Terapkan satu standar kualitas yang konsisten
untuk ketiga jenis soal.

Konteks:
  test: ${resolvedTest}
  kompetensi leaf: ${JSON.stringify(competencyView)}
  target difficulty: ${targetDifficulty}

Kandidat lengkap:
${JSON.stringify(question, null, 2)}

Hasil penyelesaian independen:
${solverText}

${RUBRIC_ANCHORS}

Periksa seluruh dimensi berikut:
1. Independent solving: bandingkan jawaban/urutan peninjau dengan answerKey/optionScores;
   ketidaksesuaian adalah cacat kunci, bukan alasan untuk mengubah kunci.
2. Kebenaran answerKey: TWK/TIU tepat satu opsi bernilai 5; TKP bobot 1-5, tepat satu opsi
   bernilai 5 dan "optionJustifications" lengkap untuk A-E.
3. Konsistensi answerKey dengan explanation: baris "Kunci:" dan seluruh "optionRationale"
   harus mendukung opsi berbobot tertinggi dan menjelaskan kegagalan setiap pengecoh.
4. Validitas seluruh opsi: lima opsi A-E berbeda, teks jelas, tidak ada opsi lain yang juga
   benar (TWK/TIU). Untuk TKP: setiap pasangan bobot bersebelahan harus punya pembeda yang
   dapat diperiksa; bila dua opsi wajar dapat ditukar bobotnya, itu cacat "options" dan
   "answer_key", bukan sekadar soal selera.
5. Kesesuaian dengan leaf competency: isi soal benar-benar menguji tujuan kompetensi yang
   diberikan, tidak keluar ke materi lain atau rekaan norma/kebijakan.
6. Difficulty: hitung K1+K2+K3 (K3' untuk TKP) dari skor peninjau; tolak bila band tidak
   sama dengan target difficulty atau bila skor tidak didukung isi soal.
7. Bahasa dan kejelasan: stem wajib kalimat lengkap dengan pertanyaan eksplisit; gaya telegram
   ("Kembalian?", "Hasilnya?") adalah cacat "language". Periksa juga ejaan dan kata baku pada
   stem, opsi, "optionRationale" (TWK/TIU) dan "optionJustifications" (TKP): kata bentukan yang
   tidak baku adalah cacat "language". Tidak ambigu, tidak memakai jebakan bahasa untuk
   menaikkan kesulitan, tidak menyebut "Soal Resmi" atau identitas CPNS/BKN.
8. Visual/SVG: bila "needsVisual": true, "visualSpec" wajib berjenis shape_sequence,
   "answer" sama dengan opsi berbobot 5, dan pola visual menentukan satu jawaban unik;
   SVG/URL/data URI/asset mentah ditolak. Bila teks sudah berdiri sendiri, needsVisual
   harus false tanpa visualSpec.

Keluarkan HANYA satu objek JSON valid:
{
  "decision": "PASS" | "REJECT",
  "checks": {
    "answer_key": "pass" | "fail",
    "explanation": "pass" | "fail",
    "options": "pass" | "fail",
    "competency": "pass" | "fail",
    "difficulty": "pass" | "fail",
    "language": "pass" | "fail",
    "visual": "pass" | "fail" | "not_applicable"
  },
  "issues": [{"category": "answer_key" | "explanation" | "option" | "competency" | "difficulty" | "language" | "visual" | "other", "detail": "..."}],
  "instructions": ["instruksi perbaikan yang spesifik", "..."]
}
Setiap nilai "checks" wajib diisi. "visual" memakai "not_applicable" hanya bila needsVisual false.
"PASS" hanya boleh dipakai bila tidak ada issue dan seluruh dimensi lolos.
Anda DILARANG memperbaiki, menulis ulang, atau mengganti answerKey, explanation, optionRationale,
atau asset kandidat. Berikan hanya keputusan, alasan, dan instruksi perbaikan.
Jika mode JSON tidak tersedia, keluarkan JSON di dalam fence \`\`\`json\`\`\`.`;

  return [
    {
      role: 'system',
      content: 'Anda Quality Judge pusat. Bahasa Indonesia. Format JSON saja. Keputusan PASS atau REJECT; jangan mengedit kandidat.',
    },
    { role: 'user', content: user },
  ];
}
