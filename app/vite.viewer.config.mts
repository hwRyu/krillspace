import { cpSync } from 'node:fs'
import { defineConfig } from 'vite'

// 문서 뷰어(src/viewer)를 out/viewer로 빌드한다. 메인이 krillspace-viewer://app/… 주소로 내보낸다.
// 앱 화면과 따로 빌드하는 까닭: 뷰어는 앱 화면과 출처가 다른 격리 프레임에서 돌고, 개발 서버 없이 항상 빌드한 파일로 띄운다.
export default defineConfig({
  root: 'src/viewer',
  base: './',
  logLevel: 'warn',
  // pdf.js의 문자표와 표준 글꼴을 뷰어 폴더에 둔다(PDF에 글꼴이 들어 있지 않은 한중일 글자를 그리려고)
  plugins: [
    {
      name: 'pdfjs-data',
      closeBundle() {
        for (const d of ['cmaps', 'standard_fonts']) cpSync(`node_modules/pdfjs-dist/${d}`, `out/viewer/pdfjs/${d}`, { recursive: true })
      },
    },
  ],
  build: {
    outDir: '../../out/viewer',
    emptyOutDir: true,
    // 인라인 스크립트와 미리 불러오기 링크를 만들지 않는다(뷰어의 CSP가 막는다)
    modulePreload: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 8192,
    // index는 미리보기 프레임, extract는 메인이 숨은 창에서 띄우는 글 뽑기(AI의 file.text), artifact는 AI가 만든 아티팩트 칸
    rollupOptions: { input: { index: 'src/viewer/index.html', extract: 'src/viewer/extract.html', artifact: 'src/viewer/artifact.html' } },
  },
})
