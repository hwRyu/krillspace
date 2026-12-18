// 변경: 기기와 문서의 조합마다 일련번호와 직전 변경 해시로 체인을 이룬다.
//
// 본문 필드(짧은 이름은 변경 하나의 크기를 줄이기 위한 것이다)
//   v   형식 버전(1)
//   t   'chg'
//   w   워크스페이스 ID(16바이트)
//   o   문서 ID(16바이트)
//   s   비공개 채널 ID(16바이트). 워크스페이스 문서에는 없다
//   d   작성 기기의 공개 키(32바이트)
//   n   일련번호. 기기·문서마다 1부터
//   p   직전 변경의 해시(32바이트). 첫 변경은 null
//   m   작성 당시 본 워크스페이스 관리 기록의 위치(일련번호)
//   sm  작성 당시 본 채널 관리 기록의 위치. s가 있을 때만
//   c   논리 시계. 정렬에 쓴다. 권한 판단에는 쓰지 않는다(채널 설정 'cset'과 이름 'chn'의 채널 관리자 판단만 예외. 아래 설명)
//   i   작업 ID(선택)
//   k   내용 종류
//   x   내용
//
// 내용 종류
//   'y'    Yjs 업데이트(바이트)
//   'cid'  이번 실행에서 이 문서에 쓸 Yjs clientID 선언(53비트 정수). 창마다 하나씩 선언하므로 기기 하나가 여러 개를 가질 수 있다
//   'tips' 자기가 쓴 문서들의 체인 끝 [[문서 ID, 일련번호, 해시], ...]. 목차 문서에 주기적으로 싣는다
// 채팅(4단계). 메시지 ID는 그 변경의 해시(32바이트)다. 시각 at은 작성 기기의 시계이며 화면 표시에만 쓴다(정렬은 논리 시계).
//   'ch'    채널 만들기 {id 채널 ID(16바이트), name, at}. 목차 문서에만 쓴다
//   'chn'   채널 이름 바꾸기 {id, name, at}. 목차 문서에만 쓴다. 그 채널의 관리자만 바꿀 수 있다(아래 'cset')
//   'cset'  채널 설정 {id 채널 ID, mg 채널 관리자 [사용자 ID(32바이트), ...], po 글쓰기 권한('all' 모두 | 'mgr' 관리자만), ds 설명, ar 보관했으면 true, at}.
//           보관한 채널은 읽기만 한다(새 글, 답글, 고정을 받지 않는다). 다시 보관을 풀 수 있다.
//           설정 전체를 싣는다. 공개 채널은 목차 문서에, 비공개 채널은 그 채널의 정보 문서에 쓴다.
//           설정이 하나도 없는 채널의 관리자는 채널을 만든 사용자, 글쓰기는 모두다.
//           쓸 수 있는 사람: 그 변경의 위치(m)에서 워크스페이스 관리자, 비공개 채널은 그 위치(sm)의 채널 관리자 기기의 사용자,
//           그리고 바로 앞 설정의 관리자. 채널 관리자는 관리 기록에 없으므로 "바로 앞"은 (논리 시계, 해시) 순서로 정한다(chat/view.ts의 rulesOf).
//           관리자만 쓰는 채널에서 관리자가 아닌 사람의 첫 글(답글이 아닌 것)은 보이지 않는다. 답글과 반응은 누구나 단다
//   'chd'   채널 지우기 {id, at}. 'cset'과 같은 문서에, 같은 사람만 쓴다. 되돌리지 못한다. 채널과 글은 화면에서 사라지지만 기록은 남는다
//   'pin'   메시지 고정 {id 채널 ID, m 메시지 ID(32바이트), seg 그 메시지가 든 조각, on 고정/풀기, at}. 'cset'과 같은 문서에 쓴다(지난 달의 조각을 받지 않은 기기도 목록을 안다).
//           메시지마다 (논리 시계, 해시)가 가장 큰 것이 남는다. 그 채널에 첫 글을 쓸 수 있는 사람(글쓰기가 관리자만이면 관리자)만 고정한다
//   'ctab'  채널 탭 {id 채널 ID, t 탭 ID(8바이트), ty 종류('n' 공유 노트 | 'l' 링크 | 'p' 플러그인), nm 탭 이름, at,
//           ns 노트 ID 목록(ty 'n'), ls 링크 목록 [{u 주소(http/https), n 이름}](ty 'l'), pl 플러그인 {id, n 이름}(ty 'p'), del 지웠으면 true}.
//           채널 위에 "메시지" 옆으로 보이는 탭. 탭 하나의 내용 전체를 싣는다. 'cset'과 같은 문서에 쓴다.
//           탭마다 (논리 시계, 해시)가 가장 큰 것이 남는다. 메시지 고정과 같은 사람(그 채널에 첫 글을 쓸 수 있는 사람)만 쓴다.
//           이 기기의 사용자에게만 보이는 개인 탭은 기록에 쓰지 않는다(기기의 보기 설정)
//   'cform' 채널의 양식 {id 채널 ID, f 양식 ID(8바이트), nm 양식 이름, ds 설명(있을 때만), at, del 지웠으면 true,
//           fl 항목 [{i 항목 ID, l 이름, ty 종류('t' 한 줄 글 | 'p' 여러 줄 글 | 'd' 날짜 | 'dt' 날짜와 시각 | 'c' 체크 | 'r' 하나 고르기 | 'u' 사람 고르기), rq 꼭 채워야 하면 true, op 선택지}],
//           wf 워크플로(있을 때만) {ch 올릴 채널(없으면 양식을 고른 채널), ap 단추를 누를 사람을 정하는 사람 항목 ID들(없으면 누구나),
//             bt 단추 [{i 단추 ID, l 이름, st 모양('p' 강조 | 'd' 위험), ac 이어질 동작 [{t 'r' 스레드에 답글, x 글} | {t 'p' 다른 채널에 글, ch 채널, x 글} | {t 'l' 링크 열기, u 주소} | {t 'f' 다른 양식 열기, f 양식 ID}]}]}}.
//           채널에서 골라 채워 보내는 틀. 양식 하나의 내용 전체를 싣는다. 'cset'과 같은 문서에 쓴다.
//           양식마다 (논리 시계, 해시)가 가장 큰 것이 남는다. 채널 탭과 같은 사람(그 채널에 첫 글을 쓸 수 있는 사람)만 쓴다.
//           fl을 이 판이 읽지 못하면(더 새 판이 더한 종류) 변경은 받아 두고 그 양식만 쓸 수 없는 것으로 보인다.
//           이 기기의 사용자만 쓰는 개인 양식은 기록에 쓰지 않는다(기기의 보기 설정)
//   'chl'   비공개 채널 나가기 요청 {id, at}. 그 채널의 정보 문서에만 쓴다. 채널 관리자 기기가 보고 그 사용자를 채널에서 뺀다(관리 기록 'remove').
//           요청을 쓴 위치(sm)보다 뒤에 다시 더해진 사용자는 빼지 않는다
//   'msg'   메시지 {ch 채널 ID, seg 조각("YYYY-MM"), text, at, th 스레드의 첫 메시지 ID(답글일 때만), mn 멘션(있을 때만)}. 그 채널·조각의 문서에 쓴다
//           fm 채운 양식(있을 때만) {f 양식 ID(8바이트, 있을 때만), t 제목, fl [{l 항목 이름, ty 종류(cform과 같음), v 값: 글·날짜·하나 고르기는 문자열, 체크는 참/거짓 또는 고른 선택지들}]}.
//           보낼 때의 양식 내용을 통째로 싣는다(양식을 나중에 고쳐도 보낸 글은 그대로). 같은 내용을 text에도 글로 싣는다(fm을 모르는 판, 검색, 알림용).
//           fm을 읽지 못하면 fm만 버리고 글로 보인다. fm이 있는 메시지는 고치지 않는다(받은 'edit'은 적용하지 않음)
//           사람 고르기의 값은 사용자 ID(64자 hex)들이다.
//           wf 워크플로(있을 때만) {who 단추를 누를 수 있는 사용자 [사용자 ID(32바이트), ...](없으면 누구나), bt 단추(cform의 wf.bt와 같음),
//             hm 워크플로의 양식이 있는 채널, src 이 글을 만든 응답 {m 메시지 ID(32바이트), b 단추 ID}, nt 카드 위에 보이는 글}.
//           보낼 때의 단추와 동작을 통째로 싣는다. 읽지 못하면 wf만 버린다(단추 없이 보인다)
//   'wfa'   워크플로 단추 응답 {id 메시지 ID(32바이트), b 단추 ID, at}. 그 메시지와 같은 문서에 쓴다.
//           그 메시지의 wf.who에 든 사용자(who가 없으면 누구나)가 쓴, 그 메시지에 있는 단추의 응답만 본다(CHAT-0042).
//           메시지마다 (논리 시계, 해시)가 가장 작은 것 하나가 인정된다(먼저 한 응답. 응답은 바꾸지 못한다).
//           이어질 동작(답글, 다른 채널의 글)은 응답을 쓴 기기가 자기 이름으로 올린다. 그 글의 wf.src가 응답을 가리키고,
//           그 응답이 인정되지 않았으면(끊긴 채 둘이 눌러 다른 응답이 먼저였으면) 효력이 없는 글로 보인다
//   'edit'  메시지 고치기 {id 메시지 ID, text, at, mn}. 고칠 메시지와 같은 문서에 쓴다. 멘션도 고친 글의 것으로 바뀐다
//   'grp'   사용자 그룹 {id 그룹 ID(16바이트), name, users [사용자 ID(32바이트), ...], del 지웠으면 true, at}. 목차 문서에만 쓴다.
//           그룹의 상태 전체를 싣고, (논리 시계, 해시)가 가장 큰 것이 남는다
//   msg의 fs는 첨부 [{h 보관하는 바이트의 SHA-256, n 이름, s 원래 크기, t 종류(보낸 쪽이 적은 MIME, 표시에만 씀), th 썸네일(JPEG, 그림일 때만),
//   fk 파일을 잠근 키(format/blob.ts. 없으면 암호화 전에 올린 첨부이고 h는 내용 그대로의 해시)}, ...].
//   파일의 바이트는 변경에 싣지 않는다. 해시로 따로 보관하고(sync/blobs.ts) 필요할 때 받는다. 글을 고쳐도 첨부는 그대로다.
//   msg와 edit의 cl은 글의 #채널이름이 가리키는 채널 ID 목록, nl은 #공유노트제목이 가리키는 공유 노트 ID 목록.
//   보내는 쪽이 풀어 적는다(나중에 생긴 같은 이름의 채널이나 노트로 옛 글이 이어지지 않게).
// 멘션 mn: {u [사용자 ID, ...], g [그룹 ID, ...], a 'ch'(채널의 모두) | 'here'(지금 켜 둔 사람)}. 보내는 쪽이 글의 @이름을 풀어 적는다.
//   그룹을 멘션하면 그때의 그룹 멤버를 u에도 넣는다(나중에 그룹이 바뀌어도 누구에게 알렸는지가 변하지 않는다).
//   'del'   메시지 지우기 {id, at}. 지운 표시로 남는다
//   'react' 반응 {id, e 이모지, on 붙임/뗌, at}
// 공유 노트(4단계). 본문은 노트마다 따로 둔 문서에 'cid'와 'y'로 적고, 목록은 목차 문서에 적는다.
//   'note'  노트 만들기 {id 노트 ID(16바이트), title, at, ch 노트가 속한 채널 ID(16바이트, 없으면 채널 없는 노트)}.
//           공개 채널의 노트(와 채널 없는 노트)는 목차 문서에, 비공개 채널의 노트는 그 채널의 정보 문서(chanDoc)에 s와 함께 쓴다.
//           비공개 채널의 노트는 본문 문서도 그 채널의 문서(s가 있는 변경, 채널 키로 잠김)이고 ch는 그 채널이다
//   'noten' 노트 이름 바꾸기 {id, title, at}. 그 노트를 만든 기록과 같은 문서에 쓴다
//   'noted' 노트 지우기 {id, at}. 그 노트를 만든 기록과 같은 문서에 쓴다. 지운 표시로 남고 본문 문서는 그대로 둔다
//   'notec' 노트를 다른 공개 채널로 옮기기 {id, ch 옮길 채널(없으면 채널 없는 노트로), at}. 목차 문서에만 쓴다(비공개 채널의 노트는 옮기지 않는다).
//           (논리 시계, 해시)가 가장 큰 것이 남는다
//   'nfo'   공유 노트 폴더의 상태 {id 폴더 ID(16바이트), name, ch 폴더가 있는 공개 채널(없으면 채널 없는 노트의 폴더), p 위 폴더, del 지웠으면 true, at}.
//           노트 목록과 같은 문서(목차, 비공개 채널이면 그 채널의 정보 문서에 s와 함께)에 쓴다. 상태 전체를 싣고 (논리 시계, 해시)가 가장 큰 것이 남는다.
//           비공개 채널의 폴더는 ch를 적지 않는다(그 채널의 폴더다)
//   'notef' 노트를 폴더에 넣기 {id 노트 ID, f 폴더 ID(없으면 채널의 맨 위), at}. 그 노트를 만든 기록과 같은 문서에 쓴다. (논리 시계, 해시)가 가장 큰 것이 남는다.
//           폴더가 지워졌거나 노트와 다른 채널의 폴더면 받는 쪽이 위 폴더(없으면 맨 위)로 본다
// 관리자 복구(4단계). 복구 문서(members.ts의 recoverDoc)에만 쓴다. 관리 기록 'recover'에 넣을 서명을 모으는 데 쓴다.
//   'rcv'   복구 요청 {seq 요청할 때의 관리 기록 끝 다음 번호, prev 그 끝의 해시(32바이트), at, off 요청을 거둘 때 true}.
//           쓴 기기가 새 관리자 기기가 되겠다는 요청이다. 기기마다 마지막 것만 본다
//   'rca'   복구 승인 {dev 요청한 기기(32바이트), seq, prev, sig, at}. sig는 쓴 기기가 recoverInput(ws, seq, prev, dev)에 한 서명(64바이트).
//           쓴 기기의 사용자가 복구 담당 멤버일 때만 센다
//   'wsl'   워크스페이스 나가기 {at}. 쓴 기기의 사용자가 워크스페이스를 나간다는 요청이다. 관리자 기기가 보고 관리 기록 'remove'를 쓴다.
//           관리자 기기의 사용자가 쓴 것은 무시한다(관리자를 넘긴 뒤에 나간다)
// 암호화(4단계)
//   'e'     암호화한 내용 {ep 키 세대(1부터), c 암호문}. 위의 종류 하나를 [k, x]로 묶어 그 세대의 키로 암호화한 것이다.
//           워크스페이스 문서는 워크스페이스 키, 비공개 채널 문서(s가 있는 변경)는 그 채널의 키를 쓴다.
//           ep는 변경에 적힌 위치(m, 채널 문서는 sm)에서의 키 세대와 같아야 한다. 키가 생긴 뒤(세대 1 이상)에는 내용을 평문으로 싣지 않는다.
//           서명은 암호문 위에 하므로 키가 없는 기기도 서명과 체인은 확인한다. 암호문은 자기가 놓인 자리(문서, 기기, 번호)에 묶인다.
// 비공개 채널과 DM(4단계). 채널의 변경은 모두 s(채널 ID)와 sm을 적고 채널의 키로 암호화한다.
//   채널의 이름은 'ch'·'chn'을 그 채널의 정보 문서(chat/view.ts의 chanDoc)에 적는다. 목차 문서에는 채널이 드러나지 않는다.
// 연결 서버(WebRTC). 연결 설정 문서(sync/rtc.ts의 netDoc)에만 쓴다.
//   'net'   {stun [주소, ...], turn [{u 주소, n 사용자 이름, p 비밀번호}, ...], hub [{u 주소, t 토큰}, ...], pub 공개 STUN도 쓰는가, at}.
//           설정 전체를 싣는다. 그 변경의 위치(m)에서 워크스페이스 관리자인 사용자가 쓴 것만 보고, (논리 시계, 해시)가 가장 큰 것이 남는다.
//           주소의 모양은 format/netconf.ts가 정한다. 내용은 워크스페이스 키로 잠기므로 비밀번호는 멤버만 읽는다
// 플러그인 정책. 플러그인 정책 문서(plugins/policy.ts의 plgDoc)에만 쓴다.
//   'plg'   {pubs [{key 제작자 키(32바이트), n 이름, ids 그 키로 허용하는 플러그인 ID들(없으면 모두)}, ...], only 이 제작자의 플러그인만 이 워크스페이스에 닿는가, at}.
//           'net'처럼 전체를 싣고, 그 위치(m)에서 워크스페이스 관리자인 사용자가 쓴 것 가운데 (논리 시계, 해시)가 가장 큰 것이 남는다.
//           멤버의 기기는 pubs의 키로 서명한 플러그인을 개발자 모드 없이 설치하고 돌린다
// 팀이 나눠 쓰는 AI 설정(ai/shared.ts). 지시문과 프롬프트는 에이전트에게 넘기는 글이다(앱이 모델을 직접 부르지 않는다).
//   'aiw'   워크스페이스 AI 설정 {ins 지시문, pr 프롬프트 [{id(6바이트), n 이름, t 글, m 'q'(질문)|'t'(맡김)}, ...], at}.
//           워크스페이스 AI 문서(ai/shared.ts의 aiDoc)에만 쓴다. 'plg'처럼 전체를 싣고, 그 위치(m)에서 워크스페이스 관리자인 사용자가 쓴 것 가운데
//           (논리 시계, 해시)가 가장 큰 것이 남는다
//   'aic'   채널 AI 설정 {id 채널 ID(16바이트), ins, pr, at}. 그 채널의 'cset'과 같은 문서(공개 채널은 목차, 비공개 채널은 그 채널의 정보 문서에 s와 함께)에 쓴다.
//           그 채널의 관리자(받는 기기가 지금 아는 채널 설정의 관리자)나 그 위치(m)의 워크스페이스 관리자가 쓴 것만 보고, 채널마다 (논리 시계, 해시)가 가장 큰 것이 남는다
// 모르는 종류는 체인 확인까지만 하고 내용은 적용하지 않은 채 보관하고 전달한다.

