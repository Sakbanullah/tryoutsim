/**
 * `question.twk_2026` template, version `2` (PROMPT_SPECIFICATION §1, AUD-107).
 *
 * Version 2 extends version 1 with optional inline SVG illustrations for question stems and
 * answer options. Version 1 is not edited. The exact wording is immutable within this file.
 */

export const QUESTION_PROMPT = Object.freeze({ id: 'question.twk_2026', version: '2' });

const TWK_TIU_KEY_RULE = 'tepat satu opsi bernilai 5, sisanya 0, tanpa "optionJustifications"';
const TKP_KEY_RULE = 'setiap opsi berbobot bilangan bulat 1–5 yang berbeda, salah satunya 5, dengan "optionJustifications" berisi satu kalimat untuk SETIAP huruf opsi';

const USER_TEMPLATE = `Buat {{count}} soal pilihan ganda untuk kompetensi:
  test: {{test}}
  kompetensi: {{label}}
  tujuan resmi kompetensi (untuk dasar, bukan untuk dicantumkan): {{goal}}
  tingkat kesulitan: {{difficulty}}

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

/**
 * Build the messages for one batch.
 *
 * @param {{count: number, test: string, label: string, goal: string, difficulty: string}} values
 * @returns {{role: 'system'|'user', content: string}[]}
 */
export function buildQuestionMessages({ count, test, label, goal, difficulty }) {
  for (const [name, value] of Object.entries({ test, label, goal, difficulty })) {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`Prompt slot ${name} is empty.`);
  }
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Prompt slot count must be a positive integer.');
  /** @type {Record<string, string>} */
  const slots = { count: String(count), test, label, goal, difficulty };
  const user = USER_TEMPLATE.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!(name in slots)) throw new Error(`No value for prompt slot ${name}.`);
    return /** @type {Record<string, string>} */ (slots)[name];
  })
    .replace('[KUNCI_SESUAI_TEST]', test === 'TKP' ? TKP_KEY_RULE : TWK_TIU_KEY_RULE);
  return [
    {
      role: 'system',
      content: 'Anda menyusun soal latihan. Bahasa Indonesia. Format JSON saja.\nKonteks: ini soal LATIHAN AI, bukan soal resmi CPNS/BKN.',
    },
    { role: 'user', content: user },
  ];
}
