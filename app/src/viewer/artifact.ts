// 아티팩트 칸: AI가 만든 웹 페이지·그림(SVG)·순서도(mermaid)를 이 프레임 안에서 띄운다. PC 앱과 폰 웹 앱이 함께 쓴다.
//
// 이 프레임은 출처가 없고(sandbox) CSP가 바깥 요청을 모두 막는다(main/files/viewer-assets.ts의 ARTIFACT_CSP):
// 여기서 도는 스크립트는 앱의 명령·저장 공간·인터넷에 닿지 못한다. 다른 주소로 옮겨 가는 것은 품은 화면의 frame-src가 막는다.
// 품은 화면이 글을 postMessage로 건네면(type: artifact) 그 글로 문서를 바꿔 쓴다. 바깥 링크는 열지 않고 품은 화면에 알려, 사용자에게 묻고 연다.
import type { ArtifactKind } from '../shared/api'

interface Given {
  krillspaceViewer: 1
  type: 'artifact'
  kind: ArtifactKind
  content: string
}

/** 아티팩트의 스크립트보다 먼저 도는 것: 저장 공간 흉내(이 프레임에는 없어 부르면 오류가 난다), 바깥 링크와 Esc, 다 그렸다는 알림 */
const PRELUDE = `<script>(()=>{
const post=(m)=>parent.postMessage(Object.assign({krillspaceViewer:1},m),'*');
for(const name of ['localStorage','sessionStorage']){const m=new Map();
const s={getItem:(k)=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:(k)=>{m.delete(String(k))},clear:()=>m.clear(),key:(i)=>[...m.keys()][i]??null,get length(){return m.size}};
try{Object.defineProperty(window,name,{value:s,configurable:true})}catch{}}
const link=(u)=>{try{const x=new URL(u,'https://none.invalid/');if(/^https?:$/.test(x.protocol)&&x.hostname!=='none.invalid')post({type:'link',href:x.href})}catch{}};
for(const n of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport'])try{Object.defineProperty(window,n,{value:undefined})}catch{}
window.open=(u)=>{link(String(u??''));return null};
addEventListener('click',(e)=>{const a=e.target instanceof Element?e.target.closest('a[href]'):null;if(!a)return;const h=a.getAttribute('href')||'';if(h.startsWith('#')||/^(data|blob|javascript):/i.test(h))return;e.preventDefault();link(h)});
addEventListener('keydown',(e)=>{if(e.key==='Escape'&&!e.defaultPrevented)post({type:'key',key:'Escape'})});
addEventListener('load',()=>{const c=getComputedStyle(document.documentElement).colorScheme;post({type:'ready',dark:/dark/.test(c)&&matchMedia('(prefers-color-scheme: dark)').matches||/^dark$/.test(c)})});
})()</script>`

const post = (m: Record<string, unknown>) => window.parent.postMessage({ krillspaceViewer: 1, ...m }, '*')

/** 글 앞쪽의 알맞은 자리에 준비 스크립트를 넣는다(doctype 앞에 넣으면 옛날 방식으로 그린다) */
export function withPrelude(html: string): string {
  const at = /<head(\s[^>]*)?>/i.exec(html) ?? /<html(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html)
  if (!at) return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${PRELUDE}${html}`
  const end = at.index + at[0].length
  return html.slice(0, end) + PRELUDE + html.slice(end)
}

const page = (body: string, dark = false) =>
  withPrelude(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{color-scheme:${dark ? 'dark' : 'light'}}body{margin:0;padding:16px;box-sizing:border-box;min-height:100vh;display:grid;place-items:center}svg{max-width:100%;height:auto}</style></head><body>${body}</body></html>`,
  )

const write = (html: string) => {
  document.open()
  document.write(html)
  document.close()
}

async function show(m: Given): Promise<void> {
  if (m.kind === 'mermaid') {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', maxTextSize: 100_000 })
    const { svg } = await mermaid.render('krillspace-artifact', m.content)
    return write(page(svg, dark))
  }
  write(m.kind === 'svg' ? page(m.content) : withPrelude(m.content))
}

if (window.parent !== window) {
  window.addEventListener('message', (e) => {
    const m = e.data as Given | null
    if (e.source !== window.parent || m?.krillspaceViewer !== 1 || m.type !== 'artifact') return
    show(m).catch((err: unknown) => post({ type: 'error', text: (err instanceof Error ? err.message : String(err)).slice(0, 300) }))
  })
  post({ type: 'want' })
}