import { AppError } from '../../shared/codes'
import { SEAL_OVERHEAD, openWith, sealWith, type Signer } from './crypto'
import { checkNet, type NetConfig } from './netconf'
import { FIELD_ID, MAX_FORM_DESC, MAX_FORM_NAME, checkFilled, checkForm, checkMsgFlow, type FilledForm, type FlowAction, type FlowButton, type FormField, type FormFieldType, type FormFlow, type MsgFlowRaw } from '../../shared/forms'
import { FORMAT_VERSION, compact, fromCbor, isBytes, isUint, open, readBody, seal, toCbor, type Sealed } from './wire'

export type Tip = [doc: Uint8Array, seq: number, hash: Uint8Array]

/** 양식의 항목 종류(기록에 싣는 짧은 이름) */
export type WireFieldType = 't' | 'p' | 'd' | 'dt' | 'c' | 'r' | 'u'
export interface WireFormField {
  i: string
  l: string
  ty: WireFieldType
  rq?: true
  op?: string[]
}
/** 메시지에 실린 채운 양식 */
export interface WireFilled {
  f?: Uint8Array
  t: string
  fl: { l: string; ty: WireFieldType; v: string | boolean | string[] }[]
}
const WIRE_TYPES: Record<WireFieldType, FormFieldType> = { t: 'text', p: 'long', d: 'date', dt: 'datetime', c: 'check', r: 'radio', u: 'person' }
/** 워크플로의 이어질 동작, 단추, 양식에 둔 워크플로, 메시지에 실린 워크플로 */
export type WireAction = { t: 'r'; x: string } | { t: 'p'; ch: Uint8Array; x: string } | { t: 'l'; u: string } | { t: 'f'; f: Uint8Array }
export interface WireButton {
  i: string
  l: string
  st?: 'p' | 'd'
  ac?: WireAction[]
}
export interface WireFlow {
  ch?: Uint8Array
  ap?: string[]
  bt: WireButton[]
}
export interface WireMsgFlow {
  who?: Uint8Array[]
  bt?: WireButton[]
  hm?: Uint8Array
  src?: { m: Uint8Array; b: string }
  nt?: string
}
const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex')
const bytesOf = (h: string) => new Uint8Array(Buffer.from(h, 'hex'))
const actionOf = (a: WireAction): FlowAction => (a.t === 'r' ? { type: 'reply', text: a.x } : a.t === 'p' ? { type: 'post', channel: hexOf(a.ch), text: a.x } : a.t === 'l' ? { type: 'link', url: a.u } : { type: 'form', form: hexOf(a.f) })
const wireActionOf = (a: FlowAction): WireAction => (a.type === 'reply' ? { t: 'r', x: a.text } : a.type === 'post' ? { t: 'p', ch: bytesOf(a.channel), x: a.text } : a.type === 'link' ? { t: 'l', u: a.url } : { t: 'f', f: bytesOf(a.form) })
const buttonsOf = (bt: WireButton[]): FlowButton[] => bt.map((b) => compact({ id: b.i, label: b.l, style: b.st === 'p' ? ('primary' as const) : b.st === 'd' ? ('danger' as const) : undefined, actions: b.ac?.length ? b.ac.map(actionOf) : undefined }))
const wireButtonsOf = (bs: FlowButton[]): WireButton[] => bs.map((b) => compact({ i: b.id, l: b.label, st: b.style === 'primary' ? ('p' as const) : b.style === 'danger' ? ('d' as const) : undefined, ac: b.actions?.length ? b.actions.map(wireActionOf) : undefined }))
export const flowOf = (w: WireFlow): FormFlow => compact({ channel: w.ch && hexOf(w.ch), who: w.ap?.length ? w.ap : undefined, buttons: buttonsOf(w.bt) })
export const wireFlowOf = (f: FormFlow): WireFlow => compact({ ch: f.channel ? bytesOf(f.channel) : undefined, ap: f.who?.length ? f.who : undefined, bt: wireButtonsOf(f.buttons) })
export const msgFlowOf = (w: WireMsgFlow): MsgFlowRaw =>
  compact({ who: w.who?.map(hexOf), buttons: w.bt && buttonsOf(w.bt), home: w.hm && hexOf(w.hm), from: w.src && { msg: Buffer.from(w.src.m).toString('base64url'), button: w.src.b }, note: w.nt })
