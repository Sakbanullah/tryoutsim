/**
 * Independent reviewer template, version `1` (PROMPT_SPECIFICATION §2–§3).
 *
 * Review is two separate calls so the solver cannot be anchored by the answer:
 *   1. `buildSolverMessages` — sees only the test item (stem/options/assets),
 *      competency, target difficulty and the rubric. It never receives the key,
 *      the explanation, the generator's difficulty claim or the generator identity.
 *   2. `buildAuditMessages` — sees the full candidate and the solver's result and
 *      verifies the key, the explanation, every option, ambiguity and difficulty.
 *
 * The main process recomputes the total and band from `k1/k2/k3`; the reviewer's
 * own total/band must never be trusted. Both outputs are strict JSON.
 */

export const REVIEWER_PROMPT = Object.freeze({ id: 'question_review', version: '2' });

const DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard']);

const RUBRIC_ANCHORS = `Rubrik kesulitan (wajib; jumlahkan K1+K2+K3, atau K1+K2+K3' untuk TKP):
K1 langkah: 0 = satu recall/operasi; 1 = 2-3 langkah jelas; 2 = >=4 langkah, bercabang, atau dua aturan digabung.
K2 transformasi: 0 = jawaban langsung; 1 = satu terjemahan (teks->tabel, rumus->nilai, premis->kesimpulan);
   2 = beberapa terjemahan atau representasi antara (encoding, urutan, model).
K3 distraktor (TWK/TIU): 0 = jelas salah; 1 = masuk akal tetapi gugur dengan satu cek;
   2 = near-miss, memakai kesalahan umum, tiap opsi harus diperiksa.
K3' opsi (TKP): 0 = satu opsi jelas terbaik; 1 = dua opsi bersaing; 2 = >=3 opsi dapat dipertahankan, trade-off halus.
Total 0-2 = mudah, 3-4 = sedang, 5-6 = susah.`;

const SOLVER_SCHEMA = `{
  "selectedOption": "A" | null,
  "tkpRanking": null | ["A", "B", "C", "D", "E"],
  "reasoning": "...",
  "k1": {"score": 0 | 1 | 2, "reason": "..."},
  "k2": {"score": 0 | 1 | 2, "reason": "..."},
  "k3": {"score": 0 | 1 | 2, "reason": "..."}
}`;

const AUDIT_SCHEMA = `{
  "decision": "PASS" | "REJECT",
  "issues": [{"category": "answer_key" | "explanation" | "option" | "ambiguity" | "difficulty" | "language" | "other", "detail": "..."}],
  "instructions": ["instruksi perbaikan yang spesifik", "..."]
}`;

