import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const upstream = 'http://127.0.0.1:3002'

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': upstream, '/assets': upstream } },
  preview: { proxy: { '/api': upstream, '/assets/atlases': upstream } },
})
