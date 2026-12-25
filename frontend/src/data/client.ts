import type {
  AiRouting,
  AnalyticsSnapshot,
  AnswersPatch,
  BackupRecord,
  BackupSettings,
  BootstrapResponse,
  BulkDeleteResult,
  BulkDeleteSessionsResult,
  ConfigDeletionImpact,
  DeletionImpact,
  DuplicateCluster,
  ExamConfig,
  ExamConfigDraft,
  GenerationJob,
  GenerationRequest,
  Material,
  MaterialOffer,
  Notification,
  ModelCapabilities,
  Package,
  PackageDraft,
  ProviderView,
  Question,
  QuestionDraft,
  QuestionReport,
  RestoreValidation,
  ReviewQuestion,
  ScoreResult,
  SessionDetail,
  SessionSummary,
  SubmateriLeaf,
  Test,
  TrendSeries,
} from '../types/contracts'
import type { Result } from './errors'
import type { ProviderTestResult } from '../types/contracts'

/**
 * The one seam between screens and data (FRONTEND_MOCK_DATA_STRATEGY §1).
 * Every route is named exactly as in API_ENDPOINTS; each returns `Result<T>`, never throws.
 * At Gate 2 the only implementation is the mock.
 */
export type ApiClient = {
  bootstrap(): Promise<Result<BootstrapResponse>>

  /** Owner session state from the `HttpOnly` cookie; the token itself is never readable here. */
  authStatus(): Promise<Result<{ configured: boolean; authenticated: boolean }>>
  loginOwner(password: string): Promise<Result<{ authenticated: boolean }>>
  setupOwner(password: string): Promise<Result<{ authenticated: boolean }>>
  logoutOwner(): Promise<Result<{ authenticated: boolean }>>

  examConfigs(): Promise<Result<ExamConfig[]>>
  examConfig(id: string): Promise<Result<ExamConfig>>
  approveConfig(
    id: string,
    body: { configId: string; acknowledgedWarnings: string[] },
  ): Promise<Result<{ approvedByUserAt: string }>>
  /** `POST /exam-configs` — 201 with the config detail; an unknown field or an unacknowledged warning is a 400. */
  createExamConfig(body: ExamConfigDraft): Promise<Result<ExamConfig>>
  /** `GET /exam-configs/:id/deletion-impact` — blockers in words; `deletable` is the server's call. */
  configDeletionImpact(id: string): Promise<Result<ConfigDeletionImpact>>
  /** `DELETE /exam-configs/:id` — 204; 409 `CONFLICT` names the blocker reason (or `last_usable_config`). */
  deleteExamConfig(id: string): Promise<Result<null>>

  packages(mode?: 'tryout' | 'latihan'): Promise<Result<Package[]>>
  package(id: string): Promise<Result<Package>>
  createPackage(body: PackageDraft): Promise<Result<Package>>
  packageVersion(id: string, body: PackageDraft): Promise<Result<Package>>
  retirePackage(id: string): Promise<Result<Package>>
  /** `POST /packages/bulk-delete` — remove the selected packages and their sessions for good. */
  bulkDeletePackages(ids: string[]): Promise<Result<BulkDeleteResult>>
  startSession(body: { packageId: string; mode: 'tryout' | 'latihan' }): Promise<Result<{ sessionId: string }>>
  submateri(): Promise<Result<SubmateriLeaf[]>>

  sessions(mode?: 'tryout' | 'latihan'): Promise<Result<SessionSummary[]>>
  session(id: string): Promise<Result<SessionDetail>>
  /** `elapsedActiveMs` is the answer's cumulative active time (API_SPECIFICATION §7.5); omit it while no clock is wired. */
  saveAnswers(id: string, body: AnswersPatch, elapsedActiveMs?: number): Promise<Result<{ savedAt: string }>>
  /**
   * `POST /sessions/:id/resume` (E17) — rule 3: a save pauses the session, opening it resumes it. Rule 4: past the
   * duration the server submits the session itself, so `result` carries the score the screen must render
   * (AUD-103); it is `null` while the session is still open.
   */
  wakeSession(id: string): Promise<Result<{ activeMs: number; runningSince: string | null; expired: boolean; result: ScoreResult | null }>>
  /**
   * `POST /sessions/:id/pause` (E16) — persist the active time and stop the clock (`runningSince: null`). Idempotent
   * while the session is open; 409 once it is closed.
   */
  pauseSession(id: string): Promise<Result<{ activeMs: number; runningSince: null }>>
  submitSession(id: string, body: AnswersPatch): Promise<Result<ScoreResult>>
  rescoreSession(id: string): Promise<Result<ScoreResult>>
  sessionResult(id: string): Promise<Result<ScoreResult>>
  /** `GET /sessions/:id/questions?ids=…` — E78; one request per page, at most 20 ids (API_SPECIFICATION §7.7). */
  reviewQuestions(id: string, ids: string[]): Promise<Result<{ sessionId: string; questions: ReviewQuestion[] }>>
  deletionImpact(id: string): Promise<Result<DeletionImpact>>
  deleteSession(id: string): Promise<Result<null>>
  /** `POST /sessions/bulk-delete` — remove the selected history entries; one outcome per id. */
  bulkDeleteSessions(ids: string[]): Promise<Result<BulkDeleteSessionsResult>>

  analytics(): Promise<Result<AnalyticsSnapshot>>
  trends(competencyId: string): Promise<Result<TrendSeries>>
  materialsOffer(competencyId: string): Promise<Result<MaterialOffer>>
  drill(body: { competencyIds: string[] }): Promise<Result<{ sessionId: string; packageId: string }>>

  questions(filter: {
    text?: string
    test?: Test
    competencyId?: string
    difficulty?: 'easy' | 'medium' | 'hard'
    lifecycle?: Question['lifecycle']
  }): Promise<Result<Question[]>>
  question(id: string): Promise<Result<Question>>
  createQuestion(body: QuestionDraft): Promise<Result<Question>>
  activateQuestion(id: string): Promise<Result<Question>>
  archiveQuestion(id: string): Promise<Result<Question>>
  bulkArchive(ids: string[]): Promise<Result<Question[]>>
  /** `POST /questions/bulk-delete` — remove the selected questions for good (not archive). Answers the count removed. */
  bulkDeleteQuestions(ids: string[]): Promise<Result<BulkDeleteResult>>
  quarantineQuestion(id: string, reason: string): Promise<Result<Question>>
  duplicateClusters(): Promise<Result<DuplicateCluster[]>>
  reportQuestion(id: string, body: { severity: 'minor' | 'major' | 'critical'; category: string; note: string }): Promise<Result<null>>
  questionReports(): Promise<Result<QuestionReport[]>>
  decideReport(id: string, body: { decision: 'repaired' | 'withdrawn' | 'rejected' }): Promise<Result<QuestionReport>>

  materials(): Promise<Result<Material[]>>
  material(id: string): Promise<Result<Material>>
  createMaterial(body: { title: string; contentType: Material['contentType']; scope: Material['scope']; body: string; sources: Material['sources'] }): Promise<Result<Material>>
  approveMaterial(id: string): Promise<Result<Material>>
  retireMaterial(id: string): Promise<Result<Material>>

  providers(): Promise<Result<ProviderView[]>>
  createProvider(body: {
    preset: 'openrouter' | 'openai_compatible' | 'ollama' | 'custom'
    name: string
    baseUrl: string
    key: string
    timeoutMs: number
    retries: number
  }): Promise<Result<ProviderView>>
  updateProvider(id: string, body: { baseUrl?: string; timeoutMs?: number; defaultModel?: string }): Promise<Result<ProviderView>>
  /** `DELETE /providers/:id` — 204; the row, its credential and its routing entry are gone. A provider that carried
   * the global model leaves the global default empty (`GET /ai-routing` → `default: null`). */
  deleteProvider(id: string): Promise<Result<null>>
  /** `POST /providers/:id/test` — a failed test is a 200 with `ok: false` and the registry code of the failure. */
  testProvider(id: string, modelId?: string): Promise<Result<ProviderTestResult>>
  saveCapabilities(id: string, body: ModelCapabilities): Promise<Result<ProviderView>>
  refreshModels(id: string): Promise<Result<string[]>>
  /** `GET /ai-routing` — the one global model (`default`), or `{providerId: null, modelId: null}` when unset. */
  routing(): Promise<Result<AiRouting>>
  /** `PUT /ai-routing` — set the global model. A provider id that does not exist is a 400 `VALIDATION_FAILED`. */
  saveRouting(body: AiRouting): Promise<Result<AiRouting>>

  createGenerationJob(body: GenerationRequest): Promise<Result<{ jobId: string }>>
  generationJobs(): Promise<Result<GenerationJob[]>>
  generationJob(jobId: string): Promise<Result<GenerationJob>>
  retryGenerationJob(jobId: string): Promise<Result<GenerationJob>>
  notifications(): Promise<Result<Notification[]>>
  markNotification(id: string, body: { read?: boolean; dismissed?: boolean }): Promise<Result<Notification>>
  markAllNotificationsRead(): Promise<Result<Notification[]>>

  backupSettings(): Promise<Result<BackupSettings>>
  saveBackupSettings(body: BackupSettings): Promise<Result<BackupSettings>>
  backups(): Promise<Result<BackupRecord[]>>
  runBackup(): Promise<Result<BackupRecord>>
  validateRestore(archivePath: string): Promise<Result<RestoreValidation>>
  restore(archivePath: string): Promise<Result<{ restoreId: string }>>
}