export const wireMsgFlowOf = (f: MsgFlowRaw): WireMsgFlow =>
  compact({ who: f.who?.length ? f.who.map(bytesOf) : undefined, bt: f.buttons && wireButtonsOf(f.buttons), hm: f.home ? bytesOf(f.home) : undefined, src: f.from && { m: new Uint8Array(Buffer.from(f.from.msg, 'base64url')), b: f.from.button }, nt: f.note })
const TYPE_WIRES = Object.fromEntries(Object.entries(WIRE_TYPES).map(([w, t]) => [t, w])) as Record<FormFieldType, WireFieldType>

/** 기록의 양식 항목 ↔ 화면·명령이 쓰는 양식 항목 */
export const formFieldsOf = (fl: WireFormField[]): FormField[] => fl.map((x) => compact({ id: x.i, label: x.l, type: WIRE_TYPES[x.ty], required: x.rq, options: x.op }))
export const wireFieldsOf = (fields: FormField[]): WireFormField[] => fields.map((x) => compact({ i: x.id, l: x.label, ty: TYPE_WIRES[x.type], rq: x.required ? (true as const) : undefined, op: x.options?.length ? x.options : undefined }))
export const filledOf = (fm: WireFilled): FilledForm => compact({ form: fm.f && Buffer.from(fm.f).toString('hex'), title: fm.t, fields: fm.fl.map((x) => ({ label: x.l, type: WIRE_TYPES[x.ty], value: x.v })) })
export const wireFilledOf = (f: FilledForm): WireFilled => compact({ f: f.form ? new Uint8Array(Buffer.from(f.form, 'hex')) : undefined, t: f.title, fl: f.fields.map((x) => ({ l: x.label, ty: TYPE_WIRES[x.type], v: x.value })) })

