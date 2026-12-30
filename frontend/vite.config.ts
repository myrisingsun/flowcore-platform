import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// В docker-compose цель прокси задаётся переменной VITE_API_PROXY.
const apiProxy = process.env.VITE_API_PROXY ?? 'http://localhost:8000'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: apiProxy, changeOrigin: true },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    css: true,
    // раннер CI делит машину с тестами backend: 5 с по умолчанию под нагрузкой не хватает
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
