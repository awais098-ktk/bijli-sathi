import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Relative asset paths — the same dist must work inside Capacitor
  // (https://localhost) and on GitHub Pages (…/bijli-sathi/ subpath).
  base: './',
  server: {
    port: 5180,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:8100' },
  },
})
