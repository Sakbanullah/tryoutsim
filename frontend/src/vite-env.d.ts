/// <reference types="vite/client" />

/** `VITE_API_MODE=mock` selects the fixture client; unset (the default) talks to the backend over `/api/v1`. */
interface ImportMetaEnv {
  readonly VITE_API_MODE?: string
}
