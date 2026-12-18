import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// 배포 빌드에만 엄격한 CSP를 넣는다. 개발 서버는 HMR 때문에 인라인 스크립트가 필요하다.
// krillspace-file: 은 미리보기 주소다(이미지, 동영상, 소리, PDF 틀). 메인이 토큰을 준 파일만 나온다.
// krillspace-viewer: 는 문서 뷰어다(src/viewer). 앱 화면과 출처가 다른 격리 프레임에서 돈다.
// krillspace-plugin: 은 화면 플러그인이다. 문서 뷰어처럼 출처가 없는 격리 프레임에서 돈다.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: krillspace-file:; media-src krillspace-file:; frame-src krillspace-file: krillspace-viewer: krillspace-plugin:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

export default defineConfig({
  main: {
    // chokidar, node-diff3, cborg는 ESM 전용이라 메인 번들에 포함한다
    build: { externalizeDeps: { exclude: ['chokidar', 'readdirp', 'node-diff3', 'cborg'] } },
  },
  preload: {
    // 샌드박스 프리로드는 단일 CommonJS 파일이어야 한다. plugin은 코드 플러그인의 숨은 창, extract는 문서 글 뽑기 창, web은 플러그인이 웹 페이지를 읽는 창에 붙는 것
    build: { externalizeDeps: false, rollupOptions: { input: { index: 'src/preload/index.ts', plugin: 'src/preload/plugin.ts', extract: 'src/preload/extract.ts', web: 'src/preload/web.ts', webbar: 'src/preload/webbar.ts' } } },
  },
  renderer: {
    plugins: [
      react(),
      {
        name: 'krillspace-csp',
        transformIndexHtml(html, ctx) {
          return ctx.server ? html : html.replace('<!--csp-->', `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
        },
      },
    ],
  },
})