function requireText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} must be a non-empty string.`);
  return value;
}

function sanitizeAsset(asset) {
  if (asset === undefined || asset === null) return null;
  if (typeof asset !== 'object' || Array.isArray(asset)) throw new Error('Question asset must be an object.');
  /** @type {Record<string, string>} */
  const clean = {};
  if (typeof asset.kind === 'string') clean.kind = asset.kind;
  if (typeof asset.markup === 'string') clean.markup = asset.markup;
  if (typeof asset.alt === 'string') clean.alt = asset.alt;
  return clean;
}

function sanitizeCompetency(competency, fallbackId) {
  if (typeof competency === 'string' && competency.trim() !== '') return { id: competency };
  if (competency !== undefined && competency !== null && typeof competency === 'object') {
    /** @type {Record<string, string>} */
    const clean = {};
    for (const field of ['id', 'label', 'goal', 'test']) {
      if (typeof competency[field] === 'string' && competency[field].trim() !== '') clean[field] = competency[field];
    }
    if (Object.keys(clean).length > 0) return clean;
  }
  if (typeof fallbackId === 'string' && fallbackId.trim() !== '') return { id: fallbackId };
  throw new Error('Reviewer competency must identify the competency.');
}

/**
 * The solver's view of a candidate. The allow-list is deliberate: any field not
 * named here (answer key, option scores, explanation, difficulty claim, generator,
 * model id, provenance) is dropped before the prompt is built.
 */
function solverPayload({ question, test, competency, targetDifficulty }) {
  if (question === null || typeof question !== 'object' || Array.isArray(question)) {
    throw new Error('question must be a candidate object.');
  }
  if (!DIFFICULTIES.includes(targetDifficulty)) throw new Error('targetDifficulty must be easy, medium or hard.');
  if (!Array.isArray(question.options)) throw new Error('question.options must be an array.');
  const resolvedTest = requireText(test ?? question.test, 'test');
  const competencyView = sanitizeCompetency(competency ?? question.competency, question.competencyId);
  const stem = requireText(question.stem, 'question.stem');

  const stemAsset = sanitizeAsset(question.assets?.stemAsset ?? question.stemAsset);
  const sourceOptionAssets = Array.isArray(question.assets?.optionAssets)
    ? question.assets.optionAssets
    : Array.isArray(question.optionAssets) ? question.optionAssets : [];
  const options = question.options.map((option, index) => {
    if (option === null || typeof option !== 'object' || Array.isArray(option)) {
      throw new Error(`question.options[${index}] must be an object.`);
    }
    const clean = {
      key: requireText(option.key, `question.options[${index}].key`),
      text: requireText(option.text, `question.options[${index}].text`),
    };
    const asset = sanitizeAsset(option.asset ?? sourceOptionAssets[index]);
    if (asset !== null) clean.asset = asset;
    return clean;
  });
  const optionAssets = options.map((option) => option.asset ?? null);

  return {
    test: resolvedTest,
    competency: competencyView,
    targetDifficulty,
    stem,
    assets: { stemAsset, optionAssets },
    options,
  };
}

/**
 * The solver call. It must solve the item before any comparison; it never sees
 * the answer key, the explanation or the generator's difficulty claim.
 *
 * @param {{question: object, test?: string, competency?: string | object,
 *   targetDifficulty: 'easy'|'medium'|'hard'}} values
 * @returns {{role: 'system'|'user', content: string}[]}
 */
export function buildSolverMessages(values) {
  const payload = solverPayload(values);
  const user = `Anda peninjau independen. Selesaikan soal latihan berikut SENDIRI, tanpa bantuan
kunci atau penjelasan pembuat soal. Jangan memakai identitas pembuat soal atau klaim tingkat
kesulitan pembuat soal; patokan yang berlaku adalah target tingkat kesulitan di bawah.

Data soal (hanya stem, opsi, dan aset visual):
${JSON.stringify(payload, null, 2)}

${RUBRIC_ANCHORS}

Tugas:
- Tentukan jawaban yang Anda pilih. Untuk TWK/TIU, isi "selectedOption" dengan satu huruf opsi
  dan "tkpRanking" dengan null. Untuk TKP, isi "selectedOption" dengan null dan "tkpRanking"
  dengan seluruh huruf opsi diurutkan dari bobot terbaik ke terburuk.
- Tulis "reasoning" singkat yang menjelaskan pilihan Anda.
- Nilai kesulitan soal dengan K1, K2, dan K3 (gunakan K3' untuk TKP, tetapi kuncinya tetap "k3").
  Setiap skor bilangan bulat 0, 1, atau 2 disertai alasan singkat.
- Jangan menghitung total atau band; cukup tiga skor di atas.
- Keluarkan HANYA satu objek JSON valid, tanpa prosa atau field tambahan. Jika mode JSON tidak
  tersedia, keluarkan JSON di dalam fence \`\`\`json\`\`\`:
${SOLVER_SCHEMA}`;

  return [
    {
      role: 'system',
      content: 'Anda penilai soal independen. Bahasa Indonesia. Format JSON saja. Selesaikan soal sebelum menilai.',
    },
    { role: 'user', content: user },
  ];
}

/**
 * The audit call. It sees the full candidate and the solver's result, then checks
 * the key, explanation, every option, ambiguity and the difficulty band.
 *
 * @param {{question: object, test?: string, competency?: string | object,
 *   targetDifficulty: 'easy'|'medium'|'hard', solver: object | string}} values
 * @returns {{role: 'system'|'user', content: string}[]}
 */
