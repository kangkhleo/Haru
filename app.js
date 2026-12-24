// Haru: daily to-do list. Tasks live in Firestore under users/{uid}/tasks.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, runTransaction }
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

// ---------- end-to-end encryption ----------
// Every task is locked (AES-GCM) on the device before it is saved, so the database only ever holds
// scrambled text. The lock's key (the "data key") is random. It is saved in the database only wrapped
// (locked) twice: once with a key made from the person's Haru password, once with their recovery key.
// The password and the recovery key never leave the device, and are never stored anywhere.
// Each device keeps the unwrapped data key in IndexedDB as a non-extractable key: the page can use it,
// but can't read it out.
const te = new TextEncoder(), td = new TextDecoder();
const AES = { name: 'AES-GCM', length: 256 };
const PBKDF2_ITER = 600000;   // makes each password guess slow
const rand = n => crypto.getRandomValues(new Uint8Array(n));
const cat = (a, b) => { const u = new Uint8Array(a.length + b.length); u.set(a); u.set(b, a.length); return u; };
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function pwKey(pw, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', te.encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, AES, false, ['wrapKey', 'unwrapKey']);
}
async function rkKey(bytes, salt) {
  const base = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('haru-recovery') }, base, AES, false, ['wrapKey', 'unwrapKey']);
}
async function wrapDk(dk, kek, uid) {
  const iv = rand(12);
  const ct = await crypto.subtle.wrapKey('raw', dk, kek, { name: 'AES-GCM', iv, additionalData: te.encode(uid) });
  return b64(cat(iv, new Uint8Array(ct)));
}
// Fails (throws) when the password or recovery key is wrong: AES-GCM checks that the lock opened correctly
async function unwrapDk(s, kek, uid, extractable) {
  const u = unb64(s);
  return crypto.subtle.unwrapKey('raw', u.subarray(12), kek, { name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: te.encode(uid) },
    AES, extractable, ['encrypt', 'decrypt']);
}
const localKey = async dkx => crypto.subtle.importKey('raw', await crypto.subtle.exportKey('raw', dkx), AES, false, ['encrypt', 'decrypt']);

// A task ↔ its locked form "1.<base64>". The task's id is bound in, so locked tasks can't be swapped around.
async function lockTask(k, id, key) {
  const iv = rand(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(id) }, key, te.encode(JSON.stringify(k)));
  return '1.' + b64(cat(iv, new Uint8Array(ct)));
}
async function openTask(e, id, key) {
  if (!e.startsWith('1.')) throw new Error('unknown format');
  const u = unb64(e.slice(2));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: te.encode(id) }, key, u.subarray(12));
  return JSON.parse(td.decode(pt));
}

// Recovery key: 16 random bytes written as 26 letters/digits in groups of 4 (no I, L, O, U, so it's easy to copy by hand)
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function rkEncode(u8) {
  let out = '', val = 0, bits = 0;
  for (const b of u8) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
    val &= (1 << bits) - 1;
  }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out.match(/.{1,4}/g).join('-');
}
function rkDecode(s) {
  s = s.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== 26) return null;
  const out = []; let val = 0, bits = 0;
  for (const c of s) {
    const i = B32.indexOf(c);
    if (i < 0) return null;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; val &= (1 << bits) - 1; }
  }
  return new Uint8Array(out.slice(0, 16));
}