export type ChangePayload =
  | { k: 'y'; update: Uint8Array }
  | { k: 'cid'; id: number }
  | { k: 'tips'; tips: Tip[] }
  | { k: 'ch'; id: Uint8Array; name: string; at: number }
  | { k: 'chn'; id: Uint8Array; name: string; at: number }
  | { k: 'cset'; id: Uint8Array; mg: Uint8Array[]; po: 'all' | 'mgr'; ds: string; ar?: true; at: number }
  | { k: 'chd'; id: Uint8Array; at: number }
  | { k: 'pin'; id: Uint8Array; m: Uint8Array; seg: string; on: boolean; at: number }
  | { k: 'ctab'; id: Uint8Array; t: Uint8Array; ty: 'n' | 'l' | 'p'; nm: string; at: number; ns?: Uint8Array[]; ls?: { u: string; n: string }[]; ap?: true; pl?: { id: string; n: string }; del?: true }
  | { k: 'cform'; id: Uint8Array; f: Uint8Array; nm: string; ds?: string; fl?: WireFormField[]; wf?: WireFlow; at: number; del?: true }
  | { k: 'chl'; id: Uint8Array; at: number }
  | ({ k: 'net'; at: number } & NetConfig)
  | { k: 'plg'; pubs: PluginPub[]; only: boolean; at: number }
  | { k: 'aiw'; ins: string; pr: AiWirePrompt[]; at: number }
  | { k: 'aic'; id: Uint8Array; ins: string; pr: AiWirePrompt[]; at: number }
  | { k: 'msg'; ch: Uint8Array; seg: string; text: string; at: number; th?: Uint8Array; mn?: Mentions; cl?: Uint8Array[]; nl?: Uint8Array[]; fs?: FileRef[]; fm?: WireFilled; wf?: WireMsgFlow }
  | { k: 'wfa'; id: Uint8Array; b: string; at: number }
  | { k: 'edit'; id: Uint8Array; text: string; at: number; mn?: Mentions; cl?: Uint8Array[]; nl?: Uint8Array[] }
  | { k: 'grp'; id: Uint8Array; name: string; users: Uint8Array[]; del?: boolean; at: number }
  | { k: 'del'; id: Uint8Array; at: number }
  | { k: 'react'; id: Uint8Array; e: string; on: boolean; at: number }
  | { k: 'note'; id: Uint8Array; title: string; at: number; ch?: Uint8Array }
  | { k: 'notec'; id: Uint8Array; ch?: Uint8Array; at: number }
  | { k: 'noten'; id: Uint8Array; title: string; at: number }
  | { k: 'noted'; id: Uint8Array; at: number }
  | { k: 'nfo'; id: Uint8Array; name: string; ch?: Uint8Array; p?: Uint8Array; del?: true; at: number }
  | { k: 'notef'; id: Uint8Array; f?: Uint8Array; at: number }
  | { k: 'rcv'; seq: number; prev: Uint8Array; at: number; off?: boolean }
  | { k: 'rca'; dev: Uint8Array; seq: number; prev: Uint8Array; sig: Uint8Array; at: number }
  | { k: 'wsl'; at: number }
  | { k: 'e'; ep: number; c: Uint8Array }
  | { k: 'other'; kind: string }

/** 암호화하지 않은 내용 */
export type PlainPayload = Exclude<ChangePayload, { k: 'e' }>

/** 팀 AI 설정의 프롬프트 하나 */
export interface AiWirePrompt {
  id: Uint8Array
  n: string
  t: string
  m: 'q' | 't'
}
/** 팀 AI 설정의 지시문 길이, 프롬프트 수(워크스페이스·채널), 이름과 글 길이 */
export const MAX_AI_INSTRUCTIONS = 8000
export const MAX_AI_PROMPTS = 30
export const MAX_AI_PROMPT_NAME = 80
export const MAX_AI_PROMPT_TEXT = 4000

/** 워크스페이스 관리자가 정한 플러그인 제작자 하나 */
export interface PluginPub {
  key: Uint8Array
  n: string
  ids?: string[]
}
/** 정책에 넣을 수 있는 제작자 수, 제작자마다의 플러그인 ID 수, 이름 길이 */
export const MAX_PLUGIN_PUBS = 20
export const MAX_PLUGIN_IDS = 50
export const MAX_PLUGIN_PUB_NAME = 40
/** 플러그인 ID(plugins/manifest.ts의 PLUGIN_ID와 같은 규칙) */
const PLUGIN_ID_RE = /^[a-z][a-z0-9]{1,30}$/