export function buildAuditMessages({ question, test, competency, targetDifficulty, solver }) {
  if (question === null || typeof question !== 'object' || Array.isArray(question)) {
    throw new Error('question must be a candidate object.');
  }
  if (!DIFFICULTIES.includes(targetDifficulty)) throw new Error('targetDifficulty must be easy, medium or hard.');
  if (solver === undefined || solver === null) throw new Error('solver output is required for the audit.');
  const resolvedTest = requireText(test ?? question.test, 'test');
  const competencyView = sanitizeCompetency(competency ?? question.competency, question.competencyId);
  const solverText = typeof solver === 'string' ? solver : JSON.stringify(solver, null, 2);

  const user = `Anda auditor independen untuk soal latihan CPNS. Anda menerima kandidat LENGKAP
(termasuk answerKey, optionScores bila ada, dan explanation) serta hasil penyelesaian dari peninjau
pertama. Peninjau pertama tidak melihat kunci; Anda harus membandingkannya secara kritis.

Konteks:
  test: ${resolvedTest}
  kompetensi: ${JSON.stringify(competencyView)}
  target difficulty: ${targetDifficulty}

Kandidat lengkap:
${JSON.stringify(question, null, 2)}

Hasil peninjau pertama:
${solverText}

${RUBRIC_ANCHORS}

Periksa satu per satu:
- Kunci jawaban: apakah answerKey/optionScores benar untuk stem dan setiap opsi (TWK/TIU tepat satu
  opsi bernilai 5; TKP bobot 1-5, boleh sama, dengan tepat satu opsi bernilai 5 dan justifikasi
  lengkap).
- Penjelasan: apakah explanation benar, konsisten dengan kunci, dan menjelaskan mengapa pengecoh salah.
- Setiap opsi: apakah teksnya valid dan tidak ada opsi yang salah karena ambiguitas atau informasi
  yang hilang. Untuk TWK/TIU, tidak boleh ada opsi lain yang juga benar atau dua opsi setara.
  Untuk TKP, bobot boleh sama selama justifikasi tiap opsi masuk akal, tetapi setiap pasangan
  bobot yang bersebelahan wajib dibedakan oleh satu alasan yang dapat diperiksa (dampak ke warga,
  ke antrean/prosedur, atau ke penyelesaian masalah). Bila dua opsi wajar ditukar bobotnya, itu
  cacat "answer_key" dan "option", bukan soal selera; kategori "difficulty" tidak dipakai untuk ini.
- Bahasa: stem wajib berupa kalimat lengkap dengan pertanyaan eksplisit. Gaya telegram, misalnya
  menutup stem dengan satu kata seperti "Kembalian?" atau "Hasilnya?", adalah cacat "language".
  Periksa juga ejaan dan kata baku pada stem, opsi, explanation/optionRationale, dan
  optionJustifications TKP; kata bentukan yang tidak baku adalah cacat "language".
- Ambiguitas: apakah stem dan opsi menimbulkan tafsir ganda, asumsi tersembunyi, atau jawaban yang
  bergantung pada pengetahuan di luar kompetensi.
- Kesulitan: hitung K1+K2+K3 (K3' untuk TKP). Band 0-2 mudah, 3-4 sedang, 5-6 susah. Tolak bila band
  hasil hitungan tidak sama dengan target difficulty, atau bila alasan peninjau pertama tidak
  didukung isi soal. Jangan menaikkan kesulitan dengan stem panjang, jebakan bahasa, atau ambiguitas.
- Bandingkan hasil peninjau pertama dengan analisis Anda; jangan menerima klaimnya tanpa bukti.

Keputusan:
- "PASS" hanya bila tidak ada masalah pada semua pemeriksaan di atas.
- "REJECT" bila ada satu masalah atau lebih. Setiap masalah wajib punya category dan detail spesifik;
  instructions wajib berisi langkah perbaikan yang dapat dijalankan generator.
- Keluarkan HANYA satu objek JSON valid, tanpa prosa atau field tambahan. Jika mode JSON tidak
  tersedia, keluarkan JSON di dalam fence \`\`\`json\`\`\`:
${AUDIT_SCHEMA}`;

  return [
    {
      role: 'system',
      content: 'Anda auditor soal independen. Bahasa Indonesia. Format JSON saja. Periksa bukti, bukan klaim.',
    },
    { role: 'user', content: user },
  ];
}
