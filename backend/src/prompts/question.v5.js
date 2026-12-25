/**
 * `question.twk_2026` template, version `5` (PROMPT_SPECIFICATION §3).
 *
 * Version 5 keeps the version-4 contract (server-composed explanation, closed
 * `visualSpec` vocabulary) and only removes two ways the model could satisfy the
 * prose but fail the contract:
 *
 * - `optionRationale` is now stated as mandatory for every test, and TKP is told
 *   to repeat the same sentence in `answerKey.optionJustifications` instead of
 *   writing it once. A TKP candidate that carried the text only inside the key
 *   was rejected as `option_rationale_missing`.
 * - `visualSpec` now explicitly forbids option letters or option labels inside
 *   the spec, which used to be rejected as `visual_spec_*_glyph`.
 *
 * Versions 1–4 are not edited.
 */

export const QUESTION_PROMPT = Object.freeze({ id: 'question.twk_2026', version: '5' });

const TWK_TIU_KEY_RULE = 'tepat satu opsi bernilai 5, sisanya 0, tanpa "optionJustifications"';
const TKP_KEY_RULE = 'setiap opsi berbobot bilangan bulat 1–5, tepat satu opsi bernilai 5, dengan "optionJustifications" berisi satu kalimat untuk SETIAP huruf opsi';

const RUBRIC_ANCHORS = `Rubrik kesulitan (wajib; jumlahkan K1+K2+K3, atau K1+K2+K3' untuk TKP):
  K1 langkah: 0 = satu recall/operasi; 1 = 2-3 langkah jelas; 2 = >=4 langkah, bercabang, atau dua aturan digabung.
  K2 transformasi: 0 = jawaban langsung; 1 = satu terjemahan (teks->tabel, rumus->nilai, premis->kesimpulan);
     2 = beberapa terjemahan atau representasi antara (encoding, urutan, model).
  K3 distraktor (TWK/TIU): 0 = jelas salah; 1 = masuk akal tetapi gugur dengan satu cek;
     2 = near-miss, memakai kesalahan umum, tiap opsi harus diperiksa.
  K3' opsi (TKP): 0 = satu opsi jelas terbaik; 1 = dua opsi bersaing; 2 = >=3 opsi dapat dipertahankan, trade-off halus.
  Total 0-2 = mudah, 3-4 = sedang, 5-6 = susah. Soal harus benar-benar berada pada label {{difficulty}}.
  Jangan menaikkan kesulitan dengan stem panjang, jebakan bahasa, atau ambiguitas; itu cacat kualitas, bukan kesulitan.`;

const VISUAL_SPEC_RULE = `Visual hanya boleh memakai visualSpec terstruktur; JANGAN menulis SVG, URL gambar, data URI,
atau placeholder. Satu-satunya jenis yang didukung saat ini:
{
  "kind": "shape_sequence",
  "sequence": ["circle_empty", "circle_half", "circle_full", "circle_half", "circle_empty", "circle_half"],
  "options": { "A": "circle_full", "B": "circle_half", "C": "circle_empty", "D": "square_full", "E": "triangle_empty" },
  "answer": "A"
}
- "sequence" berisi 2–10 glyph; satu sel kosong "?" ditambahkan server sebagai bentuk yang ditanyakan.
- "options" wajib tepat A–E, satu glyph per opsi.
- "answer" wajib huruf opsi yang sama dengan opsi berbobot 5.
- Glyph yang didukung: circle_empty, circle_half, circle_full, square_empty, square_full,
  triangle_empty, triangle_full, arrow_up, arrow_right, arrow_down, arrow_left.
- Jangan menulis huruf opsi, teks opsi, atau label A–E di dalam "visualSpec"; huruf opsi hanya
  boleh muncul di "options" dan "answer".
- Jenis lain DITOLAK. Jika soal tidak dapat dijelaskan dengan shape_sequence, jangan pakai visual;
  pilih soal teks yang berdiri sendiri atau ganti soalnya.`;