/** 공유 노트 제목의 최대 길이 */
export const MAX_NOTE_TITLE = 120
/** 공유 노트 폴더 이름의 길이 한도 */
export const MAX_FOLDER_NAME = 80
export interface Mentions {
  u?: Uint8Array[]
  g?: Uint8Array[]
  a?: 'ch' | 'here'
}
/** 첨부 하나 */
export interface FileRef {
  h: Uint8Array
  n: string
  s: number
  t?: string
  th?: Uint8Array
  /** 이 파일을 잠근 키(format/blob.ts). 있으면 h는 잠근 바이트의 해시다. 없으면 암호화하기 전에 올린 첨부다 */
  fk?: Uint8Array
}
export const MAX_FILES = 10
export const MAX_FILE_NAME = 255
export const MAX_FILE_BYTES = 100 * 1024 * 1024
export const MAX_THUMB_BYTES = 32 * 1024
/** 메시지 하나가 가리킬 수 있는 채널 수, 공유 노트 수(각각) */
export const MAX_CHANNEL_REFS = 20
/** 메시지 하나가 멘션할 수 있는 사용자와 그룹의 수 */
export const MAX_MENTION_USERS = 200
export const MAX_MENTION_GROUPS = 20
/** 그룹 이름의 최대 길이. 이름에는 공백과 @를 쓸 수 없다(@이름으로 멘션한다) */
export const MAX_GROUP_NAME = 40
export const MAX_GROUP_USERS = 200
export const GROUP_NAME = /^[^\s@]+$/u

/** 채널 이름의 최대 길이 */
export const MAX_CHANNEL_NAME = 80
/** 채널 설명의 최대 길이와 채널 관리자의 최대 수 */
export const MAX_CHANNEL_DESC = 250
export const MAX_CHANNEL_MANAGERS = 50
/** 채널 탭: 채널마다 함께 보는 탭의 수, 탭 이름, 탭 하나에 담는 노트·링크의 수, 링크 주소와 이름의 길이 */
export const MAX_CHANNEL_TABS = 10
export const MAX_TAB_NAME = 40
export const MAX_TAB_ITEMS = 20
export const MAX_TAB_URL = 2000
export const MAX_TAB_LABEL = 80
/** 탭의 링크는 브라우저로 여는 http/https 주소만(공백과 제어 문자 없이) */
export const TAB_URL = /^https?:\/\/[^\s\p{Cc}]+$/u
const TAB_PLUGIN = /^[a-z][a-z0-9]{1,30}$/
/** 메시지 하나의 최대 길이(글자 수) */
export const MAX_MESSAGE_CHARS = 16_000
const SEG = /^\d{4}-(0[1-9]|1[0-2])$/

export interface Change {
  ws: Uint8Array
  doc: Uint8Array
  scope?: Uint8Array
  dev: Uint8Array
  seq: number
  prev: Uint8Array | null
  m: number
  sm?: number
  clock: number
  op?: string
  payload: ChangePayload
}

export interface ChangeInput extends Omit<Change, 'dev' | 'payload'> {
  payload: Exclude<ChangePayload, { k: 'other' }>
}

export function makeChange(signer: Signer, c: ChangeInput): Sealed {
  const p = c.payload
  return seal(
    'chg',
    {
      v: FORMAT_VERSION,
      t: 'chg',
      w: c.ws,
      o: c.doc,
      s: c.scope,
      d: signer.publicKey,
      n: c.seq,
      p: c.prev,
      m: c.m,
      sm: c.sm,
      c: c.clock,
      i: c.op,
      k: p.k,
      x: contentOf(p),
    },
    signer,
  )
}

/** 암호문이 놓이는 자리. 다른 문서나 다른 기기의 변경으로 옮기면 풀리지 않는다 */
const placeOf = (c: Pick<Change, 'ws' | 'doc' | 'scope' | 'dev' | 'seq'>) => toCbor([c.ws, c.doc, c.scope ?? null, c.dev, c.seq])

/** 내용을 그 세대의 키로 암호화한다 */
export function sealPayload(key: Uint8Array, ep: number, p: Exclude<PlainPayload, { k: 'other' }>, at: Pick<Change, 'ws' | 'doc' | 'scope' | 'dev' | 'seq'>): { k: 'e'; ep: number; c: Uint8Array } {
  return { k: 'e', ep, c: sealWith(key, 'chg', toCbor([p.k, contentOf(p)]), placeOf(at)) }
}

/** 암호화한 내용을 푼다. 풀리지 않으면 undefined. 풀린 내용의 형식이 틀리면 SYNC-0111 */
export function openPayload(key: Uint8Array, c: Change): PlainPayload | undefined {
  if (c.payload.k !== 'e') return c.payload
  const plain = openWith(key, 'chg', c.payload.c, placeOf(c))
  if (!plain) return undefined
  let v: unknown
  try {
    v = fromCbor(plain)
  } catch {
    bad('e')
  }
  if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || v[0].length === 0 || v[0].length > 16 || v[0] === 'e') bad('e')
  const [k, x] = v as [string, unknown]
  return readPayload(k, x) as PlainPayload
}

function contentOf(p: ChangeInput['payload']): unknown {
  switch (p.k) {
    case 'y':
      return p.update
    case 'cid':
      return p.id
    case 'tips':
      return p.tips
    default: {
      // 채팅 종류는 종류 이름을 뺀 나머지를 맵으로 싣는다
      const { k: _k, ...x } = p
      return compact(x)
    }
  }
}

const bad = (reason: string): never => {
  throw new AppError('SYNC-0111', { reason })
}

/** 변경을 읽는다. 형식만 확인하고 서명과 체인은 확인하지 않는다. */
export function readChange(raw: Uint8Array): { change: Change; sealed: Sealed } {
  const sealed = open(raw, 'SYNC-0111')
  const b = readBody(sealed.body, 'SYNC-0111')
  if (!isUint(b.v)) bad('v')
  if (b.v !== FORMAT_VERSION) throw new AppError('SYNC-0107', { v: b.v })
  if (b.t !== 'chg') bad('t')
  if (!isBytes(b.w, 16)) bad('w')
  if (!isBytes(b.o, 16)) bad('o')
  if (b.s !== undefined && !isBytes(b.s, 16)) bad('s')
  if (!isBytes(b.d, 32)) bad('d')
  if (!isUint(b.n) || b.n < 1) bad('n')
  if (b.p !== null && !isBytes(b.p, 32)) bad('p')
  if ((b.n === 1) !== (b.p === null)) bad('p') // 첫 변경만 직전 해시가 없다
  if (!isUint(b.m)) bad('m')
  if ((b.s === undefined) !== (b.sm === undefined)) bad('sm')
  if (b.sm !== undefined && !isUint(b.sm)) bad('sm')
  if (!isUint(b.c)) bad('c')
  if (b.i !== undefined && (typeof b.i !== 'string' || b.i.length > 40)) bad('i')
  if (typeof b.k !== 'string' || b.k.length === 0 || b.k.length > 16) bad('k')
  const change: Change = {
    ws: b.w as Uint8Array,
    doc: b.o as Uint8Array,
    scope: b.s as Uint8Array | undefined,
    dev: b.d as Uint8Array,
    seq: b.n as number,
    prev: b.p as Uint8Array | null,
    m: b.m as number,
    sm: b.sm as number | undefined,
    clock: b.c as number,
    op: b.i as string | undefined,
    payload: readPayload(b.k as string, b.x),
  }
  return { change, sealed }
}

