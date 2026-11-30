/**
 * `question.twk_2026` template, version `1` (PROMPT_SPECIFICATION §3).
 *
 * Structure and invariant text are copied from the canonical doc; the
 * `{{goal}}` slot is filled from the taxonomy row, never hard-coded (§1 rule 3).
 * Wording changes are a new version file, never an edit (§1 rule 1).
 */

export const QUESTION_PROMPT = Object.freeze({ id: 'question.twk_2026', version: '1' });

/** The key shape a TWK/TIU question carries (SCORING_METHODOLOGY: one keyed option at the per-question maximum). */
const TWK_TIU_KEY_RULE = 'tepat satu opsi bernilai 5, sisanya 0, tanpa "optionJustifications"';
/** The key shape a TKP question carries (each option a distinct weight 1–5 with a one-sentence reason). */
const TKP_KEY_RULE = 'setiap opsi berbobot bilangan bulat 1–5 yang berbeda, salah satunya 5, dengan "optionJustifications" berisi satu kalimat untuk SETIAP huruf opsi';

/** The user-message body template. Slots: `{{count}}` `{{test}}` `{{label}}` `{{goal}}` `{{difficulty}}`. */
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

Kunci jawaban untuk test TWK/TIU (tepat satu opsi bernilai 5, sisanya 0; tanpa "optionJustifications"):
{ "optionScores": {"A": 5, "B": 0, "C": 0, "D": 0, "E": 0}, "unansweredScore": 0, "maxScore": 5 }

Kunci jawaban untuk test TKP (skenario perilaku; setiap opsi berbobot bilangan bulat 1–5 yang berbeda,
salah satunya 5; sertakan "optionJustifications" berisi SATU kalimat untuk SETIAP huruf opsi):
{ "optionScores": {"A": 5, "B": 4, "C": 3, "D": 2, "E": 1},
  "optionJustifications": {"A": "...", "B": "...", "C": "...", "D": "...", "E": "..."},
  "unansweredScore": 0, "maxScore": 5 }

Output JSON sesuai skema:
{ "questions": [ { "stem": ..., "options": [{"key":"A","text":...}, ...],
  "answerKey": <kunci sesuai test di atas>, "explanation": ... } ] }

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
    // The key a TWK/TIU question is stored with is the SKD weight pair, whatever the model proposes: the only correct
    // answer is worth 5 (the per-question maximum the config freezes) and the four distractors 0. The model's own key is
    // replaced, never trusted, because SKD arithmetic is 5/0 per question and the app refuses any other shape.
    .replace('[KUNCI_SESUAI_TEST]', test === 'TKP' ? TKP_KEY_RULE : TWK_TIU_KEY_RULE);
  return [
    {
      role: 'system',
      content: 'Anda menyusun soal latihan. Bahasa Indonesia. Format JSON saja.\nKonteks: ini soal LATIHAN AI, bukan soal resmi CPNS/BKN.',
    },
    { role: 'user', content: user },
  ];
}
