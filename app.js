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
const fmt = (s, o) => parse(s).toLocaleDateString('en-US', o);
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let today = ymd(new Date());
let sel = today;
let tasks = new Map();
let loaded = false;
let col = null, unsub = null;
let editing = null;

const status = msg => { $('status').textContent = msg; };
const failed = () => status('Couldn’t save that change. Check your connection and try again.');

// ---------- what shows on a day ----------
function forDay(d) {
  const out = [];
  for (const [id, t] of tasks) {
    if (t.date === d || (!t.date && t.repeat === wd(d))) out.push([id, t]);
  }
  if (d === today) {
    // One-time tasks not done yet roll over to today, however old (ticked today: stay, shown done)
    for (const [id, t] of tasks) {
      if (t.date && t.date < today && (!(t.done || []).includes(t.date) || t.doneAt === today)) out.push([id, t, true]);
    }
  }
  return out.sort((a, b) => (b[2] ? 1 : 0) - (a[2] ? 1 : 0) || (a[1].created || 0) - (b[1].created || 0));
}
const isDone = (t, d, late) => (t.done || []).includes(late ? t.date : d);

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
    const label = fmt(d, { weekday: 'long', month: 'long', day: 'numeric' }) + (isToday ? ', today' : '') + ', ' + (n ? n + (n > 1 ? ' tasks' : ' task') : 'nothing planned');
    html += `<button type="button" data-d="${d}" class="${isToday ? 'today' : ''}" aria-pressed="${d === sel}" aria-label="${esc(label)}"><span>${fmt(d, { weekday: 'short' })}</span><b>${parse(d).getDate()}</b><i>${n ? n + `<span class="w"> task${n > 1 ? 's' : ''}</span>` : ''}</i></button>`;
  }
  $('days').innerHTML = html;
  const end = addDays(start, 6);
  $('range').textContent = fmt(start, { month: 'short', day: 'numeric' }) + ' – ' + fmt(end, { month: 'short', day: 'numeric' });
  $('go-today').hidden = today >= start && today <= end;
  $('pick').value = sel;
  $('ws-sun').checked = weekStartDay === 0;
  $('ws-mon').checked = weekStartDay === 1;
}

function renderHead() {
  const items = forDay(sel);
  const done = items.filter(([, t, late]) => isDone(t, sel, late)).length;
  $('title').textContent = fmt(sel, { weekday: 'long', month: 'long', day: 'numeric' });
  const prefix = sel === today ? 'Today · ' : '';
  $('sum').textContent = !loaded ? 'Loading your list…'
    : items.length === 0 ? prefix + 'Nothing planned'
    : prefix + (items.length - done) + ' to do' + (done ? ', ' + done + ' done' : '');
  $('every-l').textContent = 'Every ' + DAYS[wd(sel)].slice(0, 3);
  $('once-l').textContent = 'Only ' + fmt(sel, { month: 'short', day: 'numeric' });
}

function renderList() {
  if (editing) return;
  const focused = document.activeElement?.id;
  const items = forDay(sel);
  $('list').innerHTML = items.map(([id, t, late]) => {
    const done = isDone(t, sel, late);
    const tag = late ? `<span class="tag late">From ${esc(fmt(t.date, { month: 'short', day: 'numeric' }))}</span>`
      : t.date ? '' : `<span class="tag">Every ${DAYS[t.repeat].slice(0, 3)}</span>`;
    return `<li data-id="${esc(id)}" data-late="${late ? 1 : ''}" class="${done ? 'done' : ''}">
      <input type="checkbox" class="ck" id="ck-${esc(id)}" ${done ? 'checked' : ''} aria-label="Done">
      <label class="txt" for="ck-${esc(id)}">${esc(t.text)}</label>${tag}
      <button type="button" class="ic ed" aria-label="Edit">✎</button>
      <button type="button" class="ic del" aria-label="Delete">×</button></li>`;
  }).join('');
  $('empty').hidden = !loaded || items.length > 0;
  if (focused && focused.startsWith('ck-')) $(focused)?.focus();
}

