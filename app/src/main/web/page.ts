// 앱 브라우저의 페이지 안에서 도는 글(조작, web/control.ts). 페이지의 스크립트와 갈라진 세계(isolated world)에서 돌아, 페이지가 이 함수들을 바꿔치기하지 못한다.
// - look: 보이는 글과 누를 수 있는 것을 줄글로 적고, 누를 수 있는 것마다 번호([12])를 붙인다. 같은 출처의 iframe과 열린 섀도 루트도 들어간다.
//   다른 출처의 iframe은 안을 읽지 못하므로 주소의 호스트만 적는다. 암호 칸의 값은 적지 않는다.
// - locate: 번호의 자리를 화면 가운데로 옮겨 누를 점을 준다. 다른 것에 가려졌으면 무엇이 가렸는지.
// - frame: 찍을 자리(문서 좌표). walk: 나중에 불러오는 그림이 나오게 페이지를 한 번 훑는다.
// - cursor: 가상 마우스(닫힌 섀도 루트라 페이지의 모양에 섞이지 않고, 눌리지 않는다).
// evaluate에 글로 넘기므로 바깥의 이름을 쓰지 않는다.

/** 갈라진 세계의 번호(앱 브라우저에는 프리로드가 없다) */
export const PAGE_WORLD = 977

/** 한 번에 돌려주는 글의 길이 */
export const LOOK_MAX = 30_000

export interface Look {
  title: string
  text: string
  /** 잘린 글자 수 */
  more: number
  /** 번호 → 사람이 읽을 이름(승인 창과 기록에) */
  names: Record<number, string>
}
export type Located = { ok: true; x: number; y: number; kind: string } | { ok: false; reason: 'gone' | 'hidden' | 'disabled' | 'covered' | 'changed'; by?: string }

/** 찍을 자리. grow: 안쪽 칸이 스크롤되는 페이지를 다 보이게 하려면 화면을 이만큼 늘려야 한다 */
export interface Frame {
  x: number
  y: number
  w: number
  h: number
  grow: number
  vw: number
  vh: number
  dpr: number
}

