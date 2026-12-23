/**
 * `question.twk_2026` template, version `3` (PROMPT_SPECIFICATION §3).
 *
 * Version 3 keeps the version 2 SVG contract byte-for-byte in spirit and adds the
 * approved K1/K2/K3 (K3' for TKP) difficulty anchors and bands. It also accepts a
 * regeneration context: the reviewer's specific issues and the previous candidate,
 * so a retry is a complete replacement rather than a paraphrase.
 *
 * Versions 1 and 2 are not edited.
 */

export const QUESTION_PROMPT = Object.freeze({ id: 'question.twk_2026', version: '3' });

const TWK_TIU_KEY_RULE = 'tepat satu opsi bernilai 5, sisanya 0, tanpa "optionJustifications"';
const TKP_KEY_RULE = 'setiap opsi berbobot bilangan bulat 1–5 (bobot boleh sama), tepat satu opsi bernilai 5, dengan "optionJustifications" berisi satu kalimat untuk SETIAP huruf opsi';

const RUBRIC_ANCHORS = `Rubrik kesulitan (wajib; jumlahkan K1+K2+K3, atau K1+K2+K3' untuk TKP):
  K1 langkah: 0 = satu recall/operasi; 1 = 2-3 langkah jelas; 2 = >=4 langkah, bercabang, atau dua aturan digabung.
  K2 transformasi: 0 = jawaban langsung; 1 = satu terjemahan (teks->tabel, rumus->nilai, premis->kesimpulan);
     2 = beberapa terjemahan atau representasi antara (encoding, urutan, model).
  K3 distraktor (TWK/TIU): 0 = jelas salah; 1 = masuk akal tetapi gugur dengan satu cek;
     2 = near-miss, memakai kesalahan umum, tiap opsi harus diperiksa.
  K3' opsi (TKP): 0 = satu opsi jelas terbaik; 1 = dua opsi bersaing; 2 = >=3 opsi dapat dipertahankan, trade-off halus.
  Total 0-2 = mudah, 3-4 = sedang, 5-6 = susah. Soal harus benar-benar berada pada label {{difficulty}}.
  Jangan menaikkan kesulitan dengan stem panjang, jebakan bahasa, atau ambiguitas; itu cacat kualitas, bukan kesulitan.`;

const USER_TEMPLATE = `Buat {{count}} soal pilihan ganda untuk kompetensi:
  test: {{test}}
  kompetensi: {{label}}
  tujuan resmi kompetensi (untuk dasar, bukan untuk dicantumkan): {{goal}}
  tingkat kesulitan: {{difficulty}}

${RUBRIC_ANCHORS}

Setiap soal:
- 5 opsi bertanda A, B, C, D, E; teks tiap opsi berbeda.
- Aturan kunci mengikuti [KUNCI_SESUAI_TEST].
- Setiap soal harus utuh dan berdiri sendiri; jawaban tepat satu opsi; penjelasan singkat alasan
  kunci benar dan mengapa pengecoh salah.
- TIDAK membuat dua soal yang isinya sama.
- TIDAK menuliskan "Soal Resmi", "Soal CPNS/BKN", atau logo resmi.
- Tentukan sendiri apakah soal membutuhkan ilustrasi visual. Soal teks biasa TIDAK boleh memuat SVG.
- Jika soal membutuhkan ilustrasi, sertakan SVG inline yang benar-benar menggambarkan isi soal,
  konsisten dengan angka, label, urutan dan jawaban. Jangan memakai placeholder, URL gambar,
  data URI, atau teks deskripsi sebagai pengganti SVG.
- SVG boleh dipasang pada stem dan/atau opsi jawaban. Ilustrasi opsi hanya boleh dipakai bila opsi
  tersebut memang representasi visual (misalnya pilihan figural), bukan untuk menghias opsi teks.
- Setiap SVG wajib berupa satu elemen <svg> dengan atribut xmlns="http://www.w3.org/2000/svg" dan
  viewBox. Dilarang script, event handler, foreignObject, elemen image, style, animasi, referensi
  eksternal, dan URL javascript:/data:/file:/blob:. Gunakan elemen dan atribut SVG dasar saja.
- Setiap SVG wajib memiliki alt singkat yang menjelaskan gambar. Ukuran markup maksimal 16 KiB.
- Jika SVG tidak bisa dibuat dengan benar, jangan keluarkan soal itu sebagai soal lengkap.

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
      "assets": { "stemAsset": { "kind": "svg", "markup": "<svg ...>...</svg>", "alt": "..." } },
      "options": [
        {"key":"A","text":"...","asset":{"kind":"svg","markup":"<svg ...>...</svg>","alt":"..."}},
        {"key":"B","text":"..."}
      ],
      "answerKey": <kunci sesuai test di atas>,
      "explanation": "..."
    }
  ]
}

Field "assets" dan "asset" pada opsi boleh dihilangkan bila soal tidak memerlukan ilustrasi.
Jika mode JSON tidak tersedia, keluarkan JSON di dalam fence \`\`\`json\`\`\`.`;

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
