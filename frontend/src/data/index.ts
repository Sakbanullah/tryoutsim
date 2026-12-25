import type { ApiClient } from './client'
import { httpClient } from './httpClient'
import { mockClient } from '../mock/mockClient'

/**
 * The app's single data entry point. The backend over `/api/v1` is the default; `VITE_API_MODE=mock` selects the
 * Gate 2 fixture client explicitly, so a build cannot ship mock data by accident. No screen knows which one answered.
 */
export const api: ApiClient = import.meta.env.VITE_API_MODE === 'mock' ? mockClient : httpClient

export { toOutcome } from './errors'
export type { Failure, Result } from './errors'
export type { ApiClient } from './client'