// This device's copy of the data key (IndexedDB can hold a CryptoKey without exposing its bytes)
const keyStore = (() => {
  let dbp;
  const open = () => dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('haru-keys', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const run = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const tx = db.transaction('keys', mode), q = fn(tx.objectStore('keys'));
    tx.oncomplete = () => res(q.result);
    tx.onerror = () => rej(tx.error);
  }));
  return {
    get: uid => run('readonly', s => s.get('dk:' + uid)),
    set: (uid, key) => run('readwrite', s => s.put(key, 'dk:' + uid)),
    del: uid => run('readwrite', s => s.delete('dk:' + uid)),
  };
})();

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
    synced: 'Synced and encrypted: only you can read this list.',
    offline: 'Offline: showing the copy on this device. Changes sync when you’re back online.',
    denied: 'This Google account isn’t invited to Haru yet. Ask the person who runs Haru to add it, or sign out and use another account.',
    lockSetupTitle: 'Lock your list',
    lockSetupText: 'Choose a Haru password. Your tasks are locked with it on your own device before they’re saved, so nobody else can read them, not even the person who runs Haru. You type it once on each device.',
    pw: 'Haru password', pw2: 'Type it again', pwShort: 'Use at least 8 characters.', pwMismatch: 'The two passwords are different.', next: 'Continue',
    rkTitle: 'Your recovery key',
    rkText: 'Save this key somewhere safe: a notes app, a photo or a piece of paper. If you forget your Haru password, it’s the only way back into your list. Nobody can reset it for you.',
    copy: 'Copy', copied: 'Copied', rkSaved: 'I saved my recovery key', openList: 'Open my list',
    unlockTitle: 'Unlock your list', unlockText: 'Enter your Haru password to open your list on this device.',
    unlock: 'Unlock', wrongPw: 'Wrong password. Try again.', forgot: 'Forgot it? Use your recovery key',
    recoverTitle: 'Use your recovery key', recoverText: 'Enter your recovery key and choose a new Haru password.',
    rk: 'Recovery key', newPw: 'New Haru password', recover: 'Unlock and save the new password',
    wrongRk: 'That recovery key doesn’t fit. Check it and try again.', backToPw: 'Back to password',
    working: 'Unlocking…', needOnline: 'Connect to the internet and try again.', signedAs: e => 'Signed in as ' + e,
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
    synced: 'Sincronizado y cifrado: solo tú puedes leer esta lista.',
    offline: 'Sin conexión: se muestra la copia de este dispositivo. Los cambios se sincronizan al volver a conectarse.',
    denied: 'Esta cuenta de Google todavía no tiene invitación a Haru. Pedir a quien administra Haru que la agregue, o cerrar sesión y usar otra cuenta.',
    lockSetupTitle: 'Proteger la lista',
    lockSetupText: 'Elegir una contraseña de Haru. Las tareas se cifran con ella en el propio dispositivo antes de guardarse, así nadie más puede leerlas, ni siquiera quien administra Haru. Se escribe una sola vez en cada dispositivo.',
    pw: 'Contraseña de Haru', pw2: 'Repetir la contraseña', pwShort: 'Usar al menos 8 caracteres.', pwMismatch: 'Las dos contraseñas no coinciden.', next: 'Continuar',
    rkTitle: 'Clave de recuperación',
    rkText: 'Guardar esta clave en un lugar seguro: una app de notas, una foto o un papel. Si se olvida la contraseña de Haru, es la única forma de volver a la lista. Nadie puede restablecerla.',
    copy: 'Copiar', copied: 'Copiada', rkSaved: 'Ya guardé la clave de recuperación', openList: 'Abrir mi lista',
    unlockTitle: 'Desbloquear la lista', unlockText: 'Escribir la contraseña de Haru para abrir la lista en este dispositivo.',
    unlock: 'Desbloquear', wrongPw: 'Contraseña incorrecta. Intentar de nuevo.', forgot: '¿Contraseña olvidada? Usar la clave de recuperación',
    recoverTitle: 'Usar la clave de recuperación', recoverText: 'Escribir la clave de recuperación y elegir una nueva contraseña de Haru.',
    rk: 'Clave de recuperación', newPw: 'Nueva contraseña de Haru', recover: 'Desbloquear y guardar la nueva contraseña',
    wrongRk: 'La clave de recuperación no coincide. Revisarla e intentar de nuevo.', backToPw: 'Volver a la contraseña',
    working: 'Desbloqueando…', needOnline: 'Conectarse a internet e intentar de nuevo.', signedAs: e => 'Sesión iniciada como ' + e,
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
    synced: '동기화·암호화됨: 이 목록은 나만 읽을 수 있어요.',
    offline: '오프라인: 이 기기에 저장된 목록을 보여 줘요. 다시 연결되면 동기화돼요.',
    denied: '이 Google 계정은 아직 Haru에 초대되지 않았어요. Haru 운영자에게 추가해 달라고 하거나, 로그아웃하고 다른 계정을 사용하세요.',
    lockSetupTitle: '목록 잠그기',
    lockSetupText: 'Haru 비밀번호를 정해 주세요. 할 일은 저장되기 전에 내 기기에서 이 비밀번호로 잠겨서, Haru 운영자를 포함해 아무도 읽을 수 없어요. 기기마다 한 번만 입력하면 돼요.',
    pw: 'Haru 비밀번호', pw2: '한 번 더 입력', pwShort: '8자 이상으로 정해 주세요.', pwMismatch: '두 비밀번호가 달라요.', next: '다음',
    rkTitle: '복구 키',
    rkText: '이 키를 메모 앱, 사진, 종이 등 안전한 곳에 보관하세요. Haru 비밀번호를 잊었을 때 목록을 되찾는 유일한 방법이에요. 아무도 대신 재설정해 줄 수 없어요.',
    copy: '복사', copied: '복사됨', rkSaved: '복구 키를 보관했어요', openList: '내 목록 열기',
    unlockTitle: '목록 잠금 해제', unlockText: '이 기기에서 목록을 열려면 Haru 비밀번호를 입력하세요.',
    unlock: '잠금 해제', wrongPw: '비밀번호가 맞지 않아요. 다시 입력해 주세요.', forgot: '비밀번호를 잊으셨나요? 복구 키 사용하기',
    recoverTitle: '복구 키 사용하기', recoverText: '복구 키를 입력하고 새 Haru 비밀번호를 정해 주세요.',
    rk: '복구 키', newPw: '새 Haru 비밀번호', recover: '잠금 해제하고 새 비밀번호 저장',
    wrongRk: '복구 키가 맞지 않아요. 확인하고 다시 입력해 주세요.', backToPw: '비밀번호로 돌아가기',
    working: '여는 중…', needOnline: '인터넷에 연결한 뒤 다시 시도해 주세요.', signedAs: e => '로그인 계정: ' + e,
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
let dk = null;              // this person's data key (unlocked on this device)
let pending = new Map();    // id → { k: task or null (deleted), e: its locked form once ready }: local changes not yet seen back
let opened = new Map();     // id → [locked form, task]: so unchanged tasks aren't unlocked again on every update
let phase = 'signin';       // signin | wait | lock | list
let waitKey = '';           // message on the lock screen's waiting line (e.g. not invited)
let lockUser = null;        // the signed-in Google account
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
  if (!col) {
    $('title').textContent = 'Haru';
    $('sum').textContent = phase === 'wait' && !waitKey ? t.loading : t.tagline;
    $('lk-wait').textContent = waitKey ? t[waitKey] : t.loading;
    $('lk-who').textContent = lockUser?.email ? t.signedAs(lockUser.email) : '';
  }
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