function readPayload(k: string, x: unknown): ChangePayload {
  switch (k) {
    case 'y':
      if (!isBytes(x) || x.length === 0) bad('x')
      return { k, update: x as Uint8Array }
    case 'cid':
      if (!isUint(x) || x === 0) bad('x')
      return { k, id: x as number }
    case 'tips': {
      if (!Array.isArray(x)) bad('x')
      const tips = x as unknown[]
      for (const t of tips) if (!Array.isArray(t) || t.length !== 3 || !isBytes(t[0], 16) || !isUint(t[1]) || !isBytes(t[2], 32)) bad('x')
      return { k, tips: tips as Tip[] }
    }
    case 'ch':
    case 'chn': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isText(o.name, MAX_CHANNEL_NAME) || o.name.trim() === '' || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, name: o.name as string, at: o.at as number }
    }
    case 'cset': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || (o.po !== 'all' && o.po !== 'mgr') || !isText(o.ds, MAX_CHANNEL_DESC) || !isUint(o.at)) bad('x')
      if (!Array.isArray(o.mg) || o.mg.length > MAX_CHANNEL_MANAGERS || !o.mg.every((u) => isBytes(u, 32))) bad('x')
      if (o.ar !== undefined && o.ar !== true) bad('x')
      return compact({ k, id: o.id as Uint8Array, mg: o.mg as Uint8Array[], po: o.po as 'all' | 'mgr', ds: o.ds as string, ar: o.ar as true | undefined, at: o.at as number })
    }
    case 'chd':
    case 'chl': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, at: o.at as number }
    }
    case 'ctab': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isBytes(o.t, 8) || (o.ty !== 'n' && o.ty !== 'l' && o.ty !== 'p') || !isUint(o.at)) bad('x')
      if (!isText(o.nm, MAX_TAB_NAME) || o.nm.trim() === '' || /\p{Cc}/u.test(o.nm)) bad('x')
      if (o.del !== undefined && o.del !== true) bad('x')
      // ap: 링크 탭을 앱 브라우저로 연다(0.2.20부터. 예전 앱은 이 칸을 모르고 기본 브라우저로 연다)
      if (o.ap !== undefined && o.ap !== true) bad('x')
      let ns: Uint8Array[] | undefined
      let ls: { u: string; n: string }[] | undefined
      let pl: { id: string; n: string } | undefined
      if (o.ns !== undefined) {
        if (!Array.isArray(o.ns) || o.ns.length > MAX_TAB_ITEMS || !o.ns.every((b) => isBytes(b, 16))) bad('x')
        ns = o.ns as Uint8Array[]
      }
      if (o.ls !== undefined) {
        if (!Array.isArray(o.ls) || o.ls.length > MAX_TAB_ITEMS) bad('x')
        ls = (o.ls as unknown[]).map((v) => {
          const r = mapOf(v)
          if (typeof r.u !== 'string' || r.u.length > MAX_TAB_URL || !TAB_URL.test(r.u) || !isText(r.n, MAX_TAB_LABEL) || /\p{Cc}/u.test(r.n)) bad('x')
          return { u: r.u as string, n: r.n as string }
        })
      }
      if (o.pl !== undefined) {
        const r = mapOf(o.pl)
        if (typeof r.id !== 'string' || !TAB_PLUGIN.test(r.id) || !isText(r.n, MAX_TAB_NAME) || /\p{Cc}/u.test(r.n)) bad('x')
        pl = { id: r.id as string, n: r.n as string }
      }
      // 지운 탭이 아니면 종류에 맞는 내용이 있어야 한다
      if (o.del !== true && ((o.ty === 'n' && !ns?.length) || (o.ty === 'l' && !ls?.length) || (o.ty === 'p' && !pl))) bad('x')
      return compact({ k, id: o.id as Uint8Array, t: o.t as Uint8Array, ty: o.ty as 'n' | 'l' | 'p', nm: o.nm as string, at: o.at as number, ns, ls, ap: o.ap as true | undefined, pl, del: o.del as true | undefined })
    }
    case 'cform': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isBytes(o.f, 8) || !isUint(o.at)) bad('x')
      if (!isText(o.nm, MAX_FORM_NAME) || o.nm.trim() === '' || /\p{Cc}/u.test(o.nm)) bad('x')
      if (o.ds !== undefined && !isText(o.ds, MAX_FORM_DESC)) bad('x')
      if (o.del !== undefined && o.del !== true) bad('x')
      // 항목은 너그럽게 읽는다: 이 판이 모르는 모양이면 변경을 거절하지 않고 항목 없이 둔다(쓸 수 없는 양식으로 보인다)
      let fl = o.del === true ? undefined : readFormFields(o.nm as string, o.fl)
      // 워크플로도 너그럽게 읽는다: 읽지 못하면(더 새 판의 동작 등) 그 양식을 쓸 수 없는 것으로 둔다(단추 없이 보내면 뜻이 달라진다)
      let wf: WireFlow | undefined
      if (fl && o.wf !== undefined) {
        wf = readFlow(o.wf)
        if (!wf || checkForm({ name: o.nm as string, fields: formFieldsOf(fl), flow: flowOf(wf) })) fl = wf = undefined
      }
      return compact({ k, id: o.id as Uint8Array, f: o.f as Uint8Array, nm: o.nm as string, ds: (o.ds as string | undefined) || undefined, fl, wf, at: o.at as number, del: o.del as true | undefined })
    }
    case 'pin': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isBytes(o.m, 32) || typeof o.seg !== 'string' || !SEG.test(o.seg) || typeof o.on !== 'boolean' || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, m: o.m as Uint8Array, seg: o.seg as string, on: o.on as boolean, at: o.at as number }
    }
    case 'net': {
      const o = mapOf(x)
      if (typeof o.pub !== 'boolean' || !isUint(o.at) || !Array.isArray(o.stun) || !Array.isArray(o.turn) || !Array.isArray(o.hub)) bad('x')
      const str = (v: unknown) => v === undefined || typeof v === 'string'
      if (!(o.stun as unknown[]).every((v) => typeof v === 'string')) bad('x')
      const turn = (o.turn as unknown[]).map((v) => {
        const t = mapOf(v)
        if (typeof t.u !== 'string' || !str(t.n) || !str(t.p)) bad('x')
        return compact({ u: t.u as string, n: t.n as string | undefined, p: t.p as string | undefined })
      })
      const hub = (o.hub as unknown[]).map((v) => {
        const h = mapOf(v)
        if (typeof h.u !== 'string' || !str(h.t)) bad('x')
        return compact({ u: h.u as string, t: h.t as string | undefined })
      })
      const cfg: NetConfig = { stun: o.stun as string[], turn, hub, pub: o.pub as boolean }
      if (checkNet(cfg)) bad('x')
      return { k, ...cfg, at: o.at as number }
    }
    case 'plg': {
      const o = mapOf(x)
      if (typeof o.only !== 'boolean' || !isUint(o.at) || !Array.isArray(o.pubs) || o.pubs.length > MAX_PLUGIN_PUBS) bad('x')
      const pubs = (o.pubs as unknown[]).map((v) => {
        const r = mapOf(v)
        if (!isBytes(r.key, 32) || !isText(r.n, MAX_PLUGIN_PUB_NAME) || !r.n || /\p{Cc}/u.test(r.n)) bad('x')
        if (r.ids !== undefined && !(Array.isArray(r.ids) && r.ids.length > 0 && r.ids.length <= MAX_PLUGIN_IDS && r.ids.every((i) => typeof i === 'string' && PLUGIN_ID_RE.test(i)))) bad('x')
        return compact({ key: r.key as Uint8Array, n: r.n as string, ids: r.ids as string[] | undefined })
      })
      return { k, pubs, only: o.only as boolean, at: o.at as number }
    }
    case 'aiw':
    case 'aic': {
      const o = mapOf(x)
      if (!isText(o.ins, MAX_AI_INSTRUCTIONS) || !isUint(o.at) || !Array.isArray(o.pr) || o.pr.length > MAX_AI_PROMPTS) bad('x')
      if (k === 'aic' && !isBytes(o.id, 16)) bad('x')
      const pr = (o.pr as unknown[]).map((v) => {
        const r = mapOf(v)
        if (!isBytes(r.id, 6) || !isText(r.n, MAX_AI_PROMPT_NAME) || !r.n.trim() || /\p{Cc}/u.test(r.n) || !isText(r.t, MAX_AI_PROMPT_TEXT) || !r.t.trim() || (r.m !== 'q' && r.m !== 't')) bad('x')
        return { id: r.id as Uint8Array, n: r.n as string, t: r.t as string, m: r.m as 'q' | 't' }
      })
      return k === 'aic' ? { k, id: o.id as Uint8Array, ins: o.ins as string, pr, at: o.at as number } : { k, ins: o.ins as string, pr, at: o.at as number }
    }
    case 'msg': {
      const o = mapOf(x)
      if (!isBytes(o.ch, 16) || typeof o.seg !== 'string' || !SEG.test(o.seg) || !isText(o.text, MAX_MESSAGE_CHARS) || !isUint(o.at)) bad('x')
      if (o.th !== undefined && !isBytes(o.th, 32)) bad('x')
      // 글 없이 첨부만 올릴 수 있다. 둘 다 없는 메시지는 없다
      if (o.text === '' && o.fs === undefined) bad('x')
      return compact({ k, ch: o.ch as Uint8Array, seg: o.seg as string, text: o.text as string, at: o.at as number, th: o.th as Uint8Array | undefined, mn: readMentions(o.mn), cl: readChannelRefs(o.cl), nl: readChannelRefs(o.nl), fs: readFiles(o.fs), fm: readFilled(o.fm), wf: readMsgFlow(o.wf) })
    }
    case 'wfa': {
      const o = mapOf(x)
      if (!isBytes(o.id, 32) || typeof o.b !== 'string' || !FIELD_ID.test(o.b) || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, b: o.b as string, at: o.at as number }
    }
    case 'edit': {
      const o = mapOf(x)
      if (!isBytes(o.id, 32) || !isText(o.text, MAX_MESSAGE_CHARS) || o.text === '' || !isUint(o.at)) bad('x')
      return compact({ k, id: o.id as Uint8Array, text: o.text as string, at: o.at as number, mn: readMentions(o.mn), cl: readChannelRefs(o.cl), nl: readChannelRefs(o.nl) })
    }
    case 'grp': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isText(o.name, MAX_GROUP_NAME) || !GROUP_NAME.test(o.name) || !isUint(o.at)) bad('x')
      if (!Array.isArray(o.users) || o.users.length > MAX_GROUP_USERS || !o.users.every((u) => isBytes(u, 32))) bad('x')
      if (o.del !== undefined && o.del !== true) bad('x')
      return compact({ k, id: o.id as Uint8Array, name: o.name as string, users: o.users as Uint8Array[], del: o.del as true | undefined, at: o.at as number })
    }
    case 'del': {
      const o = mapOf(x)
      if (!isBytes(o.id, 32) || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, at: o.at as number }
    }
    case 'react': {
      const o = mapOf(x)
      if (!isBytes(o.id, 32) || !isText(o.e, 16) || o.e === '' || typeof o.on !== 'boolean' || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, e: o.e as string, on: o.on as boolean, at: o.at as number }
    }
    case 'note':
    case 'noten': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isText(o.title, MAX_NOTE_TITLE) || o.title.trim() === '' || !isUint(o.at)) bad('x')
      if (k === 'noten') return { k, id: o.id as Uint8Array, title: o.title as string, at: o.at as number }
      if (o.ch !== undefined && !isBytes(o.ch, 16)) bad('x')
      return compact({ k, id: o.id as Uint8Array, title: o.title as string, at: o.at as number, ch: o.ch as Uint8Array | undefined })
    }
    case 'notec': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isUint(o.at) || (o.ch !== undefined && !isBytes(o.ch, 16))) bad('x')
      return compact({ k, id: o.id as Uint8Array, ch: o.ch as Uint8Array | undefined, at: o.at as number })
    }
    case 'noted': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isUint(o.at)) bad('x')
      return { k, id: o.id as Uint8Array, at: o.at as number }
    }
    case 'nfo': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isText(o.name, MAX_FOLDER_NAME) || o.name.trim() === '' || !isUint(o.at)) bad('x')
      if ((o.ch !== undefined && !isBytes(o.ch, 16)) || (o.p !== undefined && !isBytes(o.p, 16)) || (o.del !== undefined && o.del !== true)) bad('x')
      return compact({ k, id: o.id as Uint8Array, name: o.name as string, ch: o.ch as Uint8Array | undefined, p: o.p as Uint8Array | undefined, del: o.del as true | undefined, at: o.at as number })
    }
    case 'notef': {
      const o = mapOf(x)
      if (!isBytes(o.id, 16) || !isUint(o.at) || (o.f !== undefined && !isBytes(o.f, 16))) bad('x')
      return compact({ k, id: o.id as Uint8Array, f: o.f as Uint8Array | undefined, at: o.at as number })
    }
    case 'rcv': {
      const o = mapOf(x)
      if (!isUint(o.seq) || o.seq < 2 || !isBytes(o.prev, 32) || !isUint(o.at)) bad('x')
      if (o.off !== undefined && o.off !== true) bad('x')
      return compact({ k, seq: o.seq as number, prev: o.prev as Uint8Array, at: o.at as number, off: o.off as true | undefined })
    }
    case 'rca': {
      const o = mapOf(x)
      if (!isBytes(o.dev, 32) || !isUint(o.seq) || o.seq < 2 || !isBytes(o.prev, 32) || !isBytes(o.sig, 64) || !isUint(o.at)) bad('x')
      return { k, dev: o.dev as Uint8Array, seq: o.seq as number, prev: o.prev as Uint8Array, sig: o.sig as Uint8Array, at: o.at as number }
    }
    case 'wsl': {
      const o = mapOf(x)
      if (!isUint(o.at)) bad('x')
      return { k, at: o.at as number }
    }
    case 'e': {
      const o = mapOf(x)
      if (!isUint(o.ep) || o.ep < 1 || !isBytes(o.c) || o.c.length <= SEAL_OVERHEAD) bad('x')
      return { k, ep: o.ep as number, c: o.c as Uint8Array }
    }
    default:
      return { k: 'other', kind: k }
  }
}