/** 페이지마다 한 번 넣는다(다시 넣어도 번호가 이어진다) */
export const PAGE_SETUP = String.raw`(() => {
if (globalThis.__krillspace) return true;
const refs = new Map(), ids = new WeakMap(), seen = new Map();
let next = 1;
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const ROLES = new Set(['button','link','tab','menuitem','menuitemcheckbox','menuitemradio','checkbox','radio','switch','option','combobox','textbox','searchbox','slider','spinbutton','treeitem','gridcell']);
const visible = (el) => {
  if (!el.isConnected) return false;
  if (el.checkVisibility && !el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
  return true;
};
const boxed = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
const standIn = (el) => (el.tagName === 'LABEL' && el.control && (!visible(el.control) || !boxed(el.control)) ? el.control : null);
const INNER = 'a[href],button,input,select,textarea,iframe,[role=button],[role=link],[role=checkbox],[role=menuitem],[onclick],[contenteditable]';
const steady = (s) => s.replace(/\d+/g, '#');
const kindOf = (el) => {
  const tag = el.tagName.toLowerCase(), role = (el.getAttribute('role') || '').toLowerCase();
  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden') return '';
    if (['button','submit','reset','image'].includes(type)) return 'button';
    if (['checkbox','radio','file','password','range','color'].includes(type)) return type;
    return 'input';
  }
  if (tag === 'textarea') return 'input';
  if (tag === 'select') return 'select';
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'a' && el.hasAttribute('href')) return 'link';
  if (ROLES.has(role)) return role === 'textbox' || role === 'searchbox' ? 'input' : role;
  if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'input';
  // 숨긴 체크박스·파일 칸을 대신하는 이름표
  const ctl = standIn(el);
  if (ctl) return kindOf(ctl);
  if (el.hasAttribute('onclick')) return 'button';
  return '';
};
const pointer = (el) => {
  const view = el.ownerDocument.defaultView;
  return !!view && view.getComputedStyle(el).cursor === 'pointer' && !(el.parentElement && view.getComputedStyle(el.parentElement).cursor === 'pointer');
};
// 이름표의 글. 이름표가 칸을 감싸고 있으면 칸 안의 글(고르기 항목, 적은 글)은 뺀다
const wordsOf = (node, skip) => (node === skip ? '' : node.nodeType === 3 ? node.data : node.nodeType === 1 && !/^(script|style)$/i.test(node.tagName) ? Array.from(node.childNodes).map((c) => wordsOf(c, skip)).join(' ') : '');
const labelOf = (el) => {
  const doc = el.ownerDocument;
  const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((i) => doc.getElementById(i)?.textContent ?? '').join(' ');
  const lab = el.labels && el.labels.length ? Array.from(el.labels).map((l) => wordsOf(l, el)).join(' ') : '';
  return clean(el.getAttribute('aria-label') || by || lab || '', 120);
};
const nameOf = (el, kind) => {
  const label = labelOf(el);
  if (kind === 'input' || kind === 'select' || kind === 'password' || kind === 'file' || kind === 'range' || kind === 'color') {
    if (label) return label;
    // 이름표가 없으면 같은 줄(표의 앞 칸 등)의 글을 빌린다
    const row = el.closest('tr');
    const near = row ? clean(row.querySelector('th')?.innerText, 80) : '';
    return clean(el.getAttribute('placeholder') || near || el.getAttribute('title') || el.getAttribute('name') || '', 120);
  }
  const img = el.querySelector && el.querySelector('img[alt]');
  return label || clean(el.innerText || el.value || el.getAttribute('title') || (img && img.alt) || el.getAttribute('name') || '', 120);
};
const refOf = (el) => {
  let n = ids.get(el);
  if (!n) { n = next++; ids.set(el, n); refs.set(n, new WeakRef(el)); }
  return n;
};
const BLOCK = /^(block|flex|grid|table|table-row|list-item|table-caption|flow-root)$/;
const frameDoc = (f) => { try { return f.contentDocument && f.contentDocument.body ? f.contentDocument : null; } catch { return null; } };
const look = (max, query) => {
  const lines = [], names = {};
  let line = '', mark = '';
  // 목록과 제목의 표시는 글이 나올 때 붙인다. 접힌 메뉴처럼 글이 없는 항목이 빈 "-" 줄로 쌓이지 않고, 빈 칸뿐인 표의 줄도 나오지 않는다
  const flush = () => { const s = line.replace(/\s+/g, ' ').trim(); line = ''; if (s && !/^[|\s]+$/.test(s)) { lines.push(mark + s); mark = ''; } };
  const add = (s) => { line += s; };
  const walk = (node) => {
    if (node.nodeType === 3) return add(node.data);
    if (node.nodeType !== 1) return;
    const el = node, tag = el.tagName.toLowerCase();
    if (['script','style','noscript','template','head','meta','link','svg'].includes(tag) && !(tag === 'svg' && el.getAttribute('role') === 'button')) return;
    if (el.hasAttribute('data-krillspace-cursor')) return;
    const view = el.ownerDocument.defaultView;
    if (!view) return;
    const st = view.getComputedStyle(el);
    if (st.display === 'none') return;
    if (tag === 'br') return flush();
    const shown = visible(el);
    if (tag === 'iframe' || tag === 'frame') {
      if (!shown || !boxed(el)) return;
      const doc = frameDoc(el);
      flush(); mark = '';
      if (doc) { lines.push('--- frame ---'); walk(doc.body); flush(); lines.push('--- end frame ---'); }
      else { let host = ''; try { host = new URL(el.src).host; } catch {} if (host) lines.push('(frame from another site: ' + host + ', its contents cannot be read here)'); }
      return;
    }
    const kind = shown ? kindOf(el) || (boxed(el) && pointer(el) ? 'button' : '') : '';
    const block = BLOCK.test(st.display);
    if (block) flush();
    if (kind) {
      const n = refOf(el), name = nameOf(el, kind);
      names[n] = kind + (name ? ' "' + name + '"' : '');
      seen.set(n, steady(names[n]));
      let s = '[' + n + '] ' + names[n];
      if (kind === 'password') s += ' (the user types this)';
      else if (kind === 'input') { const v = clean('value' in el ? el.value : el.innerText, 200); s += v ? ' = "' + v + '"' : ' (empty)'; }
      else if (kind === 'select') s += ' = "' + clean(el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].text : '', 80) + '" options: ' + Array.from(el.options).slice(0, 25).map((o) => clean(o.text, 60)).join(' | ') + (el.options.length > 25 ? ' | …' : '');
      if (el.checked === true || standIn(el)?.checked === true || el.getAttribute('aria-checked') === 'true') s += ' (checked)';
      if (el.getAttribute('aria-selected') === 'true') s += ' (selected)';
      if (el.getAttribute('aria-expanded')) s += el.getAttribute('aria-expanded') === 'true' ? ' (open)' : ' (closed)';
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') s += ' (disabled)';
      add(' ' + s + ' ');
      // 안의 글은 이름에 이미 있다. 긴 것(표의 줄을 통째로 누르는 것 등)은 안을 더 본다
      const own = clean(el.innerText, 400);
      if (['input','select','password','file','range','color','checkbox','radio'].includes(kind) || (own.length <= 120 && !el.querySelector(INNER))) { if (block) flush(); return; }
    }
    const h = /^h([1-6])$/.exec(tag);
    const sign = h ? '#'.repeat(Number(h[1])) + ' ' : tag === 'li' ? '- ' : '';
    if (sign) { if (block) mark = sign; else add(sign); }
    if (tag === 'img' && shown && el.alt) add(' (image: ' + clean(el.alt, 80) + ') ');
    if (shown || st.display === 'contents' || st.visibility === 'hidden') {
      const kids = el.shadowRoot ? el.shadowRoot.childNodes : tag === 'slot' ? (el.assignedNodes().length ? el.assignedNodes() : el.childNodes) : el.childNodes;
      for (const k of kids) { if (k.nodeType === 3 && st.visibility === 'hidden') continue; walk(k); }
    }
    if (tag === 'td' || tag === 'th') add(' | ');
    if (block) flush();
    if (sign && block) mark = '';
  };
  if (document.body) walk(document.body);
  flush();
  let out = lines;
  if (query) {
    const q = query.toLowerCase(), keep = new Set();
    lines.forEach((l, i) => { if (l.toLowerCase().includes(q)) for (let j = i - 2; j <= i + 2; j++) if (lines[j] !== undefined) keep.add(j); });
    out = lines.filter((_, i) => keep.has(i));
  }
  const text = out.join('\n');
  return { title: document.title || '', text: text.slice(0, max), more: Math.max(0, text.length - max), names };
};
const get = (n) => { const el = refs.get(n)?.deref(); return el && el.isConnected ? el : null; };
// 같은 출처의 iframe 안이면 맨 바깥 화면의 좌표로
const offset = (el) => { let x = 0, y = 0, w = el.ownerDocument.defaultView; while (w && w !== window && w.frameElement) { const f = w.frameElement, r = f.getBoundingClientRect(); x += r.left + f.clientLeft; y += r.top + f.clientTop; w = w.parent; } return { x, y }; };
const hit = (x, y) => {
  let doc = document, el = doc.elementFromPoint(x, y);
  for (let i = 0; el && i < 20; i++) {
    const inner = /^i?frame$/i.test(el.tagName) ? frameDoc(el) : null;
    if (inner) { const r = el.getBoundingClientRect(); x -= r.left + el.clientLeft; y -= r.top + el.clientTop; const e = inner.elementFromPoint(x, y); if (!e) break; el = e; continue; }
    const deep = el.shadowRoot ? el.shadowRoot.elementFromPoint(x, y) : null;
    if (!deep || deep === el) break;
    el = deep;
  }
  return el;
};
const inside = (a, b) => { for (let n = a; n; n = n.parentNode || n.host) if (n === b) return true; return false; };
const locate = (n) => {
  const el = get(n);
  if (!el) return { ok: false, reason: 'gone' };
  if (!visible(el)) return { ok: false, reason: 'hidden' };
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { ok: false, reason: 'disabled' };
  // 본 뒤에 다른 단추로 바뀌었으면(같은 자리의 "저장"이 "삭제"로) 누르지 않는다. 숫자만 바뀐 것은 괜찮다
  const kind = kindOf(el) || 'button', name = nameOf(el, kind);
  if (seen.get(n) !== steady(kind + (name ? ' "' + name + '"' : ''))) return { ok: false, reason: 'changed' };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rects = Array.from(el.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  if (!rects.length) return { ok: false, reason: 'hidden' };
  const o = offset(el);
  let by;
  for (const r of rects) for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
    const x = o.x + r.left + r.width * fx, y = o.y + r.top + r.height * fy;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    const top = hit(x, y);
    if (top && (inside(top, el) || Array.from(el.labels || []).some((l) => inside(top, l)))) return { ok: true, x, y, kind };
    if (top && !by) by = top;
  }
  return { ok: false, reason: 'covered', by: by ? clean(by.innerText || by.getAttribute('aria-label') || by.tagName.toLowerCase(), 80) : '' };
};
// select가 아니라 페이지가 만든 고르기 칸인가. 아무 단추나 "고르기"로 누르지 않게 한다
const isList = (el) => (el.getAttribute('role') || '').toLowerCase() === 'combobox' || /^(listbox|menu|tree|grid|true)$/i.test(el.getAttribute('aria-haspopup') || '') || /^(list|both)$/i.test(el.getAttribute('aria-autocomplete') || '');
// 입력 칸의 종류: 사람이 넣어야 하는 것(암호·카드·인증 번호·파일)은 이름으로 알린다
const field = (n) => {
  const el = get(n);
  if (!el) return 'gone';
  const type = (el.getAttribute('type') || '').toLowerCase(), auto = (el.getAttribute('autocomplete') || '').toLowerCase();
  if (type === 'password' || /password/.test(auto)) return 'password';
  if (/(^|\s)cc-/.test(auto) || /card.?(no|num)|cvc|cvv/i.test((el.name || '') + ' ' + (el.id || ''))) return 'card';
  if (/one-time-code/.test(auto)) return 'code';
  if (type === 'file') return 'file';
  if (['date','time','month','week','datetime-local','color','range'].includes(type)) return 'value';
  if (el.readOnly) return 'readonly';
  if (el.tagName === 'SELECT') return 'select';
  // 글을 치면 목록이 펼쳐지는 칸(검색 제안, 페이지가 만든 고르기 칸)
  if (isList(el)) return 'list';
  if (['INPUT','TEXTAREA'].includes(el.tagName) || el.isContentEditable) return 'text';
  // 겉이 입력 칸이 아닌 것(role만 준 것): 누르면 초점이 가는 곳에 친다
  return 'text';
};
const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
const setValue = (n, v) => { const el = get(n); if (!el) return false; el.focus(); el.value = v; fire(el); return el.value === v; };
// 같은 글의 항목. 없으면 그 글이 든 것이 하나뿐일 때 그것
const match = (list, text, option) => {
  const want = clean(option, 300).toLowerCase(), part = list.filter((x) => text(x).includes(want));
  return list.find((x) => text(x) === want) || (part.length === 1 ? part[0] : null);
};
const choose = (n, option) => {
  const el = get(n);
  if (el && el.tagName !== 'SELECT' && isList(el)) return el.getAttribute('aria-expanded') === 'true' ? 'open' : 'list';
  if (!el || el.tagName !== 'SELECT') return null;
  const list = Array.from(el.options);
  const words = (x) => clean(x.text, 300).toLowerCase(), want = clean(option, 300).toLowerCase();
  const o = list.find((x) => words(x) === want) || list.find((x) => x.value.toLowerCase() === want) || match(list, words, option);
  if (!o || o.disabled) return false;
  el.focus();
  o.selected = true;
  fire(el);
  return true;
};
// 열린 고르기 칸에서 그 글의 항목을 찾아 번호를 준다(누르는 것은 control.ts). 그 칸의 목록을 알면 그 안에서만 찾는다
const pick = (n, option) => {
  const el = get(n);
  if (!el) return 0;
  const root = el.getRootNode(), ids = ((el.getAttribute('aria-controls') || '') + ' ' + (el.getAttribute('aria-owns') || '')).split(/\s+/).filter(Boolean);
  const own = ids.map((i) => root.getElementById?.(i) || el.ownerDocument.getElementById(i)).filter((x) => x && visible(x) && boxed(x));
  const all = (own.length ? own : [root]).flatMap((r) => Array.from(r.querySelectorAll('[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem]')));
  const list = all.filter((x) => x !== el && visible(x) && boxed(x) && x.getAttribute('aria-disabled') !== 'true');
  const o = match(list, (x) => nameOf(x, kindOf(x)).toLowerCase(), option);
  if (!o) return 0;
  const r = refOf(o), name = nameOf(o, kindOf(o));
  seen.set(r, steady(kindOf(o) + (name ? ' "' + name + '"' : '')));
  return r;
};
// 초점이 있는 칸에 글을 넣을 준비: 있던 글을 모두 고르거나(바꾸기) 끝으로 간다(덧붙이기)
const aim = (all) => {
  let doc = document;
  while (doc.activeElement && /^i?frame$/i.test(doc.activeElement.tagName) && frameDoc(doc.activeElement)) doc = frameDoc(doc.activeElement);
  let el = doc.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === doc.body) return false;
  // 초점이 암호 칸으로 옮겨 갔으면 치지 않는다
  if ((el.getAttribute('type') || '').toLowerCase() === 'password') return false;
  if (typeof el.select === 'function') { el.select(); if (!all) { try { el.setSelectionRange(el.value.length, el.value.length); } catch {} } }
  else if (el.isContentEditable) { const r = doc.createRange(); r.selectNodeContents(el); if (!all) r.collapse(false); const s = doc.getSelection(); s.removeAllRanges(); s.addRange(r); }
  else return false;
  return true;
};
const scroll = (n, dir) => {
  if (n) { const el = get(n); if (!el) return false; el.scrollIntoView({ block: 'center', behavior: 'instant' }); return true; }
  let el = hit(innerWidth / 2, innerHeight / 2);
  const view = el?.ownerDocument.defaultView || window;
  while (el && !(el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(view.getComputedStyle(el).overflowY))) el = el.parentElement;
  const target = el || view.document.scrollingElement || document.scrollingElement;
  const d = Math.round((el ? el.clientHeight : view.innerHeight) * 0.8);
  const before = target.scrollTop;
  target.scrollBy({ top: dir === 'up' ? -d : d, behavior: 'instant' });
  return target.scrollTop !== before;
};
// 화면에서 가장 큰 안쪽 스크롤 칸(문서 자체가 스크롤되면 null)
const innerScroller = () => {
  const root = document.scrollingElement || document.documentElement;
  if (root.scrollHeight > innerHeight + 4) return null;
  let el = hit(innerWidth / 2, innerHeight / 2);
  for (; el; el = el.parentElement || (el.getRootNode() && el.getRootNode().host) || null) {
    if (el.ownerDocument === document && el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
};
const docs = () => { const out = [document]; for (let i = 0; i < out.length && i < 50; i++) for (const f of out[i].querySelectorAll('iframe,frame')) { const d = frameDoc(f); if (d) out.push(d); } return out; };
const PART = 'table,figure,dialog,[role=dialog],form,fieldset,article,section,ul,ol,dl,pre,blockquote,[role=table],[role=grid],[role=region]';
// 찍을 부분: 선택자가 맞는 것, 또는 그 글이 든 가장 안쪽의 표·구역. 제목이면 다음 제목 앞까지
const partOf = (sel, text) => {
  for (const doc of docs()) {
    if (!doc.body) continue;
    if (sel) {
      let list = [];
      try { list = Array.from(doc.querySelectorAll(sel)); } catch { return []; }
      const el = list.find((e) => visible(e) && boxed(e));
      if (el) return [el];
      continue;
    }
    const want = clean(text, 200).toLowerCase(), has = (e) => clean(e.innerText, 1e6).toLowerCase().includes(want);
    if (!has(doc.body)) continue;
    let el = doc.body;
    for (let next = el; next; ) { el = next; next = Array.from(el.children).find((c) => visible(c) && has(c)) || null; }
    if (el === doc.body) continue;
    const title = el.closest('h1,h2,h3,h4,h5,h6');
    if (title) {
      // 제목만 감싼 칸이면 그 칸부터 본다
      let from = title;
      while (from.parentElement && from.parentElement !== doc.body && from.parentElement.children.length === 1) from = from.parentElement;
      const level = Number(title.tagName[1]), out = [from];
      for (let n = from.nextElementSibling; n; n = n.nextElementSibling) {
        const h = /^H[1-6]$/.test(n.tagName) ? n : n.querySelector('h1,h2,h3,h4,h5,h6');
        if (h && Number(h.tagName[1]) <= level) break;
        if (visible(n) && boxed(n)) out.push(n);
      }
      return out;
    }
    const box = el.closest(PART) || el;
    if (boxed(box)) return [box];
    return boxed(el) ? [el] : [];
  }
  return [];
};
const frame = (part) => {
  const root = document.scrollingElement || document.documentElement;
  const base = { vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, grow: 0 };
  if (part.full) {
    const s = innerScroller();
    return { ...base, x: 0, y: 0, w: Math.max(innerWidth, Math.min(root.scrollWidth, innerWidth * 3)), h: Math.max(root.scrollHeight, innerHeight), grow: s ? s.scrollHeight - s.clientHeight : 0 };
  }
  if (!part.text && !part.selector) return { ...base, x: scrollX, y: scrollY, w: innerWidth, h: innerHeight };
  const els = partOf(part.selector, part.text);
  if (!els.length) return false;
  els[0].scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const el of els) { const o = offset(el), q = el.getBoundingClientRect(); l = Math.min(l, o.x + q.left); t = Math.min(t, o.y + q.top); r = Math.max(r, o.x + q.right); b = Math.max(b, o.y + q.bottom); }
  const s = innerScroller();
  const pad = 8, x = Math.max(0, l + scrollX - pad), y = Math.max(0, t + scrollY - pad);
  return { ...base, x, y, w: r + scrollX + pad - x, h: b + scrollY + pad - y, grow: s && inside(els[0], s) ? Math.max(0, Math.ceil(b - t) + 2 * pad - s.clientHeight) : 0 };
};
const walk = async (ms) => {
  const s = innerScroller() || document.scrollingElement || document.documentElement;
  const step = Math.max(200, s.clientHeight * 0.9), was = s.scrollTop, end = Date.now() + ms;
  for (let y = 0; y < s.scrollHeight && y < 16000 && Date.now() < end; y += step) { s.scrollTo({ top: y, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 90)); }
  // 보이게 된 그림이 다 올 때까지 조금 기다린다
  while (Date.now() < end && Array.from(document.images).some((i) => !i.complete && boxed(i))) await new Promise((r) => setTimeout(r, 100));
  s.scrollTo({ top: 0, behavior: 'instant' });
  await new Promise((r) => setTimeout(r, 150));
  return was;
};
// 찍느라 움직인 스크롤을 되돌린다
const scrolls = () => { const s = innerScroller() || document.scrollingElement || document.documentElement; return { x: scrollX, y: scrollY, inner: s.scrollTop }; };
const unscroll = (p) => { scrollTo({ left: p.x, top: p.y, behavior: 'instant' }); const s = innerScroller(); if (s) s.scrollTo({ top: p.inner, behavior: 'instant' }); return true; };
// 가상 마우스
let host, arrow, ring;
const cursor = async (x, y, press) => {
  if (!host || !host.isConnected) {
    host = document.createElement('div');
    host.setAttribute('data-krillspace-cursor', '');
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', margin: '0', padding: '0', border: '0', background: 'transparent', pointerEvents: 'none', zIndex: '2147483647', overflow: 'hidden' });
    const root = host.attachShadow({ mode: 'closed' });
    arrow = document.createElement('div');
    Object.assign(arrow.style, { position: 'absolute', left: '0', top: '0', width: '26px', height: '26px', transform: 'translate(' + innerWidth / 2 + 'px,' + innerHeight / 2 + 'px)', transition: 'transform 260ms cubic-bezier(.3,.7,.3,1)', filter: 'drop-shadow(0 1px 3px rgba(0,0,0,.45))' });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '26'); svg.setAttribute('height', '26');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'M3 2l7 18 2.6-7.4L20 10z'); p.setAttribute('fill', '#3b6fe0'); p.setAttribute('stroke', '#fff'); p.setAttribute('stroke-width', '1.6'); p.setAttribute('stroke-linejoin', 'round');
    svg.append(p); arrow.append(svg);
    ring = document.createElement('div');
    Object.assign(ring.style, { position: 'absolute', left: '0', top: '0', width: '36px', height: '36px', marginLeft: '-18px', marginTop: '-18px', borderRadius: '50%', border: '3px solid #3b6fe0', opacity: '0' });
    root.append(ring, arrow);
    (document.body || document.documentElement).append(host);
    void arrow.offsetWidth;
  }
  // 페이지의 대화 상자(top layer) 위에도 보이게
  try { host.popover = 'manual'; if (host.matches(':popover-open')) host.hidePopover(); host.showPopover(); } catch {}
  arrow.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)';
  if (!press) { await new Promise((r) => setTimeout(r, 280)); return true; }
  ring.animate([{ opacity: 0.9, transform: 'translate(' + x + 'px,' + y + 'px) scale(.3)' }, { opacity: 0, transform: 'translate(' + x + 'px,' + y + 'px) scale(1.2)' }], { duration: 380 });
  return true;
};
const hideCursor = () => { host?.remove(); host = undefined; return true; };
const measure = () => ({ ready: document.readyState, len: (document.body?.innerText || '').length + document.getElementsByTagName('*').length });
const has = (s) => (document.body?.innerText || '').toLowerCase().includes(s.toLowerCase()) || Array.from(document.querySelectorAll('iframe,frame')).some((f) => (frameDoc(f)?.body.innerText || '').toLowerCase().includes(s.toLowerCase()));
globalThis.__krillspace = { look, locate, field, setValue, choose, pick, aim, scroll, cursor, hideCursor, measure, has, frame, walk, scrolls, unscroll };
return true;
})()`