function renderUp() {
  const after = addDays(weekStart(today), 6);   // one-off dates after this week
  const ups = [...tasks].filter(([, t]) => t.date && t.date > after).sort((a, b) => a[1].date < b[1].date ? -1 : 1).slice(0, 30);
  $('up').innerHTML = ups.map(([id, t]) => `<li data-id="${esc(id)}"><span class="when">${esc(fmt(t.date, { weekday: 'short', month: 'short', day: 'numeric' }))}</span><span class="txt">${esc(t.text)}</span><button type="button" class="ic del" aria-label="Delete">×</button></li>`).join('');
  $('upnone').hidden = !loaded || ups.length > 0;
}

function render() { renderDays(); renderHead(); renderList(); renderUp(); }

// ---------- actions ----------
const ref = id => doc(col, id);

$('list').addEventListener('change', e => {
  if (!e.target.classList.contains('ck') || !col) return;
  const li = e.target.closest('li'), id = li.dataset.id, t = tasks.get(id);
  if (!t) return;
  const day = li.dataset.late ? t.date : sel;
  const set = new Set(t.done || []);
  e.target.checked ? set.add(day) : set.delete(day);
  const patch = { done: [...set].sort().slice(-120) };
  if (t.date) patch.doneAt = e.target.checked ? today : null;
  tasks.set(id, { ...t, ...patch });
  render();
  updateDoc(ref(id), patch).catch(failed);
});

function remove(id) {
  const t = tasks.get(id);
  if (!t || !col) return;
  tasks.delete(id);
  render();
  deleteDoc(ref(id)).catch(failed);
  toast('Deleted “' + t.text.slice(0, 40) + (t.text.length > 40 ? '…' : '') + '”', () => {
    tasks.set(id, t); render();
    setDoc(ref(id), { ...t }).catch(failed);
  });
}

function startEdit(li) {
  const id = li.dataset.id, t = tasks.get(id);
  if (!t || !col) return;
  editing = id;
  const lab = li.querySelector('.txt');
  const inp = document.createElement('input');
  inp.className = 'edit'; inp.value = t.text; inp.maxLength = 300; inp.setAttribute('aria-label', 'Edit task');
  lab.replaceWith(inp);
  inp.focus(); inp.select();
  let finished = false;
  const finish = save => {
    if (finished) return; finished = true;
    editing = null;
    const v = inp.value.trim();
    if (save && v && v !== t.text) {
      tasks.set(id, { ...tasks.get(id), text: v });
      updateDoc(ref(id), { text: v }).catch(failed);
    }
    render();
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
}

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
$('pick').addEventListener('change', e => { if (e.target.value) { sel = e.target.value; render(); } });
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
      $('signin-msg').textContent = 'Sign-in didn’t work (' + e.code + '). Try again.';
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
    $('title').textContent = 'Haru'; $('sum').textContent = 'My day, one list.';
    return;
  }
  $('signin').hidden = true; $('app').hidden = false;
  for (const el of $('add').elements) el.disabled = true;
  status('Loading your list…');
  col = collection(fs, 'users', user.uid, 'tasks');
  render();
  unsub = onSnapshot(col, { includeMetadataChanges: true }, snap => {
    tasks = new Map(snap.docs.map(d => [d.id, { ...d.data() }]));
    if (!loaded) { loaded = true; for (const el of $('add').elements) el.disabled = false; }
    status(snap.metadata.fromCache
      ? 'Offline: showing the copy on this device. Changes sync when you’re back online.'
      : 'Synced: the same list on all your devices.');
    render();
  }, err => {
    status(err.code === 'permission-denied'
      ? 'This Google account can’t open this list. Sign out and use your own account.'
      : 'Your list can’t be loaded right now. Try again later.');
  });
});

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
