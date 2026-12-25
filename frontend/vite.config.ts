import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Local-first: bound to loopback only (NFR-1). `/api/v1` is proxied so the browser stays same-origin: the backend
// sends no CORS headers and has no OPTIONS handler, so a direct cross-origin call from :5173 would be refused.
// `changeOrigin` rewrites the forwarded Host to 127.0.0.1:4317, which the backend's loopback Host guard requires.
const proxy = {
  '/api/v1': { target: 'http://127.0.0.1:4317', changeOrigin: true },
}

// The production shell gets a CSP; the dev server is excluded because Vite's HMR preamble is inline.
const productionCsp = {
  name: 'tryoutsim-production-csp',
  apply: 'build' as const,
  transformIndexHtml(html: string) {
    const meta =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; ' +
      "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
      "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'\">"
    return html.replace('</head>', `    ${meta}\n  </head>`)
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss(), productionCsp],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
})