const USER_TEMPLATE = `Buat {{count}} soal pilihan ganda untuk kompetensi:
  test: {{test}}
  kompetensi: {{label}}
  tujuan resmi kompetensi (untuk dasar, bukan untuk dicantumkan): {{goal}}
  tingkat kesulitan: {{difficulty}}

${RUBRIC_ANCHORS}

Setiap soal:
- 5 opsi bertanda A, B, C, D, E; teks tiap opsi berbeda.
- Aturan kunci mengikuti [KUNCI_SESUAI_TEST].
- Setiap soal harus utuh dan berdiri sendiri; jawaban tepat satu opsi.
- "optionRationale" wajib ada pada SETIAP soal, termasuk soal TKP, dan berisi tepat A, B, C, D, E.
  Untuk opsi kunci, jelaskan mengapa isinya benar; untuk pengecoh, jelaskan mengapa isinya salah.
  Jangan menulis kalimat meta seperti "Kunci A/B/C/D/E"; server menambahkan baris kunci.
- Khusus TKP: "answerKey.optionJustifications" WAJIB diisi lagi dengan kalimat yang sama seperti
  "optionRationale", satu kalimat per huruf opsi. Jangan menaruh justifikasi hanya di salah satu
  tempat; keduanya diperiksa server.
- TIDAK menulis "explanation". Server merakit penjelasan dari optionRationale.
- TIDAK membuat dua soal yang isinya sama.
- TIDAK menuliskan "Soal Resmi", "Soal CPNS/BKN", atau logo resmi.
- Tentukan "needsVisual": true hanya bila soal benar-benar membutuhkan gambar. Soal teks biasa
  memakai "needsVisual": false tanpa visualSpec dan tanpa asset.
- ${VISUAL_SPEC_RULE}

Kunci jawaban untuk test TWK/TIU:
{ "optionScores": {"A": 5, "B": 0, "C": 0, "D": 0, "E": 0}, "unansweredScore": 0, "maxScore": 5 }

Kunci jawaban untuk test TKP:
{ "optionScores": {"A": 5, "B": 4, "C": 3, "D": 2, "E": 1},
  "optionJustifications": {"A": "...", "B": "...", "C": "...", "D": "...", "E": "..."},
  "unansweredScore": 0, "maxScore": 5 }

Output JSON sesuai skema:
{
  "questions": [
    {
      "stem": "...",
      "needsVisual": false,
      "options": [
        {"key":"A","text":"..."},
        {"key":"B","text":"..."},
        {"key":"C","text":"..."},
        {"key":"D","text":"..."},
        {"key":"E","text":"..."}
      ],
      "answerKey": <kunci sesuai test di atas>,
      "optionRationale": {
        "A": "alasan A benar atau salah",
        "B": "alasan B benar atau salah",
        "C": "alasan C benar atau salah",
        "D": "alasan D benar atau salah",
        "E": "alasan E benar atau salah"
      }
    }
  ]
}

Untuk soal visual, tambahkan "visualSpec" dan set "needsVisual": true. Jangan menambahkan field
"assets", "stemAsset", "optionAssets", atau "explanation".
Jika mode JSON tidak tersedia, keluarkan JSON di dalam fence \`\`\`json\`\`.`;

/** Turn the reviewer's issues into one bullet list; accepts strings or `{category, detail}` objects. */
function normalizeFeedback(feedback) {
  if (feedback === undefined || feedback === null) return '';
  const items = Array.isArray(feedback) ? feedback : [feedback];
  const lines = [];
  for (const item of items) {
    if (typeof item === 'string') {
      if (item.trim() !== '') lines.push(`- ${item.trim()}`);
      continue;
    }
    if (item !== null && typeof item === 'object') {
      const detail = typeof item.detail === 'string' ? item.detail.trim() : '';
      if (detail === '') throw new Error('Prompt feedback issue has no detail.');
      const category = typeof item.category === 'string' && item.category.trim() !== '' ? `[${item.category.trim()}] ` : '';
      lines.push(`- ${category}${detail}`);
      continue;
    }
    throw new Error('Prompt feedback must be a string or an issue object.');
  }
  return lines.join('\n');
}

/** The previous candidate is JSON (the schema's candidateJson) or already-serialized text. */
function normalizePrevious(previousQuestion) {
  if (previousQuestion === undefined || previousQuestion === null) return '';
  if (typeof previousQuestion === 'string') return previousQuestion.trim();
  if (typeof previousQuestion !== 'object') throw new Error('Prompt previousQuestion must be an object or a string.');
  return JSON.stringify(previousQuestion, null, 2);
}

/**
 * Build the messages for one batch (or one regeneration when `feedback` is set).
 *
 * @param {{count: number, test: string, label: string, goal: string, difficulty: string,
 *   feedback?: string | string[] | {category?: string, detail: string}[],
 *   previousQuestion?: object | string}} values
 * @returns {{role: 'system'|'user', content: string}[]}
 */
export function buildQuestionMessages({
  count, test, label, goal, difficulty, feedback, previousQuestion,
}) {
  for (const [name, value] of Object.entries({ test, label, goal, difficulty })) {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`Prompt slot ${name} is empty.`);
  }
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Prompt slot count must be a positive integer.');
  const feedbackText = normalizeFeedback(feedback);
  const previousText = normalizePrevious(previousQuestion);
  /** @type {Record<string, string>} */
  const slots = { count: String(count), test, label, goal, difficulty };
  let user = USER_TEMPLATE.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!(name in slots)) throw new Error(`No value for prompt slot ${name}.`);
    return /** @type {Record<string, string>} */ (slots)[name];
  })
    .replace('[KUNCI_SESUAI_TEST]', test === 'TKP' ? TKP_KEY_RULE : TWK_TIU_KEY_RULE);

  if (feedbackText !== '' || previousText !== '') {
    const parts = ['\n\nKONTEKS PERBAIKAN (WAJIB):'];
    if (feedbackText !== '') parts.push(`Percobaan sebelumnya ditolak dengan masalah berikut:\n${feedbackText}`);
    if (previousText !== '') parts.push(`Soal sebelumnya yang harus diganti:\n${previousText}`);
    parts.push(
      'Buat soal pengganti yang lengkap dan utuh. Jangan menyalin, memparafrasekan, atau memakai ulang '
      + 'stem, angka, opsi, atau kunci soal sebelumnya. Soal baru harus lolos pemeriksaan independen dan '
      + 'tepat pada tingkat kesulitan yang diminta.',
    );
    user += parts.join('\n\n');
  }

  return [
    {
      role: 'system',
      content: 'Anda menyusun soal latihan. Bahasa Indonesia. Format JSON saja.\nKonteks: ini soal LATIHAN AI, bukan soal resmi CPNS/BKN.',
    },
    { role: 'user', content: user },
  ];
}