// ---------- saving: every change is locked on the device first ----------
// Writes go out in the order they were made (each needs a moment to be locked first).
let writeQ = Promise.resolve();
function put(id, k) {
  const c = col, key = dk, p = { k };
  pending.set(id, p);
  writeQ = writeQ.then(async () => {
    if (col !== c) return;
    try {
      p.e = await lockTask(k, id, key);
      setDoc(doc(c, id), { e: p.e }).catch(err => { if (pending.get(id) === p) pending.delete(id); failed(err); });
    } catch (err) { if (pending.get(id) === p) pending.delete(id); failed(err); }
  });
}
function del(id) {
  const c = col, p = { k: null };
  pending.set(id, p);
  writeQ = writeQ.then(() => {
    if (col !== c) return;
    deleteDoc(doc(c, id)).catch(err => { if (pending.get(id) === p) pending.delete(id); failed(err); });
  });
}

// ---------- actions ----------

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
  put(id, tasks.get(id));
});

function remove(id) {
  const k = tasks.get(id);
  if (!k || !col) return;
  tasks.delete(id);
  render();
  del(id);
  toast(t.deleted(k.text.slice(0, 40) + (k.text.length > 40 ? '…' : '')), () => {
    tasks.set(id, k); render();
    put(id, k);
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
      put(id, tasks.get(id));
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
  put(id, tasks.get(id));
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
    put(id, tasks.get(id));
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
  const id = doc(col).id;   // a new random id
  tasks.set(id, data);
  $('new-text').value = '';
  render();
  put(id, data);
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
// Signing out also makes this device forget the key: next time the Haru password is needed again
const leave = async () => {
  const u = auth.currentUser;
  if (u) { try { await keyStore.del(u.uid); } catch {} }
  signOut(auth);
};
$('signout').addEventListener('click', leave);
$('lock-out').addEventListener('click', leave);

// ---------- the lock screen: set up a Haru password, or unlock on a new device ----------
// The "vault" (users/{uid}) holds only: a random salt, and the data key wrapped by the password and by the recovery key.
const vaultRef = uid => doc(fs, 'users', uid);
let vault = null, setupPw = null, setupRk = null;
function showLock(form, msgKey) {
  phase = form === 'wait' ? 'wait' : 'lock';
  waitKey = msgKey || '';
  $('signin').hidden = true; $('app').hidden = true; $('lock').hidden = false;
  for (const f of ['setup', 'rk', 'unlock', 'recover']) $('lk-' + f).hidden = f !== form;
  $('lk-wait').hidden = form !== 'wait';
  $('lk-wait').textContent = msgKey ? t[msgKey] : t.loading;
  $('lk-who').textContent = lockUser?.email ? t.signedAs(lockUser.email) : '';
  for (const el of document.querySelectorAll('#lock .lkmsg')) el.textContent = '';
  for (const el of document.querySelectorAll('.vh-user')) el.value = lockUser?.email || '';
  $('title').textContent = 'Haru'; $('sum').textContent = form === 'wait' && !msgKey ? t.loading : t.tagline;
  $('lk-' + form)?.querySelector('input:not(.vh-user)')?.focus();
}
const lockMsg = (form, key) => { $('lk-' + form).querySelector('.lkmsg').textContent = key ? t[key] : ''; };
const busy = (form, on) => { for (const el of $('lk-' + form).elements) el.disabled = on; };
const checkPw = (form, a, b) => {
  if (a.length < 8) { lockMsg(form, 'pwShort'); return false; }
  if (a !== b) { lockMsg(form, 'pwMismatch'); return false; }
  return true;
};
const remember = async (uid, key) => { try { await keyStore.set(uid, key); } catch {} };   // private windows may refuse: then ask again next time

// 1) First time: choose a password → see the recovery key → "Open my list" saves the vault
$('lk-setup').addEventListener('submit', e => {
  e.preventDefault();
  const a = $('sp1').value.trim(), b = $('sp2').value.trim();
  if (!checkPw('setup', a, b)) return;
  setupPw = a;
  setupRk = rand(16);
  $('rk-code').textContent = rkEncode(setupRk);
  $('rk-ok').checked = false; $('rk-go').disabled = true;
  $('rk-copy').textContent = t.copy;
  showLock('rk');
  $('rk-copy').focus();
});
$('rk-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('rk-code').textContent); $('rk-copy').textContent = t.copied; } catch {}
});
$('rk-ok').addEventListener('change', e => { $('rk-go').disabled = !e.target.checked; });
$('lk-rk').addEventListener('submit', async e => {
  e.preventDefault();
  const user = lockUser;
  if (!user || !setupPw || !$('rk-ok').checked) return;
  busy('rk', true); lockMsg('rk', 'working');
  try {
    const salt = rand(16);
    const dkx = await crypto.subtle.generateKey(AES, true, ['encrypt', 'decrypt']);
    const v = {
      v: 1, salt: b64(salt), iter: PBKDF2_ITER,
      pw: await wrapDk(dkx, await pwKey(setupPw, salt, PBKDF2_ITER), user.uid),
      rk: await wrapDk(dkx, await rkKey(setupRk, salt), user.uid),
    };
    // Only one device may create the vault: if another one just did, unlock with that one instead
    await runTransaction(fs, async tx => {
      const s = await tx.get(vaultRef(user.uid));
      if (s.exists()) throw Object.assign(new Error('exists'), { code: 'exists' });
      tx.set(vaultRef(user.uid), v);
    });
    const key = await localKey(dkx);
    setupPw = setupRk = null;
    await remember(user.uid, key);
    if (lockUser === user) openList(user, key);
  } catch (err) {
    busy('rk', false);
    if (err.code === 'exists') { vault = (await getDoc(vaultRef(user.uid))).data(); showLock('unlock'); return; }
    lockMsg('rk', err.code === 'permission-denied' ? 'denied' : 'needOnline');
  }
});

// 2) A new device: type the Haru password
$('lk-unlock').addEventListener('submit', async e => {
  e.preventDefault();
  const user = lockUser, pw = $('up1').value.trim();
  if (!user || !vault || !pw) return;
  busy('unlock', true); lockMsg('unlock', 'working');
  let key;
  try {
    key = await unwrapDk(vault.pw, await pwKey(pw, unb64(vault.salt), vault.iter), user.uid, false);
  } catch {
    busy('unlock', false); lockMsg('unlock', 'wrongPw');
    $('up1').select();
    return;
  }
  await remember(user.uid, key);
  busy('unlock', false);
  if (lockUser === user) openList(user, key);
});

// 3) Forgot the password: the recovery key opens the list and sets a new password
$('to-recover').addEventListener('click', () => showLock('recover'));
$('to-unlock').addEventListener('click', () => showLock('unlock'));
$('lk-recover').addEventListener('submit', async e => {
  e.preventDefault();
  const user = lockUser;
  if (!user || !vault) return;
  const bytes = rkDecode($('rk-in').value);
  if (!bytes) { lockMsg('recover', 'wrongRk'); return; }
  const a = $('rp1').value.trim(), b = $('rp2').value.trim();
  if (!checkPw('recover', a, b)) return;
  busy('recover', true); lockMsg('recover', 'working');
  const salt = unb64(vault.salt);
  let dkx;
  try { dkx = await unwrapDk(vault.rk, await rkKey(bytes, salt), user.uid, true); }
  catch { busy('recover', false); lockMsg('recover', 'wrongRk'); return; }
  try {
    const pw = await wrapDk(dkx, await pwKey(a, salt, vault.iter), user.uid);
    updateDoc(vaultRef(user.uid), { pw }).catch(failed);   // saved when online; this device is unlocked already
    const key = await localKey(dkx);
    await remember(user.uid, key);
    busy('recover', false);
    if (lockUser === user) openList(user, key);
  } catch { busy('recover', false); lockMsg('recover', 'needOnline'); }
});

// ---------- open the list: listen to the locked tasks and unlock them on the device ----------
function openList(user, key) {
  dk = key; phase = 'list';
  $('lock').hidden = true; $('signin').hidden = true; $('app').hidden = false;
  for (const el of $('add').elements) el.disabled = true;
  status('loading');
  col = collection(fs, 'users', user.uid, 'tasks');
  render();
  sizeSeg();
  const c = col, migrated = new Set();
  let seq = 0;
  unsub = onSnapshot(col, { includeMetadataChanges: true }, async snap => {
    const mine = ++seq;
    const next = new Map(), seen = new Map(), cache = new Map();
    await Promise.all(snap.docs.map(async d => {
      const x = d.data();
      if (typeof x.e === 'string') {
        seen.set(d.id, x.e);
        const hit = opened.get(d.id);
        try {
          const k = hit && hit[0] === x.e ? hit[1] : await openTask(x.e, d.id, key);
          cache.set(d.id, [x.e, k]); next.set(d.id, k);
        } catch {}   // can't be unlocked with this key: leave it out
      } else if (typeof x.text === 'string') {
        // A task saved before encryption existed: show it, and lock it now
        next.set(d.id, x);
        if (!migrated.has(d.id)) { migrated.add(d.id); put(d.id, x); }
      }
    }));
    if (mine !== seq || col !== c) return;   // a newer update already arrived
    opened = cache;
    // Local changes still on their way keep showing until the database has them
    for (const [id, p] of pending) {
      const done = p.k === null ? !seen.has(id) : p.e && seen.get(id) === p.e;
      if (done) pending.delete(id);
      else if (p.k === null) next.delete(id);
      else next.set(id, p.k);
    }
    tasks = next;
    if (!loaded) { loaded = true; for (const el of $('add').elements) el.disabled = false; }
    status(snap.metadata.fromCache ? 'offline' : 'synced');
    render();
  }, err => {
    status(err.code === 'permission-denied' ? 'denied' : 'loadFail');
  });
}

let authSeq = 0;
onAuthStateChanged(auth, async user => {
  const mine = ++authSeq;
  if (unsub) { unsub(); unsub = null; }
  tasks = new Map(); loaded = false; col = null; dk = null;
  pending = new Map(); opened = new Map(); vault = null; setupPw = setupRk = null;
  lockUser = user;
  for (const f of ['sp1', 'sp2', 'up1', 'rk-in', 'rp1', 'rp2']) $(f).value = '';
  if (!user) {
    phase = 'signin';
    $('app').hidden = true; $('lock').hidden = true; $('signin').hidden = false;
    $('title').textContent = 'Haru'; $('sum').textContent = t.tagline;
    return;
  }
  // This device already unlocked it before: open straight away (works offline too)
  let key = null;
  try { key = await keyStore.get(user.uid); } catch {}
  if (mine !== authSeq) return;
  if (key) { openList(user, key); return; }
  showLock('wait');
  try {
    const s = await getDoc(vaultRef(user.uid));
    if (mine !== authSeq) return;
    vault = s.exists() ? s.data() : null;
    showLock(vault ? 'unlock' : 'setup');
  } catch (err) {
    if (mine !== authSeq) return;
    showLock('wait', err.code === 'permission-denied' ? 'denied' : 'needOnline');
  }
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