const isWireType = (v: unknown): v is WireFieldType => typeof v === 'string' && Object.prototype.hasOwnProperty.call(WIRE_TYPES, v)

/** 양식의 항목. 규칙에 맞지 않으면(더 새 판의 종류 등) undefined */
function readFormFields(name: string, x: unknown): WireFormField[] | undefined {
  if (!Array.isArray(x)) return undefined
  const out: WireFormField[] = []
  for (const v of x) {
    if (typeof v !== 'object' || v === null || Array.isArray(v) || v instanceof Uint8Array) return undefined
    const r = v as Record<string, unknown>
    if (typeof r.i !== 'string' || typeof r.l !== 'string' || !isWireType(r.ty)) return undefined
    if (r.rq !== undefined && r.rq !== true) return undefined
    if (r.op !== undefined && !(Array.isArray(r.op) && r.op.every((s) => typeof s === 'string'))) return undefined
    out.push(compact({ i: r.i, l: r.l, ty: r.ty, rq: r.rq as true | undefined, op: r.op as string[] | undefined }))
  }
  return checkForm({ name, fields: formFieldsOf(out) }) ? undefined : out
}

/** 메시지에 실린 채운 양식. 규칙에 맞지 않으면 undefined(메시지는 글로 보인다) */
function readFilled(x: unknown): WireFilled | undefined {
  if (typeof x !== 'object' || x === null || Array.isArray(x) || x instanceof Uint8Array) return undefined
  const o = x as Record<string, unknown>
  if ((o.f !== undefined && !isBytes(o.f, 8)) || typeof o.t !== 'string' || !Array.isArray(o.fl)) return undefined
  const fl: WireFilled['fl'] = []
  for (const v of o.fl) {
    if (typeof v !== 'object' || v === null || Array.isArray(v) || v instanceof Uint8Array) return undefined
    const r = v as Record<string, unknown>
    if (typeof r.l !== 'string' || !isWireType(r.ty)) return undefined
    const val = r.v
    if (typeof val !== 'string' && typeof val !== 'boolean' && !(Array.isArray(val) && val.every((s) => typeof s === 'string'))) return undefined
    fl.push({ l: r.l, ty: r.ty, v: val as string | boolean | string[] })
  }
  const fm: WireFilled = compact({ f: o.f as Uint8Array | undefined, t: o.t, fl })
  return checkFilled(filledOf(fm)) ? fm : undefined
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array)

