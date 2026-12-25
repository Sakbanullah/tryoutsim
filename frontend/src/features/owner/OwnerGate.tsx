/**
 * Owner gate for the Kelola area (AUD-135). The learner surface stays open; every `/lainnya/*` screen asks the server
 * for the owner cookie first and shows one accessible password form when there is no session. The cookie itself is
 * `HttpOnly`, so this component never sees a token — only `authenticated`.
 */

import { createContext, useCallback, useContext, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { api } from '../../data'
import { Button, ErrorState, Field, Panel, Skeleton, controlClass } from '../../ui/ui'
import { PageHeader } from '../../ui/page'

type SessionState = 'loading' | 'anonymous' | 'owner' | 'error'

/** Logout is offered by the screens inside the gate, not by the form that opens it. */
const OwnerContext = createContext<{ logout: () => Promise<void> } | null>(null)

/** Access the owner session from inside the gate; throws when a screen is mounted outside it. */
export function useOwnerSession() {
  const value = useContext(OwnerContext)
  if (value === null) throw new Error('useOwnerSession must be used inside OwnerGate')
  return value
}

/**
 * The password form, in its two server-defined modes: first-run setup when no credential exists, login otherwise.
 * @param {{configured: boolean, onDone: () => void}} props
 */
function OwnerLogin({ configured, onDone }: { configured: boolean; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hintId = useId()
  const title = configured ? 'Masuk sebagai owner' : 'Buat kata sandi owner'

  /** Submit once; the message says why it failed, never a raw server string. */
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (!configured && password !== confirm) {
      setError('Konfirmasi kata sandi tidak sama.')
      return
    }
    setBusy(true)
    const result = configured ? await api.loginOwner(password) : await api.setupOwner(password)
    setBusy(false)
    if (result.ok) {
      onDone()
      return
    }
    const failure = result.failure
    if (failure.status === 401) setError('Kata sandi salah.')
    else if (failure.status === 429) setError('Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi.')
    else if (failure.status === 400 && 'fields' in failure) setError(failure.fields[0]?.message ?? 'Kata sandi belum memenuhi syarat.')
    else setError('Tidak bisa masuk sekarang. Periksa apakah backend berjalan, lalu coba lagi.')
  }

  return (
    <div className="animate-rise mx-auto w-full max-w-[560px] py-10">
      <PageHeader
        eyebrow="Kelola"
        title={title}
        lead={
          configured
            ? 'Kelola berisi soal, konfigurasi ujian, dan pengaturan AI. Masuk dengan kata sandi owner perangkat ini.'
            : 'Belum ada kata sandi owner. Buat satu kata sandi kuat (minimal 12 karakter) untuk membuka Kelola.'
        }
      />
      <Panel className="mt-6 p-6">
        <form onSubmit={submit} className="space-y-5" aria-describedby={error ? undefined : hintId}>
          <Field
            label="Kata sandi owner"
            hint={configured ? undefined : 'Minimal 12 karakter. Tidak ditampilkan lagi setelah disimpan.'}
            error={error ?? undefined}
          >
            {({ id, describedBy, invalid }) => (
              <div className="flex gap-2">
                <input
                  id={id}
                  type={visible ? 'text' : 'password'}
                  autoComplete={configured ? 'current-password' : 'new-password'}
                  className={controlClass(invalid)}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-describedby={describedBy}
                  required
                />
                <button
                  type="button"
                  onClick={() => setVisible((current) => !current)}
                  aria-pressed={visible}
                  aria-label={visible ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                  className="shrink-0 rounded-[12px] border border-border-strong bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-surface-muted"
                >
                  {visible ? 'Sembunyikan' : 'Tampilkan'}
                </button>
              </div>
            )}
          </Field>

          {configured ? null : (
            <Field label="Ulangi kata sandi">
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type={visible ? 'text' : 'password'}
                  autoComplete="new-password"
                  className={controlClass(invalid)}
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  aria-describedby={describedBy}
                  required
                />
              )}
            </Field>
          )}

          <p id={hintId} className="text-sm leading-relaxed text-muted">
            Peserta tidak perlu masuk. Halaman Belajar, Tryout, dan Progres tetap terbuka tanpa kata sandi.
          </p>

          <Button type="submit" disabled={busy || password.length === 0}>
            {busy ? 'Memeriksa…' : configured ? 'Masuk' : 'Buat kata sandi'}
          </Button>
        </form>
      </Panel>
    </div>
  )
}

/**
 * Ask the server once, then render the login form or the Kelola screens. A failed status call is an error state with
 * a retry, never a blank page.
 * @param {{children: ReactNode}} props
 */
export function OwnerGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>('loading')
  const [configured, setConfigured] = useState(true)

  const check = useCallback(async () => {
    setState('loading')
    const result = await api.authStatus()
    if (!result.ok) {
      setState('error')
      return
    }
    setConfigured(result.data.configured)
    setState(result.data.authenticated ? 'owner' : 'anonymous')
  }, [])

  useEffect(() => {
    void check()
  }, [check])

  /** Drop the cookie server-side, then show the form again. */
  const logout = useCallback(async () => {
    await api.logoutOwner()
    setState('anonymous')
  }, [])

  if (state === 'loading') {
    return (
      <div className="mx-auto w-full max-w-[560px] py-10">
        <Skeleton lines={4} />
      </div>
    )
  }
  if (state === 'error') {
    return (
      <div className="mx-auto w-full max-w-[560px] py-10">
        <ErrorState message="Status owner tidak bisa dibaca. Periksa koneksi ke backend, lalu coba lagi." retry={() => void check()} />
      </div>
    )
  }
  if (state === 'anonymous') {
    return <OwnerLogin configured={configured} onDone={() => setState('owner')} />
  }
  return <OwnerContext.Provider value={{ logout }}>{children}</OwnerContext.Provider>
}
