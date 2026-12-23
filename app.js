// Haru: daily to-do list. Tasks live in Firestore under users/{uid}/tasks.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

// This config is not a secret: the database rules decide who can read and write.
const firebaseConfig = {
  apiKey: 'AIzaSyBUETwhBzfassPh4kioQ6icKdWfMO-6QvM',
  authDomain: 'haru-gkfn261222.firebaseapp.com',
  projectId: 'haru-gkfn261222',
  storageBucket: 'haru-gkfn261222.firebasestorage.app',
  messagingSenderId: '1068994860746',
  appId: '1:1068994860746:web:38f8469065970b3ab08633'
};

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
let fs;
try {
  // Keeps a copy on the device, so the list works offline and syncs later
  fs = initializeFirestore(fb, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch {
  fs = initializeFirestore(fb, {});
}

// ---------- helpers ----------
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const wd = s => parse(s).getDay();
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- languages: English, Spanish (Argentina), Korean ----------
const usFlag = (() => {
  let s = '<svg viewBox="0 0 38 20" preserveAspectRatio="xMinYMid slice" aria-hidden="true"><rect width="38" height="20" fill="#fff"/>';
  for (let i = 0; i < 13; i += 2) s += `<rect y="${(i * 20 / 13).toFixed(2)}" width="38" height="${(20 / 13).toFixed(2)}" fill="#B22234"/>`;
  s += '<rect width="15.2" height="10.77" fill="#3C3B6E"/>';
  for (let r = 0; r < 9; r++) for (let c = 0; c < (r % 2 ? 5 : 6); c++)
    s += `<circle cx="${(1.267 * (1 + 2 * c + (r % 2))).toFixed(2)}" cy="${(1.077 * (r + 1)).toFixed(2)}" r=".42" fill="#fff"/>`;
  return s + '</svg>';
})();
const arFlag = '<svg viewBox="0 0 28 18" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="28" height="18" fill="#74ACDF"/><rect y="6" width="28" height="6" fill="#fff"/>'
  + '<circle cx="14" cy="9" r="2.3" fill="none" stroke="#F6B40E" stroke-width=".9" stroke-dasharray=".75 .55"/><circle cx="14" cy="9" r="1.5" fill="#F6B40E"/></svg>';
const krFlag = (() => {
  // 태극기: taeguk in the middle, 건 곤 감 리 in the corners
  const tri = (a, p) => `<g transform="translate(18 12) rotate(${a})">` + p.map((solid, k) => {
    const x = 8 + k * 1.5;
    return solid ? `<rect x="${x}" y="-3" width="1" height="6"/>` : `<rect x="${x}" y="-3" width="1" height="2.7"/><rect x="${x}" y=".3" width="1" height="2.7"/>`;
  }).join('') + '</g>';
  return '<svg viewBox="0 0 36 24" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="36" height="24" fill="#fff"/>'
    + '<g transform="translate(18 12) rotate(33.69)"><circle r="6" fill="#0047A0"/><path d="M-6 0A6 6 0 0 1 6 0A3 3 0 0 0 0 0A3 3 0 0 1-6 0Z" fill="#CD2E3A"/></g>'
    + '<g fill="#000">' + tri(-146.31, [1, 1, 1]) + tri(-33.69, [0, 1, 0]) + tri(146.31, [1, 0, 1]) + tri(33.69, [0, 0, 0]) + '</g></svg>';
})();

const L = {
  en: {
    loc: 'en-US', name: 'English', code: 'EN', flag: usFlag,
    wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    signinText: 'Your daily list, the same on your phone and your PC. Sign in to open it.',
    google: 'Sign in with Google', tagline: 'My day, one list.',
    back: 'Back to today', cal: 'Calendar', prevMonth: 'Previous month', nextMonth: 'Next month', todayBtn: 'Today', ph: 'New task…', add: 'Add',
    coming: 'Coming up', upnone: 'No one-off dates after this week.', empty: 'Nothing planned for this day yet.',
    weekStarts: 'Week starts on', installHaru: 'Install Haru', signout: 'Sign out',
    getTitle: 'Get Haru on your phone', getText: 'Scan with your phone’s camera, sign in, then tap ⋮ → Install app.',
    installPC: 'Install on this PC', undo: 'Undo', qrAlt: 'QR code that opens Haru on your phone',
    howOften: 'How often', prevWeek: 'Previous week', nextWeek: 'Next week', chooseDay: 'Choose a day', newTask: 'New task', lang: 'Language',
    loading: 'Loading your list…', todayPre: 'Today · ', nothing: 'Nothing planned',
    sum: (n, d) => n + ' to do' + (d ? ', ' + d + ' done' : ''),
    count: n => n + `<span class="w"> task${n > 1 ? 's' : ''}</span>`,
    countAria: n => n ? n + (n > 1 ? ' tasks' : ' task') : 'nothing planned', todayAria: ', today',
    every: w => 'Every ' + w, only: d => 'Only ' + d, from: d => 'From ' + d,
    daily: 'Daily', until: d => 'Until ' + d,
    stopDaily: 'Daily: tap to stop after this day', resumeDaily: 'Tap to repeat every day again',
    stopped: d => 'Won’t show after ' + d,
    finished: 'Finished',
    failed: 'Couldn’t save that change. Check your connection and try again.',
    deleted: t => 'Deleted “' + t + '”',
    synced: 'Synced: the same list on all your devices.',
    offline: 'Offline: showing the copy on this device. Changes sync when you’re back online.',
    denied: 'This Google account can’t open this list. Sign out and use your own account.',
    loadFail: 'Your list can’t be loaded right now. Try again later.',
    signinFail: c => 'Sign-in didn’t work (' + c + '). Try again.',
    done: 'Done', edit: 'Edit', del: 'Delete', editTask: 'Edit task',
  },
  es: {
    loc: 'es-AR', name: 'Español', code: 'ES', flag: arFlag,
    wd: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'],
    signinText: 'Tu lista del día, igual en el teléfono y en la PC. Inicia sesión para abrirla.',
    google: 'Iniciar sesión con Google', tagline: 'Mi día, una lista.',
    back: 'Volver a hoy', cal: 'Calendario', prevMonth: 'Mes anterior', nextMonth: 'Mes siguiente', todayBtn: 'Hoy', ph: 'Nueva tarea…', add: 'Agregar',
    coming: 'Próximamente', upnone: 'No hay fechas sueltas después de esta semana.', empty: 'Todavía no hay nada para este día.',
    weekStarts: 'La semana empieza el', installHaru: 'Instalar Haru', signout: 'Cerrar sesión',
    getTitle: 'Haru en tu teléfono', getText: 'Escanear con la cámara del teléfono, iniciar sesión y tocar ⋮ → Instalar app.',
    installPC: 'Instalar en esta PC', undo: 'Deshacer', qrAlt: 'Código QR que abre Haru en el teléfono',
    howOften: 'Frecuencia', prevWeek: 'Semana anterior', nextWeek: 'Semana siguiente', chooseDay: 'Elegir un día', newTask: 'Nueva tarea', lang: 'Idioma',
    loading: 'Cargando tu lista…', todayPre: 'Hoy · ', nothing: 'Nada planeado',
    sum: (n, d) => n + ' por hacer' + (d ? ', ' + d + (d > 1 ? ' hechas' : ' hecha') : ''),
    count: n => n + `<span class="w"> tarea${n > 1 ? 's' : ''}</span>`,
    countAria: n => n ? n + (n > 1 ? ' tareas' : ' tarea') : 'nada planeado', todayAria: ', hoy',
    every: w => 'Cada ' + w.toLowerCase(), only: d => 'Solo ' + d, from: d => 'Desde ' + d,
    daily: 'Diario', until: d => 'Hasta ' + d,
    stopDaily: 'Diario: tocar para terminar después de este día', resumeDaily: 'Tocar para repetir cada día otra vez',
    stopped: d => 'No aparece después del ' + d,
    finished: 'Terminado',
    failed: 'No se pudo guardar el cambio. Revisar la conexión e intentar de nuevo.',
    deleted: t => 'Borrada: “' + t + '”',
    synced: 'Sincronizado: la misma lista en todos los dispositivos.',
    offline: 'Sin conexión: se muestra la copia de este dispositivo. Los cambios se sincronizan al volver a conectarse.',
    denied: 'Esta cuenta de Google no puede abrir esta lista. Cerrar sesión y usar la cuenta propia.',
    loadFail: 'No se puede cargar la lista ahora. Intentar más tarde.',
    signinFail: c => 'No se pudo iniciar sesión (' + c + '). Intentar de nuevo.',
    done: 'Hecha', edit: 'Editar', del: 'Borrar', editTask: 'Editar tarea',
  },
  ko: {
    loc: 'ko-KR', name: '한국어', code: 'KO', flag: krFlag,
    wd: ['일(日)', '월(月)', '화(火)', '수(水)', '목(木)', '금(金)', '토(土)'],   // week strip: with 한자
    wdPlain: ['일', '월', '화', '수', '목', '금', '토'],                       // 매주 화, tags, Coming up
    signinText: '휴대폰과 PC에서 똑같이 보이는 나의 하루 목록. 로그인해서 열어 보세요.',
    google: 'Google로 로그인', tagline: '나의 하루, 하나의 목록.',
    back: '오늘로 돌아가기', cal: '달력', prevMonth: '이전 달', nextMonth: '다음 달', todayBtn: '오늘', ph: '할 일 추가…', add: '추가',
    coming: '다가오는 일정', upnone: '이번 주 이후에는 일정이 없어요.', empty: '이 날은 아직 계획이 없어요.',
    weekStarts: '한 주의 시작', installHaru: 'Haru 설치', signout: '로그아웃',
    getTitle: '휴대폰에서 Haru 쓰기', getText: '휴대폰 카메라로 스캔하고 로그인한 뒤 ⋮ → 앱 설치를 누르세요.',
    installPC: '이 PC에 설치', undo: '되돌리기', qrAlt: '휴대폰에서 Haru를 여는 QR 코드',
    howOften: '반복', prevWeek: '이전 주', nextWeek: '다음 주', chooseDay: '날짜 고르기', newTask: '새 할 일', lang: '언어',
    loading: '목록을 불러오는 중…', todayPre: '오늘 · ', nothing: '계획 없음',
    sum: (n, d) => '할 일 ' + n + '개' + (d ? ', 완료 ' + d + '개' : ''),
    count: n => n + '<span class="w">개</span>',
    countAria: n => n ? '할 일 ' + n + '개' : '계획 없음', todayAria: ', 오늘',
    every: w => '매주 ' + w, only: d => d + '만', from: d => d + '부터',
    daily: '매일', until: d => d + '까지',
    stopDaily: '매일: 누르면 이날까지만 보여요', resumeDaily: '누르면 다시 매일 반복해요',
    stopped: d => d + ' 이후로는 안 보여요',
    finished: '완료',
    failed: '변경 사항을 저장하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.',
    deleted: t => '“' + t + '” 삭제됨',
    synced: '동기화됨: 모든 기기에서 같은 목록이에요.',
    offline: '오프라인: 이 기기에 저장된 목록을 보여 줘요. 다시 연결되면 동기화돼요.',
    denied: '이 Google 계정으로는 이 목록을 열 수 없어요. 로그아웃하고 본인 계정을 사용하세요.',
    loadFail: '지금은 목록을 불러올 수 없어요. 나중에 다시 시도해 주세요.',
    signinFail: c => '로그인하지 못했어요 (' + c + '). 다시 시도해 주세요.',
    done: '완료', edit: '수정', del: '삭제', editTask: '할 일 수정',
  },
};

let lang = 'en';
try {
  const saved = localStorage.getItem('haru-lang');
  const nav = (navigator.language || '').slice(0, 2);
  lang = L[saved] ? saved : L[nav] ? nav : 'en';
} catch {}
let t = L[lang];

const plain = i => (t.wdPlain || t.wd)[i];
const fmt = (s, o) => parse(s).toLocaleDateString(t.loc, o);
const shortDate = s => fmt(s, { month: 'short', day: 'numeric' }).replace(/\.$/, '');
const longDate = s => cap(fmt(s, { weekday: 'long', month: 'long', day: 'numeric' }));

let today = ymd(new Date());
let sel = today;
let tasks = new Map();
let loaded = false;
let col = null, unsub = null;
let editing = null;
let drag = null;   // the task being dragged to a new place
let statusKey = '';

const status = key => { statusKey = key; $('status').textContent = key ? t[key] : ''; $('status').classList.toggle('ok', key === 'synced'); };
const failed = () => status('failed');

// ---------- what shows on a day ----------
function forDay(d) {
  const out = [];
  for (const [id, k] of tasks) {
    if (k.date === d || (!k.date && k.repeat === wd(d))) out.push([id, k]);
    // Every day: from its start day until the day it was stopped (open-ended until then)
    else if (k.repeat === 'daily' && d >= k.start && (!k.until || d <= k.until)) out.push([id, k]);
  }
  if (d === today) {
    // One-time tasks not done yet roll over to today, however old (ticked today: stay, shown done)
    for (const [id, k] of tasks) {
      if (k.date && k.date < today && (!(k.done || []).includes(k.date) || k.doneAt === today)) out.push([id, k, true]);
    }
  }
  return out.sort((a, b) => sortKey(a[1]) - sortKey(b[1]));
}
// Order in the list: the place the task was dragged to, else when it was added
const sortKey = k => k.order ?? k.created ?? 0;
const isDone = (k, d, late) => (k.done || []).includes(late ? k.date : d);

// ---------- drawing ----------
// The week always runs in the same order: Sun→Sat or Mon→Sun (saved on this device)
let weekStartDay = 0;
try { weekStartDay = localStorage.getItem('haru-weekstart') === '1' ? 1 : 0; } catch {}
const weekStart = d => addDays(d, -((wd(d) - weekStartDay + 7) % 7));

function renderDays() {
  const start = weekStart(sel);
  let html = '';
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    const n = forDay(d).length;
    const isToday = d === today;
    const label = longDate(d) + (isToday ? t.todayAria : '') + ', ' + t.countAria(n);
    html += `<button type="button" data-d="${d}" class="${isToday ? 'today' : ''}" aria-pressed="${d === sel}" aria-label="${esc(label)}"><span>${t.wd[wd(d)]}</span><b>${parse(d).getDate()}</b><i>${n ? t.count(n) : ''}</i></button>`;
  }
  $('days').innerHTML = html;
  const end = addDays(start, 6);
  $('range').textContent = shortDate(start) + ' – ' + shortDate(end);
  $('go-today').hidden = today >= start && today <= end;
  $('ws-sun').checked = weekStartDay === 0;
  $('ws-mon').checked = weekStartDay === 1;
}

function renderHead() {
  const items = forDay(sel);
  const done = items.filter(([, k, late]) => isDone(k, sel, late)).length;
  $('title').textContent = longDate(sel);
  const prefix = sel === today ? t.todayPre : '';
  $('sum').textContent = !loaded ? t.loading
    : items.length === 0 ? prefix + t.nothing
    : prefix + t.sum(items.length - done, done);
  $('every-l').textContent = t.every(plain(wd(sel)));
  $('once-l').textContent = t.only(shortDate(sel));
  $('daily-l').textContent = t.daily;
}

function renderList() {
  if (editing || drag || press) return;
  const focused = document.activeElement?.id;
  const items = forDay(sel);
  $('list').innerHTML = items.map(([id, k, late]) => {
    const done = isDone(k, sel, late);
    // Every-day tag: "Finished" on its last day (tap = restart); before that it stays "Daily" (tap = end on that day)
    const tag = late ? `<span class="tag late">${esc(t.from(shortDate(k.date)))}</span>`
      : k.repeat === 'daily'
        ? (k.until === sel
          ? `<button type="button" class="tag daily ended" aria-label="${esc(t.finished + '. ' + t.resumeDaily)}" title="${esc(t.resumeDaily)}">${esc(t.finished)}</button>`
          : `<button type="button" class="tag daily" aria-label="${esc(t.stopDaily)}" title="${esc(t.stopDaily)}">${esc(t.daily)}</button>`)
      : k.date ? '' : `<span class="tag">${esc(t.every(plain(k.repeat)))}</span>`;
    return `<li data-id="${esc(id)}" data-late="${late ? 1 : ''}" class="${done ? 'done' : ''}">
      <input type="checkbox" class="ck" id="ck-${esc(id)}" ${done ? 'checked' : ''} aria-label="${esc(t.done)}">
      <label class="txt" for="ck-${esc(id)}">${esc(k.text)}</label>${tag}
      <button type="button" class="ic ed" aria-label="${esc(t.edit)}">✎</button>
      <button type="button" class="ic del" aria-label="${esc(t.del)}">×</button></li>`;
  }).join('');
  $('empty').hidden = !loaded || items.length > 0;
  if (focused && focused.startsWith('ck-')) $(focused)?.focus();
}

function renderUp() {
  const after = addDays(weekStart(today), 6);   // one-off dates after this week
  const ups = [...tasks].filter(([, k]) => k.date && k.date > after).sort((a, b) => a[1].date < b[1].date ? -1 : 1).slice(0, 30);
  $('up').innerHTML = ups.map(([id, k]) => `<li data-id="${esc(id)}"><span class="when">${esc(plain(wd(k.date)) + ' ' + shortDate(k.date))}</span><span class="txt">${esc(k.text)}</span><button type="button" class="ic del" aria-label="${esc(t.del)}">×</button></li>`).join('');
  $('upnone').hidden = !loaded || ups.length > 0;
}

function render() { renderDays(); renderHead(); renderList(); renderUp(); }

// ---------- the add bar's buttons keep one size, whatever the day AND whatever the language ----------
// Measures the longest label over English, Spanish and Korean, so switching language never resizes them.
function sizeSeg() {
  const ctx = document.createElement('canvas').getContext('2d');
  const fontOf = el => { const cs = getComputedStyle(el); return `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; };
  const widest = (el, texts) => { ctx.font = fontOf(el); return Math.max(...texts.map(s => ctx.measureText(s).width)); };
  const y = new Date().getFullYear();
  const dates = [];
  for (let m = 0; m < 12; m++) for (const day of [1, 9, 10, 25, 28, 30]) dates.push(new Date(y, m, day));
  const every = [], only = [], daily = [], add = [];
  for (const v of Object.values(L)) {
    for (const w of (v.wdPlain || v.wd)) every.push(v.every(w));
    for (const d of dates) only.push(v.only(d.toLocaleDateString(v.loc, { month: 'short', day: 'numeric' }).replace(/\.$/, '')));
    daily.push(v.daily);
    add.push(v.add);
  }
  // Every and Only share one width; Daily is short in every language, so it gets its own
  const both = Math.ceil(Math.max(widest($('every-l'), every), widest($('once-l'), only)) + 2) + 'px';
  $('every-l').style.minWidth = both;
  $('once-l').style.minWidth = both;
  $('daily-l').style.minWidth = Math.ceil(widest($('daily-l'), daily) + 2) + 'px';
  const go = $('add').querySelector('.go'), gs = getComputedStyle(go);
  go.style.minWidth = Math.ceil(widest(go, add) + parseFloat(gs.paddingLeft) + parseFloat(gs.paddingRight) + 2) + 'px';
}
addEventListener('resize', () => { clearTimeout(sizeSeg.t); sizeSeg.t = setTimeout(sizeSeg, 150); });   // phone ↔ wide screen use different font sizes

// ---------- language ----------
function applyLang() {
  document.documentElement.lang = lang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t[el.dataset.i18n];
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t[el.dataset.i18nAria]);
  $('new-text').placeholder = t.ph;
  $('qr').alt = t.qrAlt;
  $('lang-flag').innerHTML = t.flag;
  $('lang-code').textContent = t.code;
  $('lang-menu').innerHTML = Object.entries(L).map(([k, v]) =>
    `<li><button type="button" data-lang="${k}" lang="${k}" aria-current="${k === lang}"><span class="flag">${v.flag}</span>${v.name}<span class="mark" aria-hidden="true">${k === lang ? '✓' : ''}</span></button></li>`).join('');
  $('ws-sun-l').textContent = t.wd[0];
  $('ws-mon-l').textContent = t.wd[1];
  if (statusKey) status(statusKey);
  if (!col) { $('title').textContent = 'Haru'; $('sum').textContent = auth.currentUser ? t.loading : t.tagline; }
  else render();
  sizeSeg();
}
const openMenu = on => { $('lang-menu').hidden = !on; $('lang').setAttribute('aria-expanded', String(on)); };
$('lang').addEventListener('click', e => { e.stopPropagation(); openMenu($('lang-menu').hidden); });
$('lang-menu').addEventListener('click', e => {
  const b = e.target.closest('button[data-lang]');
  if (!b) return;
  lang = b.dataset.lang; t = L[lang];
  try { localStorage.setItem('haru-lang', lang); } catch {}
  openMenu(false);
  applyLang();
  $('lang').focus();
});
document.addEventListener('click', e => { if (!e.target.closest('.langbox')) openMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('lang-menu').hidden) { openMenu(false); $('lang').focus(); } });

// ---------- Haru's own calendar (the browser's date picker ignores the app's language) ----------
let calMonth = null;   // 'YYYY-MM-01' of the month on show
function renderCal() {
  const first = parse(calMonth);
  $('cal-title').textContent = cap(first.toLocaleDateString(t.loc, { year: 'numeric', month: 'long' }));
  let html = '';
  for (let i = 0; i < 7; i++) html += `<span class="wh" aria-hidden="true">${esc(plain((weekStartDay + i) % 7))}</span>`;
  const start = weekStart(calMonth);
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    const cls = [d.slice(0, 7) !== calMonth.slice(0, 7) && 'out', d === today && 'today', d === sel && 'sel', loaded && forDay(d).length && 'has'].filter(Boolean).join(' ');
    html += `<button type="button" data-d="${d}" class="${cls}" aria-label="${esc(longDate(d))}"${d === sel ? ' aria-current="date"' : ''}>${parse(d).getDate()}</button>`;
  }
  $('cal-grid').innerHTML = html;
}
function openCal(on) {
  const c = $('cal');
  if (on) {
    calMonth = sel.slice(0, 8) + '01';
    renderCal();
    c.hidden = false;
    c.style.left = '0px';
    const over = c.getBoundingClientRect().right - (innerWidth - 12);   // keep it on screen on small phones
    if (over > 0) c.style.left = -over + 'px';
    $('cal-grid').querySelector('.sel')?.focus();
  } else c.hidden = true;
  $('cal-btn').setAttribute('aria-expanded', String(on));
}
const moveMonth = n => { const d = parse(calMonth); d.setMonth(d.getMonth() + n); calMonth = ymd(d).slice(0, 8) + '01'; renderCal(); };
$('cal-btn').addEventListener('click', () => openCal($('cal').hidden));
$('cal-prev').addEventListener('click', () => moveMonth(-1));
$('cal-next').addEventListener('click', () => moveMonth(1));
$('cal-grid').addEventListener('click', e => {
  const b = e.target.closest('button[data-d]');
  if (!b) return;
  sel = b.dataset.d; openCal(false); render(); $('cal-btn').focus();
});
$('cal-today').addEventListener('click', () => { sel = today; openCal(false); render(); $('cal-btn').focus(); });
document.addEventListener('click', e => { if (!$('cal').hidden && !e.target.closest('.calbox')) openCal(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('cal').hidden) { openCal(false); $('cal-btn').focus(); } });

// ---------- actions ----------
const ref = id => doc(col, id);

$('list').addEventListener('change', e => {
  if (!e.target.classList.contains('ck') || !col) return;
  const li = e.target.closest('li'), id = li.dataset.id, k = tasks.get(id);
  if (!k) return;
  const day = li.dataset.late ? k.date : sel;
  const set = new Set(k.done || []);
  e.target.checked ? set.add(day) : set.delete(day);
  const patch = { done: [...set].sort().slice(-120) };
  if (k.date) patch.doneAt = e.target.checked ? today : null;
  tasks.set(id, { ...k, ...patch });
  render();
  updateDoc(ref(id), patch).catch(failed);
});

function remove(id) {
  const k = tasks.get(id);
  if (!k || !col) return;
  tasks.delete(id);
  render();
  deleteDoc(ref(id)).catch(failed);
  toast(t.deleted(k.text.slice(0, 40) + (k.text.length > 40 ? '…' : '')), () => {
    tasks.set(id, k); render();
    setDoc(ref(id), { ...k }).catch(failed);
  });
}

function startEdit(li) {
  const id = li.dataset.id, k = tasks.get(id);
  if (!k || !col) return;
  editing = id;
  const lab = li.querySelector('.txt');
  const inp = document.createElement('input');
  inp.className = 'edit'; inp.value = k.text; inp.maxLength = 300; inp.setAttribute('aria-label', t.editTask);
  lab.replaceWith(inp);
  inp.focus(); inp.select();
  let finished = false;
  const finish = save => {
    if (finished) return; finished = true;
    editing = null;
    const v = inp.value.trim();
    if (save && v && v !== k.text) {
      tasks.set(id, { ...tasks.get(id), text: v });
      updateDoc(ref(id), { text: v }).catch(failed);
    }
    render();
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
}

// ---------- reorder: drag a task's row (mouse or finger), or Alt + arrow keys ----------
// Each task keeps one number, `order`; a moved task gets the number halfway between its new neighbours,
// so only that one task is saved and the order is the same on every day it shows.
function saveOrder(li) {
  const lis = [...$('list').children];
  const i = lis.indexOf(li);
  const id = li.dataset.id, k = tasks.get(id);
  if (!k) return;
  const key = el => sortKey(tasks.get(el.dataset.id) || {});
  const prev = lis[i - 1], next = lis[i + 1];
  const order = prev && next ? (key(prev) + key(next)) / 2 : prev ? key(prev) + 1000 : next ? key(next) - 1000 : sortKey(k);
  if (order === sortKey(k)) return;
  tasks.set(id, { ...k, order });
  updateDoc(ref(id), { order }).catch(failed);
}
const mid = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };

// Grab a task anywhere on its row (not on the tick box, the tag or the ✎ × buttons).
// Mouse: drag starts once it moves a few pixels, so a plain click still ticks the task.
// Finger: press and hold ~0.35 s first; a quick swipe keeps scrolling the page as usual.
let press = null;          // a press that may still turn into a drag
let noClickUntil = 0;      // swallow the click a drop would otherwise fire (it would tick the task)
const HOLD_MS = 350, SLOP = 8;

function startDrag() {
  const { li, pid } = press;
  clearTimeout(press.timer);
  press = null;
  drag = { li, pid, moved: false };
  try { li.setPointerCapture(pid); } catch {}
  li.classList.add('dragging');
  document.body.classList.add('dragging');
  navigator.vibrate?.(12);
}
const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };

$('list').addEventListener('pointerdown', e => {
  if (!col || drag || e.button > 0 || !e.isPrimary) return;
  const li = e.target.closest('li');
  if (!li || e.target.closest('.ck, .ic, button.tag, .edit')) return;
  press = { li, pid: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' };
  if (press.touch) press.timer = setTimeout(startDrag, HOLD_MS);
});
$('list').addEventListener('pointermove', e => {
  if (press && e.pointerId === press.pid) {
    const far = Math.hypot(e.clientX - press.x, e.clientY - press.y) > (press.touch ? SLOP : 5);
    if (far) { if (press.touch) cancelPress(); else startDrag(); }   // finger moved early = scrolling
  }
  if (!drag || e.pointerId !== drag.pid) return;
  const li = drag.li, y = e.clientY;
  // swap places with a neighbour once the pointer passes its middle
  while (li.previousElementSibling && y < mid(li.previousElementSibling)) { li.previousElementSibling.before(li); drag.moved = true; }
  while (li.nextElementSibling && y > mid(li.nextElementSibling)) { li.nextElementSibling.after(li); drag.moved = true; }
  // long list: scroll the page when the finger nears the top or bottom edge
  if (y < 70) scrollBy(0, -14); else if (y > innerHeight - 70) scrollBy(0, 14);
});
const endDrag = e => {
  if (press && e.pointerId === press.pid) cancelPress();
  if (!drag || e.pointerId !== drag.pid) return;
  const { li, moved } = drag;
  li.classList.remove('dragging');
  document.body.classList.remove('dragging');
  drag = null;
  noClickUntil = Date.now() + 400;
  if (moved) saveOrder(li);
  render();
};
$('list').addEventListener('pointerup', endDrag);
$('list').addEventListener('pointercancel', endDrag);
// while dragging with a finger the page must not scroll; and a long press must not open the phone's menu
$('list').addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
$('list').addEventListener('contextmenu', e => { if (drag || press) e.preventDefault(); });
$('list').addEventListener('click', e => {
  if (Date.now() < noClickUntil) { e.preventDefault(); e.stopPropagation(); }
}, true);
// Keyboard: Alt + ↑ / ↓ on a task's tick box moves it
$('list').addEventListener('keydown', e => {
  const ck = e.target.closest('.ck');
  if (!ck || !col || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const li = ck.closest('li');
  const other = e.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
  if (!other) return;
  if (e.key === 'ArrowUp') other.before(li); else other.after(li);
  saveOrder(li);
  render();
});

// Every-day tag: tap "Daily" to finish it on the day on screen (it stays on that day and earlier, gone after);
// tap "Finished" on its last day to restart it
$('list').addEventListener('click', e => {
  const b = e.target.closest('.tag.daily');
  if (!b || !col) return;
  const id = b.closest('li').dataset.id, k = tasks.get(id);
  if (!k) return;
  const before = k.until || null;
  const setUntil = until => {
    tasks.set(id, { ...tasks.get(id), until });
    render();
    updateDoc(ref(id), { until }).catch(failed);
    $('list').querySelector(`li[data-id="${CSS.escape(id)}"] .tag.daily`)?.focus();
  };
  if (before === sel) { setUntil(null); return; }
  setUntil(sel);
  toast(t.stopped(shortDate(sel)), () => setUntil(before));
});

document.addEventListener('click', e => {
  const b = e.target.closest('.ic');
  if (!b) return;
  const li = b.closest('li');
  if (b.classList.contains('del')) remove(li.dataset.id);
  else if (b.classList.contains('ed')) startEdit(li);
});

$('days').addEventListener('click', e => {
  const b = e.target.closest('button[data-d]');
  if (!b) return;
  sel = b.dataset.d; render();
});

$('prev').addEventListener('click', () => { sel = addDays(sel, -7); render(); });
$('next').addEventListener('click', () => { sel = addDays(sel, 7); render(); });
$('go-today').addEventListener('click', () => { sel = today; render(); });
for (const id of ['ws-sun', 'ws-mon']) {
  $(id).addEventListener('change', e => {
    weekStartDay = Number(e.target.value);
    try { localStorage.setItem('haru-weekstart', String(weekStartDay)); } catch {}
    render();
  });
}

$('add').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('new-text').value.trim();
  if (!text || !col) return;
  const data = $('when-every').checked
    ? { text, repeat: wd(sel), date: null, done: [], created: Date.now() }
    : $('when-daily').checked
      ? { text, repeat: 'daily', date: null, start: sel, until: null, done: [], created: Date.now() }
      : { text, repeat: null, date: sel, done: [], created: Date.now() };
  const r = doc(col);
  tasks.set(r.id, data);
  $('new-text').value = '';
  render();
  setDoc(r, data).catch(failed);
});

let toastTimer, undoFn;
function toast(msg, undo) {
  $('toast-t').textContent = msg; undoFn = undo; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; undoFn = null; }, 7000);
}
$('undo').addEventListener('click', () => { $('toast').hidden = true; if (undoFn) undoFn(); undoFn = null; });

// ---------- sign in ----------
const provider = new GoogleAuthProvider();
$('google').addEventListener('click', async () => {
  $('signin-msg').textContent = '';
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
    } else if (e.code === 'auth/unauthorized-domain') {
      $('signin-msg').textContent = 'This address isn’t allowed yet: add it under Firebase → Authentication → Configuración → Dominios autorizados.';
    } else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      $('signin-msg').textContent = t.signinFail(e.code);
    }
  }
});
getRedirectResult(auth).catch(() => {});
$('signout').addEventListener('click', () => signOut(auth));

onAuthStateChanged(auth, user => {
  if (unsub) { unsub(); unsub = null; }
  tasks = new Map(); loaded = false; col = null;
  if (!user) {
    $('app').hidden = true; $('signin').hidden = false;
    $('title').textContent = 'Haru'; $('sum').textContent = t.tagline;
    return;
  }
  $('signin').hidden = true; $('app').hidden = false;
  for (const el of $('add').elements) el.disabled = true;
  status('loading');
  col = collection(fs, 'users', user.uid, 'tasks');
  render();
  sizeSeg();
  unsub = onSnapshot(col, { includeMetadataChanges: true }, snap => {
    tasks = new Map(snap.docs.map(d => [d.id, { ...d.data() }]));
    if (!loaded) { loaded = true; for (const el of $('add').elements) el.disabled = false; }
    status(snap.metadata.fromCache ? 'offline' : 'synced');
    render();
  }, err => {
    status(err.code === 'permission-denied' ? 'denied' : 'loadFail');
  });
});

applyLang();
document.fonts?.ready.then(sizeSeg);

// ---------- a new day starts: jump to it ----------
function tick() {
  const now = ymd(new Date());
  if (now === today) return;
  if (sel === today) sel = now;
  today = now;
  if (col) render();
}
setInterval(tick, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

// ---------- install as an app + work offline ----------
let installEvent = null;
const installButtons = [...document.querySelectorAll('.install')];
const showInstall = on => installButtons.forEach(b => { b.hidden = !on; });
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; showInstall(true); });
installButtons.forEach(b => b.addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null; showInstall(false);
}));
addEventListener('appinstalled', () => showInstall(false));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
