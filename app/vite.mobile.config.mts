import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// 폰 웹 앱(src/mobile)을 out/mobile로 빌드한다. 메인의 폰 연결(mobile/gateway.ts)이 이 PC의 Tailscale 주소에서 내준다.
// 인라인 스크립트를 만들지 않는다(gateway의 CSP가 script-src 'self'만 허락한다)
export default defineConfig({
  root: 'src/mobile',
  // 상대 주소: Tailscale에서는 /, 중계 서버에서는 /r/<방>/ 아래에서 열린다
  base: './',
  logLevel: 'warn',
  plugins: [react()],
  build: {
    outDir: '../../out/mobile',
    emptyOutDir: true,
    modulePreload: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4096,
    rollupOptions: { output: { entryFileNames: 'assets/[name]-[hash].js', chunkFileNames: 'assets/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' } },
  },
})
