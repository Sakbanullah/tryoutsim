/**
 * Explanation self-consistency gates (V-15a/b/c):
 *
 * - V-15a: the text must not contain a self-correction marker ("maaf, kunci
 *   seharusnya…"). A correction note is a sign the generator changed its mind
 *   after writing the key; the candidate is refused, never repaired.
 * - V-15b: explicit key claims must resolve to exactly one option and that
 *   option must be the keyed one. Ambiguous or conflicting claims fail.
 * - V-15c: the keyed option text must appear verbatim after whitespace and
 *   punctuation normalisation. For TKP the top weight option is used; ties must
 *   all appear.
 *
 * Pure: no clock, database or provider. The caller passes a key that already
 * passed `validateAnswerKey`, so this module never re-implements key shape rules.
 */

const OPTION_KEYS = Object.freeze(['A', 'B', 'C', 'D', 'E']);

/**
 * Phrases that identify a generated self-correction. Kept narrow on purpose:
 * "rencana perbaikan" is ordinary content, while "perbaiki kunci" is not.
 */
export const SELF_CORRECTION_PATTERNS = Object.freeze([
  /(?:^|\n)\s*(?:maaf|mohon maaf)\b/i,
  /\bhmm+\b/i,
  /\b(?:perbaiki|memperbaiki|diperbaiki)\s+(?:kunci|jawaban|opsi|soal|penjelasan)\b/i,
  /\b(?:koreksi|mengoreksi)\s*(?::|\s+(?:kunci|jawaban|opsi|soal|penjelasan))\b/i,
  /\bperbaikan\s*:\s*(?:kunci|jawaban|opsi|soal|penjelasan)\b/i,
  /\b(?:salah|keliru)\s+(?:tulis|ketik|kunci|jawaban)\b/i,
  /\b(?:kunci|jawaban|opsi)\s+(?:di\s+)?(?:atas|sebelumnya)\s+(?:salah|keliru)\b/i,
  /\bseharusnya\s+(?:kunci|jawabannya|jawaban|opsinya|opsi)\b/i,
  /\bseharusnya\s+[A-E]\b/i,
  /\b(?:catatan|koreksi)\s*:\s*(?:kunci|jawaban|opsi|skor)\b/i,
  /\b(?:ada\s+)?typo\s+(?:pada|di)\s+(?:kunci|jawaban|opsi)\b/i,
]);

/**
 * Claims that explicitly name the key. Each pattern captures one option letter.
 * Bare "opsi A" is deliberately absent: it is ordinary prose, not a key claim.
 */
const KEY_CLAIM_PATTERNS = Object.freeze([
  /\bkunci(?:\s+jawaban)?(?:\s+yang)?\s*(?:benar|tepat)?\s*(?:adalah|yaitu|:|=|-)?\s*\b([A-E])\b/gi,
  /\b([A-E])\s+(?:adalah\s+)?(?:kunci|jawaban)(?:\s+yang)?\s+(?:benar|tepat)\b/gi,
  /\bjawaban(?:\s+yang)?\s+(?:benar|tepat)\s*(?:adalah|yaitu|:|=|-)?\s*\b([A-E])\b/gi,
  /\bopsi\s+([A-E])\s+(?:yang\s+)?(?:paling\s+)?(?:tepat|benar)\b/gi,
  /\b([A-E])\s+(?:adalah\s+)?(?:opsi|pilihan)\s+(?:yang\s+)?(?:paling\s+)?(?:tepat|benar)\b/gi,
]);

/**
 * Normalise text for a verbatim option-text comparison. Case, diacritics,
 * punctuation and whitespace differences are ignored; words and digits are not.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeForMatch(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The same text with spaces removed, for punctuation/spacing variants of a multi-word option. */
function compactForMatch(value) {
  return normalizeForMatch(value).replace(/\s+/g, '');
}

/**
 * Return the first self-correction phrase, or null.
 * @param {unknown} explanation
 * @returns {string | null}
 */
export function detectSelfCorrection(explanation) {
  if (typeof explanation !== 'string') return null;
  for (const pattern of SELF_CORRECTION_PATTERNS) {
    const match = pattern.exec(explanation);
    if (match !== null) return match[0];
  }
  return null;
}

/**
 * Collect distinct option letters the explanation explicitly names as the key.
 * @param {unknown} explanation
 * @returns {string[]}
 */
export function extractKeyClaims(explanation) {
  if (typeof explanation !== 'string') return [];
  const claims = new Set();
  for (const pattern of KEY_CLAIM_PATTERNS) {
    for (const match of explanation.matchAll(pattern)) claims.add(match[1].toUpperCase());
  }
  return [...claims];
}

/**
 * Options carrying the maximum weight. A TWK/TIU key has exactly one; a TKP key
 * may tie, and every tied option must appear in the explanation.
 * @param {string} test
 * @param {{optionScores?: Record<string, unknown>} | null | undefined} key
 * @returns {string[]}
 */
function topOptionKeys(test, key) {
  const scores = key?.optionScores;
  if (scores === null || typeof scores !== 'object') return [];
  const entries = Object.entries(scores).filter(([, weight]) => Number.isSafeInteger(weight));
  if (entries.length === 0) return [];
  const max = Math.max(...entries.map(([, weight]) => Number(weight)));
  return entries.filter(([, weight]) => Number(weight) === max).map(([option]) => option);
}

/**
 * Evaluate V-15a/b/c.
 *
 * @param {object} input
 * @param {string} input.test
 * @param {string} input.explanation
 * @param {{key: string, text: string}[]} input.options
 * @param {{optionScores?: Record<string, number>} | null} input.key a validated key
 * @param {boolean} [input.requireKeyClaim] require exactly one explicit key
 *   claim. The reviewed v4 contract always composes one, so it passes this on.
 * @returns {{
 *   selfCorrection: string | null,
 *   claims: string[],
 *   topKeys: string[],
 *   claimOk: boolean,
 *   textOk: boolean,
 *   missingTexts: string[],
 * }}
 */
export function explanationConsistency({ test, explanation, options, key, requireKeyClaim = false }) {
  const selfCorrection = detectSelfCorrection(explanation);
  const claims = extractKeyClaims(explanation);
  const topKeys = topOptionKeys(test, key);
  const optionTexts = Array.isArray(options)
    ? options
      .filter((option) => option !== null && typeof option === 'object' && OPTION_KEYS.includes(option.key))
      .map((option) => ({ key: option.key, text: typeof option.text === 'string' ? option.text : '' }))
    : [];
  const topSet = new Set(topKeys);
  const claimOk = claims.length === 0
    ? requireKeyClaim !== true
    : claims.length === 1 && topSet.has(claims[0]);

  const normalizedExplanation = normalizeForMatch(explanation);
  const compactExplanation = compactForMatch(explanation);
  const missingTexts = optionTexts
    .filter((option) => topSet.has(option.key))
    .filter((option) => {
      const normalizedText = normalizeForMatch(option.text);
      if (normalizedText === '') return true;
      // Token boundaries matter: option "dua" must not match "kedua".
      if (` ${normalizedExplanation} `.includes(` ${normalizedText} `)) return false;
      // "Rp 360.000" and "Rp360.000" are the same option text; only a multi-word
      // option may use the compact form, so "15" never matches "150".
      return !(normalizedText.includes(' ') && compactExplanation.includes(compactForMatch(option.text)));
    })
    .map((option) => option.key);
  const textOk = topKeys.length > 0 && missingTexts.length === 0;

  return { selfCorrection, claims, topKeys, claimOk, textOk, missingTexts };
}