/** 워크플로의 단추. 이 판이 모르는 모양이면 undefined */
function readButtons(x: unknown): WireButton[] | undefined {
  if (!Array.isArray(x)) return undefined
  const out: WireButton[] = []
  for (const v of x) {
    if (!isMap(v) || typeof v.i !== 'string' || typeof v.l !== 'string') return undefined
    if (v.st !== undefined && v.st !== 'p' && v.st !== 'd') return undefined
    let ac: WireAction[] | undefined
    if (v.ac !== undefined) {
      if (!Array.isArray(v.ac)) return undefined
      ac = []
      for (const a of v.ac) {
        if (!isMap(a)) return undefined
        if (a.t === 'r' && typeof a.x === 'string') ac.push({ t: 'r', x: a.x })
        else if (a.t === 'p' && isBytes(a.ch, 16) && typeof a.x === 'string') ac.push({ t: 'p', ch: a.ch as Uint8Array, x: a.x })
        else if (a.t === 'l' && typeof a.u === 'string') ac.push({ t: 'l', u: a.u })
        else if (a.t === 'f' && isBytes(a.f, 8)) ac.push({ t: 'f', f: a.f as Uint8Array })
        else return undefined
      }
    }
    out.push(compact({ i: v.i, l: v.l, st: v.st as 'p' | 'd' | undefined, ac }))
  }
  return out
}

/** 양식에 둔 워크플로. 모양만 본다(규칙은 양식과 함께 checkForm이 본다) */
function readFlow(x: unknown): WireFlow | undefined {
  if (!isMap(x)) return undefined
  if (x.ch !== undefined && !isBytes(x.ch, 16)) return undefined
  if (x.ap !== undefined && !(Array.isArray(x.ap) && x.ap.every((s) => typeof s === 'string'))) return undefined
  const bt = readButtons(x.bt)
  if (!bt) return undefined
  return compact({ ch: x.ch as Uint8Array | undefined, ap: x.ap as string[] | undefined, bt })
}

/** 메시지에 실린 워크플로. 규칙에 맞지 않으면 undefined(단추 없이 보인다) */
function readMsgFlow(x: unknown): WireMsgFlow | undefined {
  if (!isMap(x)) return undefined
  if (x.who !== undefined && !(Array.isArray(x.who) && x.who.every((b) => isBytes(b, 32)))) return undefined
  if (x.hm !== undefined && !isBytes(x.hm, 16)) return undefined
  if (x.nt !== undefined && typeof x.nt !== 'string') return undefined
  let src: WireMsgFlow['src']
  if (x.src !== undefined) {
    if (!isMap(x.src) || !isBytes(x.src.m, 32) || typeof x.src.b !== 'string') return undefined
    src = { m: x.src.m as Uint8Array, b: x.src.b }
  }
  let bt: WireButton[] | undefined
  if (x.bt !== undefined && !(bt = readButtons(x.bt))) return undefined
  const wf: WireMsgFlow = compact({ who: x.who as Uint8Array[] | undefined, bt, hm: x.hm as Uint8Array | undefined, src, nt: x.nt as string | undefined })
  return checkMsgFlow(msgFlowOf(wf)) ? wf : undefined
}

function readMentions(x: unknown): Mentions | undefined {
  if (x === undefined) return undefined
  const o = mapOf(x)
  const list = (v: unknown, len: number, max: number) => v === undefined || (Array.isArray(v) && v.length > 0 && v.length <= max && v.every((b) => isBytes(b, len)))
  if (!list(o.u, 32, MAX_MENTION_USERS) || !list(o.g, 16, MAX_MENTION_GROUPS)) bad('x')
  if (o.a !== undefined && o.a !== 'ch' && o.a !== 'here') bad('x')
  if (o.u === undefined && o.g === undefined && o.a === undefined) bad('x')
  return compact({ u: o.u as Uint8Array[] | undefined, g: o.g as Uint8Array[] | undefined, a: o.a as Mentions['a'] })
}

function readChannelRefs(x: unknown): Uint8Array[] | undefined {
  if (x === undefined) return undefined
  if (!Array.isArray(x) || x.length === 0 || x.length > MAX_CHANNEL_REFS || !x.every((b) => isBytes(b, 16))) bad('x')
  return x as Uint8Array[]
}

/** 이름에 경로 구분자와 제어 문자를 두지 않는다 */
const FILE_NAME = /^[^/\\\u0000-\u001f\u007f]+$/u

function readFiles(x: unknown): FileRef[] | undefined {
  if (x === undefined) return undefined
  if (!Array.isArray(x) || x.length === 0 || x.length > MAX_FILES) bad('x')
  return (x as unknown[]).map((f) => {
    const o = mapOf(f)
    if (!isBytes(o.h, 32) || !isText(o.n, MAX_FILE_NAME) || !FILE_NAME.test(o.n) || !isUint(o.s) || o.s > MAX_FILE_BYTES) bad('x')
    if (o.t !== undefined && !isText(o.t, 100)) bad('x')
    // 썸네일은 JPEG만 받는다
    if (o.th !== undefined && !(isBytes(o.th) && o.th.length >= 4 && o.th.length <= MAX_THUMB_BYTES && o.th[0] === 0xff && o.th[1] === 0xd8 && o.th[2] === 0xff)) bad('x')
    if (o.fk !== undefined && !isBytes(o.fk, 32)) bad('x')
    return compact({ h: o.h as Uint8Array, n: o.n as string, s: o.s as number, t: o.t as string | undefined, th: o.th as Uint8Array | undefined, fk: o.fk as Uint8Array | undefined })
  })
}

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
function mapOf(x: unknown): Record<string, unknown> {
  if (typeof x !== 'object' || x === null || Array.isArray(x) || x instanceof Uint8Array) bad('x')
  return x as Record<string, unknown>
}
