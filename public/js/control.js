import {$, $$, byId, clamp, clockText, copy, Doc, esc, getSession, hexColor, onConnection, overlayUrl, parseClock, readImage,
  PHOTO_X, PHOTO_Y, photoPosition, readable, remaining, running, serverNow, setText, shade, signOut, toast, uid, validImage, download, getDoc, LOCAL} from './common.js';
import {freshGame} from './defaults.js';
import {LEAGUES} from './ticker-layer.js';
import {boxScore, compareRows, score as statsScore, statLine} from './stats-engine.js';
import {playerBase, playerGraphics, teamGraphics} from './stat-graphics.js';
import {initTeamBuilder} from './team-builder.js';
import {createStatEntry} from './stat-entry.js';
import {boxCsv, renderBoxScore, renderPlays} from './box-view.js';
import {defaultStats} from './defaults.js';
import {ENCODINGS, FIELDS, SerialReader, decodeRaw, interpret, parseHex} from './serial.js';
import {applyFeed, roleOf} from './feed.js';
import {TEXT_FIELDS, createScoreSightIn, createTextOut, defaultTextSettings} from './obs-text.js';
import {coverAt, fullUp, newTransition} from './transitions.js';
import {LOWER_KINDS} from './full-layer.js';
import {linkRosters, playsSport, rosterFor, savedTeamFor, sortTeams, teamLabel, teamTag} from './teams.js';
import {CLOCK_LABEL, FULL_KINDS, LINEUP_MAX, autoKicker, defaultFullDrafts, finalFull, halftimeFull, keysFull, leadersFull, lineupFull, matchupFull, statsFull, upNextFull} from './fullscreens.js';
import {GENERAL_EVENTS, INPUT_EVENTS, ObsLink} from './obs.js';
import {createSender} from './obs-bridge.js';
import {cleanBreaks, createBreaks, findMedia, timeLeft} from './commercials.js';
import {exportAll, importAll} from './local-store.js';
import {notePlays, snapshot as playSnapshot, swapPlays} from './plays.js';

// ── Documents ───────────────────────────────────────────────────────────────
const liveDoc = new Doc('live', {onChange: () => { render(); publishObs(); }, interval: 800});
const tickerDoc = new Doc('ticker', {onChange: () => { renderTicker(); publishObs(); }, interval: LOCAL ? 1000 : 5000});
const libraryDoc = new Doc('library', {onChange: () => renderLibrary(), interval: 6000});
const gamesDoc = new Doc('games', {onChange: () => { renderLineup(); renderFullTab(); }, interval: 3000});
const draftsDoc = new Doc('drafts', {onChange: () => applyShared(), interval: 2500});
const statsDoc = new Doc('stats', {onChange: () => { renderStatsLinks(); renderStatGraphics(); renderFullTab(); renderGame(); renderBoxTab(); if (liveDoc.ready) renderTeamEditors(); }, interval: 1500});
const L = () => liveDoc.doc;
const G = () => L().games[L().sport];
let overlayKey = '';
let feedKey = '';
let fanKey = '';

const fail = error => toast(error.message || String(error), 'error');
// A change that returns this isn't something that happened in the game (sides
// swapped, another game loaded).
const NO_PLAYS = 'no plays';
// Every change also writes the basketball play-by-play (score, fouls, timeouts,
// period) for the gamecast.
function change(fn, message) {
  return liveDoc.commit(d => { const before = playSnapshot(d); const result = fn(d); if (result !== false && result !== NO_PLAYS) notePlays(before, d, serverNow()); return result; }).then(ok => { if (ok && message) toast(message); return ok; }).catch(error => { fail(error); return false; });
}
const changeGame = fn => change(d => fn(d.games[d.sport], d));
const local = {
  get: (key, fallback) => { try { const v = localStorage.getItem('studio.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set: (key, value) => { try { localStorage.setItem('studio.' + key, JSON.stringify(value)); } catch {} },
};

// ── Shared setups ───────────────────────────────────────────────────────────
// Setups that follow you between devices: full-screen drafts (titles, lineup
// picks, keys), the lower third draft, stat graphic settings and the
// commercials list. They live in the 'drafts' doc on the server (or this
// computer's storage in OBS mode); a copy is kept here so the page opens with
// the last values before the server answers. Things that belong to one device
// (OBS address, which tab is open, ScoreSight prefix) stay in `local`.
const SHARED = ['lower', 'gSeconds', 'full', 'fsSize', 'fsWipe', 'sgPlayer', 'sgPlace', 'sgSeconds', 'breaks'];
const LEGACY = {lower: 'draft', full: 'fsDrafts'};
const shared = {
  get(name, fallback) {
    const cached = local.get('shared.' + name, undefined);
    if (cached !== undefined) return cached;
    return local.get(LEGACY[name] || name, fallback);
  },
  set(name, value) {
    local.set('shared.' + name, value);
    sharedPending[name] = JSON.parse(JSON.stringify(value ?? null));
    clearTimeout(sharedTimer);
    sharedTimer = setTimeout(flushShared, 400);
  },
};
var sharedPending = {};
var sharedTimer = 0;
var sharedSeen = {};
function flushShared() {
  const batch = sharedPending;
  sharedPending = {};
  if (!Object.keys(batch).length) return;
  for (const [name, value] of Object.entries(batch)) sharedSeen[name] = JSON.stringify(value);
  draftsDoc.commit(d => { d.schema = 1; Object.assign(d, batch); }).catch(error => {
    // Keep the change and try again with the next edit (or in a few seconds).
    sharedPending = {...batch, ...sharedPending};
    clearTimeout(sharedTimer);
    sharedTimer = setTimeout(flushShared, 4000);
    console.warn('Saving shared setups failed', error);
  });
}
// Another device changed a setup: take it in, unless you're typing in a field
// right now (then it waits until you click out, so your typing isn't replaced).
var sharedDeferred = false;
function applyShared() {
  if (!draftsDoc.ready || !sharedReady) return;
  const active = document.activeElement;
  if (active && active.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select') && !active.closest('#simple')) {
    sharedDeferred = true;
    return;
  }
  sharedDeferred = false;
  const doc = draftsDoc.doc || {};
  const changed = new Set();
  for (const name of SHARED) {
    if (!(name in doc) || name in sharedPending) continue;
    const text = JSON.stringify(doc[name]);
    if (sharedSeen[name] === text) continue;
    sharedSeen[name] = text;
    local.set('shared.' + name, doc[name]);
    changed.add(name);
  }
  if (changed.size) takeShared(changed, doc);
}
document.addEventListener('focusout', () => setTimeout(() => { if (sharedDeferred) applyShared(); }, 50));
var sharedReady = false;
// First load on this device: anything the server doesn't have yet comes from
// here (that's how setups made before sharing existed get carried over).
function startShared() {
  sharedReady = true;
  const doc = draftsDoc.doc || {};
  for (const name of SHARED) {
    if (name in doc) continue;
    const mine = local.get('shared.' + name, undefined) ?? local.get(LEGACY[name] || name, undefined);
    if (mine !== undefined && mine !== null) shared.set(name, mine);
  }
  applyShared();
}

function confirmBox(title, text, ok = 'OK') {
  const dialog = byId('confirmDialog');
  setText('confirmTitle', title);
  setText('confirmText', text);
  setText('confirmOk', ok);
  dialog.showModal();
  return new Promise(resolve => { dialog.onclose = () => resolve(dialog.returnValue === 'ok'); });
}
async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); toast(`${label} copied`); }
  catch { window.prompt('Copy this:', text); }
}
function options(select, entries, value) {
  const signature = JSON.stringify(entries);
  if (select.dataset.options !== signature) {
    select.replaceChildren(...entries.map(([id, label]) => new Option(label, id)));
    select.dataset.options = signature;
  }
  if (value !== undefined && document.activeElement !== select) select.value = String(value);
}
// A row of buttons that works like a dropdown: one press sets the value, and
// the current value stays lit. Rebuilt only when the choices change.
function buttons(group, entries, value, pick) {
  const signature = JSON.stringify(entries);
  if (group.dataset.options !== signature) {
    group.innerHTML = entries.map(([id, label]) => `<button type="button" data-value="${esc(String(id))}">${esc(label)}</button>`).join('');
    group.dataset.options = signature;
  }
  $$('button', group).forEach(b => {
    b.onclick = () => pick(b.dataset.value);
    b.setAttribute('aria-pressed', b.dataset.value === String(value));
  });
}
const sideOptions = () => [[-1, 'Studio accent'], [0, L().teams[0].name], [1, L().teams[1].name]];

// ── Tabs ────────────────────────────────────────────────────────────────────
const TABS = ['live', 'stats', 'statgfx', 'graphics', 'full', 'ticker', 'teams', 'builder', 'style', 'scoreboard', 'fans'];
const WIDE_TABS = ['stats', 'builder'];
let builder = null; // Team builder, set up at startup // these use the full width (no program monitor column)
// Tabs are grouped: Live · Stats · Graphics · Setup. Each group remembers the
// page you were last on.
const GROUPS = {live: ['live'], stats: ['stats', 'statgfx'], graphics: ['graphics', 'full', 'ticker'], setup: ['teams', 'builder', 'style', 'scoreboard', 'fans']};
const groupOf = tab => Object.keys(GROUPS).find(g => GROUPS[g].includes(tab)) || 'live';
function setTab(tab) {
  if (!TABS.includes(tab)) tab = 'live';
  const group = groupOf(tab);
  local.set('tab.' + group, tab);
  $$('nav.groups [data-group]').forEach(b => { if (b.dataset.group === group) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  byId('subtabs').hidden = group === 'live';
  $$('#subtabs [data-tab]').forEach(b => { b.hidden = b.dataset.in !== group; });
  $$('nav.tabs [data-tab]').forEach(b => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  TABS.forEach(name => { byId('tab-' + name).hidden = name !== tab; });
  document.body.classList.toggle('wideTab', WIDE_TABS.includes(tab));
  document.body.classList.toggle('liveTab', tab === 'live'); // program monitor moves to a strip on top
  local.set('tab', tab);
  if (tab === 'stats') renderBoxTab();
  if (tab === 'builder') builder?.show();
  if (tab === 'statgfx') renderStatGraphics(true);
  if (tab === 'full') renderFullTab(true);
  if (typeof layoutDesk === 'function' && deskReady) layoutDesk();
}
$$('nav.tabs [data-tab]').forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
$$('nav.groups [data-group]').forEach(b => {
  b.onclick = () => { const g = b.dataset.group; const last = local.get('tab.' + g, GROUPS[g][0]); setTab(GROUPS[g].includes(last) ? last : GROUPS[g][0]); };
});

// Live: score with the big buttons, or with the stat keeper (players and
// plays; the score comes from the stats). Saved on this computer.
let scoringMode = local.get('scoringMode', 'stats') === 'buttons' ? 'buttons' : 'stats';
function renderScoringMode() {
  document.body.classList.toggle('scoreButtons', scoringMode === 'buttons');
  document.body.classList.toggle('scoreStats', scoringMode === 'stats');
  $$('#scoringMode [data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === scoringMode)));
  if (deskReady) layoutDesk();
}
byId('scoringMode').onclick = event => {
  const mode = event.target.closest('[data-mode]')?.dataset.mode;
  if (!mode) return;
  scoringMode = mode;
  local.set('scoringMode', mode);
  renderScoringMode();
};
renderScoringMode();

// Program monitor: a small floating window you can show or hide.
function setPreview(on) {
  document.body.classList.toggle('showPreview', on);
  byId('previewToggle').setAttribute('aria-pressed', String(on));
  local.set('preview', on);
}
byId('previewToggle').onclick = () => setPreview(!document.body.classList.contains('showPreview'));
byId('previewClose').onclick = () => setPreview(false);
setPreview(local.get('preview', false));

// Tools and Shortcuts menus close when you click elsewhere or pick something.
document.addEventListener('click', event => {
  $$('details.menu[open]').forEach(menu => {
    if (!menu.contains(event.target) || (event.target.closest('.menuList a, .menuList button'))) menu.open = false;
  });
});



// ── Live tab ────────────────────────────────────────────────────────────────
const PERIODS = {
  football: ['PREGAME', '1st', '2nd', 'HALF', '3rd', '4th', 'OT', '2OT', '3OT', '4OT', 'FINAL'],
  basketball: ['PREGAME', '1st', '2nd', 'HALF', '3rd', '4th', 'OT', '2OT', '3OT', 'FINAL'],
};
const STATUSES = {football: ['TIMEOUT', 'HALFTIME', 'FLAG'], basketball: ['TIMEOUT', 'HALFTIME']};
const QUICK_BANNERS = {
  football: ['TOUCHDOWN {TEAM}', 'FIELD GOAL {TEAM}', 'SAFETY', 'INTERCEPTION', 'FUMBLE', 'FIRST DOWN', '2-PT GOOD', 'TIMEOUT {TEAM}'],
  basketball: ['3-POINTER', 'AND ONE', 'BUZZER BEATER', 'TIMEOUT {TEAM}', '{TEAM} IN THE BONUS', 'TECHNICAL FOUL'],
};
let builtSport = '';

function counter(i, key, label, max) {
  return `<div class="counter"><span>${label}</span><div>${key === 'fouls' ? `<span class="bonusTag" id="bonus${i}" hidden>BONUS</span>` : ''}<button type="button" data-counter="${key}" data-step="-1" data-max="${max}" aria-label="Minus ${label}">−</button><output id="${key}${i}"></output><button type="button" data-counter="${key}" data-step="1" data-max="${max}" aria-label="Plus ${label}">+</button></div></div>`;
}

function buildLive(sport) {
  builtSport = sport;
  document.body.classList.toggle('football', sport === 'football');
  document.body.classList.toggle('basketball', sport === 'basketball');
  const pointSet = sport === 'football' ? [6, 3, 2, 1, -1] : [3, 2, 1, -1, -2];
  [0, 1].forEach(i => { byId('teamCardSlot' + i).innerHTML = `
    <section class="card teamCard" id="teamCard${i}">
      <div class="between"><h3 id="teamName${i}"></h3><span class="muted">${i === 0 ? 'LEFT' : 'RIGHT'}</span></div>
      <div class="scoreLine"><output class="readout" id="score${i}"></output>
        <form class="inline scoreSet"><input type="number" min="0" max="299" placeholder="Set" aria-label="Set score" required><button>Set</button></form></div>
      <div class="pointButtons">${pointSet.map(p => `<button type="button" data-points="${p}">${p > 0 ? '+' + p : '−' + -p}</button>`).join('')}</div>
      ${counter(i, 'timeouts', 'Timeouts left', 9)}
      ${sport === 'basketball' ? counter(i, 'fouls', 'Team fouls', 99) : ''}
    </section>`; });
  [0, 1].forEach(i => {
    const card = byId('teamCard' + i);
    $$('[data-points]', card).forEach(b => { b.onclick = () => addPoints(i, Number(b.dataset.points)); });
    $$('[data-counter]', card).forEach(b => {
      b.onclick = () => changeGame(g => { g[b.dataset.counter][i] = clamp(g[b.dataset.counter][i] + Number(b.dataset.step), 0, Number(b.dataset.max)); });
    });
    const form = $('form', card);
    form.onsubmit = event => { event.preventDefault(); const v = Number($('input', form).value); changeGame(g => { g.score[i] = clamp(v, 0, 299); }); form.reset(); };
  });
  $$('.auxName').forEach(e => { e.textContent = sport === 'football' ? 'play clock' : 'shot clock'; });
  byId('linkAuxBox').hidden = sport !== 'basketball';
  const aux = byId('auxButtons');
  const full = L().settings[sport][sport === 'football' ? 'playClock' : 'shotClock'];
  aux.innerHTML = sport === 'football'
    ? `<button type="button" class="primary" data-aux="40">${full} ▶</button><button type="button" data-aux="25">25</button><button type="button" id="auxToggle">Start</button>`
    : `<button type="button" class="primary" data-aux="reset">Reset ${full}</button><button type="button" id="auxToggle">Start</button>`;
  $$('[data-aux]', aux).forEach(b => { b.onclick = () => resetAux(b.dataset.aux); });
  byId('auxToggle').onclick = () => toggleClock('aux');
  byId('statusButtons').innerHTML = [...STATUSES[sport], 'CLEAR'].map(s => `<button type="button" data-status="${s}">${s === 'CLEAR' ? 'Clear' : s}</button>`).join('');
  $$('[data-status]').forEach(b => {
    b.onclick = () => changeGame(g => { g.status = b.dataset.status === 'CLEAR' || g.status === b.dataset.status ? '' : b.dataset.status; });
  });
  byId('bannerQuick').innerHTML = QUICK_BANNERS[sport].map(t => `<button type="button" data-banner="${esc(t)}">${esc(t.replace('{TEAM}', '…'))}</button>`).join('');
  $$('[data-banner]').forEach(b => { b.onclick = () => showBanner(b.dataset.banner, Number(byId('bannerSide').value)); });
}

function addPoints(i, points) {
  changeGame(g => { g.score[i] = clamp(g.score[i] + points, 0, 299); });
}

function toggleClock(key) {
  changeGame((g, d) => {
    const now = serverNow();
    const isRunning = running(g[key], now);
    const ms = remaining(g[key], now);
    if (!isRunning && !ms) return false;
    g[key] = isRunning ? {ms, end: 0} : {ms, end: now + ms};
    if (key === 'game' && d.sport === 'basketball' && byId('linkAux').checked) {
      const auxMs = remaining(g.aux, now);
      if (isRunning) g.aux = {ms: auxMs, end: 0};
      else if (auxMs > 0 && g.showAux) g.aux = {ms: auxMs, end: now + auxMs};
    }
  });
}

function setClock(key, ms) {
  changeGame(g => {
    const now = serverNow();
    g[key] = running(g[key], now) ? {ms, end: now + ms} : {ms, end: 0};
  });
}

// ▲/▼ next to a clock: one second up or down, running or stopped, to match the scoreboard.
function nudgeClock(key, by) {
  changeGame(g => {
    const now = serverNow();
    const max = key === 'game' ? 60 * 60000 : 99000;
    const ms = clamp(remaining(g[key], now) + by, 0, max);
    g[key] = running(g[key], now) && ms > 0 ? {ms, end: now + ms} : {ms, end: 0};
  });
}

function resetAux(kind) {
  changeGame((g, d) => {
    const now = serverNow();
    const s = d.settings[d.sport];
    if (d.sport === 'football') {
      const seconds = kind === '25' ? 25 : s.playClock;
      g.aux = kind === '25' ? {ms: seconds * 1000, end: 0} : {ms: seconds * 1000, end: now + seconds * 1000};
    } else {
      const ms = s.shotClock * 1000;
      g.aux = running(g.game, now) ? {ms, end: now + ms} : {ms, end: 0};
    }
    g.showAux = true;
    g.auxOff = false;
  });
}

function periodMs(d, sport, period) {
  const s = d.settings[sport];
  if (/OT/.test(period)) return (sport === 'basketball' ? s.otMinutes || 4 : s.minutes) * 60000;
  return s.minutes * 60000;
}

function nextPeriod() {
  changeGame((g, d) => {
    const order = ['1st', '2nd', '3rd', '4th', 'OT', '2OT', '3OT', '4OT', '5OT'];
    const at = g.period === 'PREGAME' ? -1 : order.indexOf(g.period === 'HALF' ? '2nd' : g.period);
    if ((at < 0 && g.period !== 'PREGAME') || at === order.length - 1) return false;
    g.period = order[at + 1];
    const ms = periodMs(d, d.sport, g.period);
    g.game = {ms, end: 0};
    g.status = '';
    g.showClock = true;
    if (d.sport === 'football') {
      if (g.period === '3rd') g.timeouts = [d.settings.football.timeouts, d.settings.football.timeouts];
      if (/OT/.test(g.period)) { g.showClock = false; g.down = 1; g.distance = '10'; }
    } else {
      g.fouls = [0, 0];
      g.aux = {ms: d.settings.basketball.shotClock * 1000, end: 0};
    }
    g.auxOff = false;
  });
}

// extra: {color, textColor, image, seconds} from a saved banner.
function showBanner(template, side, extra = {}) {
  const d = L();
  const team = side >= 0 ? d.teams[side].name.toUpperCase() : '';
  const text = template.replace(/\{TEAM\}/g, team).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!text) return;
  const seconds = extra.seconds ?? Number(byId('bannerSeconds').value);
  const look = {};
  if (extra.color) { look.color = extra.color; look.textColor = extra.textColor || ''; }
  if (extra.image) look.image = extra.image;
  change(draft => {
    draft.banner = {id: uid(), text, side, until: seconds > 0 ? serverNow() + seconds * 1000 : 0, ...look};
  });
}

// ── Saved banners (built on the Graphics tab, shown from Live) ──
const savedBanners = () => libraryDoc.doc?.banners || [];
const bannerLook = b => (b.mode === 'custom' ? {color: b.color, textColor: b.textColor} : {});
function showSavedBanner(b) {
  showBanner(b.text, Number(byId('bannerSide').value), {...bannerLook(b), image: b.image || '', seconds: Number.isFinite(b.seconds) ? b.seconds : undefined});
}
function renderSavedBanners() {
  const row = byId('bannerSaved');
  const list = savedBanners();
  row.hidden = !list.length;
  row.innerHTML = list.length ? '<span class="label" style="margin:0 4px 0 0">Saved</span>' + list.map(b => `<button type="button" data-saved-banner="${esc(b.id)}" class="savedBanner" style="${b.mode === 'custom' ? `--bn:${esc(b.color)};--bn-ink:${esc(b.textColor)}` : ''}">${esc(b.text.replace('{TEAM}', '…'))}</button>`).join('') : '';
  $$('[data-saved-banner]', row).forEach(btn => { btn.onclick = () => { const b = list.find(x => x.id === btn.dataset.savedBanner); if (b) showSavedBanner(b); }; });
  renderBannerBuilderList();
}

let bnDraft = null;
const bnBlank = () => ({id: null, text: '', mode: 'team', color: '#f2a900', textColor: '#111111', image: '', seconds: null});
function bnLoad(b) {
  bnDraft = copy(b);
  byId('bnText').value = b.text;
  byId('bnMode').value = b.mode;
  byId('bnColor').value = b.color;
  byId('bnTextColor').value = b.textColor;
  byId('bnSeconds').value = Number.isFinite(b.seconds) ? b.seconds : '';
  byId('bnImage').value = '';
  setText('bnEditing', b.id ? `Editing "${b.text}"` : '');
  bnPreview();
}
function bnRead() {
  const seconds = byId('bnSeconds').value.trim();
  Object.assign(bnDraft, {text: byId('bnText').value.trim().slice(0, 60), mode: byId('bnMode').value, color: byId('bnColor').value,
    textColor: byId('bnTextColor').value, seconds: seconds === '' ? null : clamp(Number(seconds) || 0, 0, 120)});
}
function bnPreview() {
  const custom = byId('bnMode').value === 'custom';
  $$('.bnCustom').forEach(el => { el.hidden = !custom; });
  const side = liveDoc.ready ? L().teams[0] : null;
  const bg = custom ? byId('bnColor').value : side?.color || '#f2a900';
  const preview = byId('bnPreview');
  preview.style.setProperty('--bn', bg);
  preview.style.setProperty('--bn-dark', shade(bg, 0.72));
  preview.style.setProperty('--bn-ink', custom ? byId('bnTextColor').value : readable(bg));
  $('span', preview).textContent = (byId('bnText').value || 'Your banner').replace(/\{TEAM\}/g, side ? side.name : 'TEAM');
  const img = $('img', preview);
  img.hidden = !validImage(bnDraft.image);
  if (validImage(bnDraft.image)) img.src = bnDraft.image;
  byId('bnImageClear').disabled = !bnDraft.image;
}
function renderBannerBuilderList() {
  const box = byId('bnList');
  const list = savedBanners();
  if (!list.length) { box.innerHTML = '<p class="muted">No saved banners yet.</p>'; return; }
  box.replaceChildren(...list.map(b => {
    const row = document.createElement('div');
    row.className = 'listRow';
    row.innerHTML = `<span class="savedBanner" style="${b.mode === 'custom' ? `--bn:${esc(b.color)};--bn-ink:${esc(b.textColor)}` : ''}">${b.image ? '★ ' : ''}${esc(b.text)}</span><strong class="muted">${b.mode === 'custom' ? 'Custom colors' : 'Team color'}${Number.isFinite(b.seconds) ? ` · ${b.seconds ? b.seconds + ' sec' : 'stays up'}` : ''}${b.image ? ' · logo' : ''}</strong>
      <button type="button" class="primary" data-act="show">Show</button><button type="button" data-act="edit">Edit</button><button type="button" class="ghost" data-act="delete" aria-label="Delete">✕</button>`;
    $('[data-act=show]', row).onclick = () => showSavedBanner(b);
    $('[data-act=edit]', row).onclick = () => bnLoad(b);
    $('[data-act=delete]', row).onclick = async () => {
      if (!await confirmBox(`Delete "${b.text}"?`, 'This removes the saved banner.', 'Delete')) return;
      libraryDoc.commit(lib => { lib.banners = (lib.banners || []).filter(x => x.id !== b.id); }).then(() => { if (bnDraft?.id === b.id) bnLoad(bnBlank()); }).catch(fail);
    };
    return row;
  }));
}
bnLoad(bnBlank());
byId('bnForm').oninput = () => { bnRead(); bnPreview(); };
byId('bnImage').onchange = async event => {
  try { bnDraft.image = await readImage(event.target.files[0], {maxWidth: 480, maxHeight: 120}); bnPreview(); } catch (error) { fail(error); }
};
byId('bnImageClear').onclick = () => { bnDraft.image = ''; byId('bnImage').value = ''; bnPreview(); };
byId('bnNew').onclick = () => bnLoad(bnBlank());
byId('bnShow').onclick = () => { bnRead(); if (bnDraft.text) showSavedBanner(bnDraft); };
byId('bnForm').onsubmit = event => {
  event.preventDefault();
  bnRead();
  if (!bnDraft.text) return;
  const saved = {...bnDraft, id: bnDraft.id || uid()};
  libraryDoc.commit(lib => {
    lib.banners = lib.banners || [];
    const i = lib.banners.findIndex(b => b.id === saved.id);
    if (i >= 0) lib.banners[i] = saved; else lib.banners.push(saved);
  }).then(() => { bnLoad(saved); toast(`Banner saved. It's on the Live tab under Banner.`); }).catch(fail);
};

function renderLive() {
  const d = L();
  const g = G();
  if (builtSport !== d.sport) buildLive(d.sport);
  $$('#sportPicker [data-sport]').forEach(b => b.setAttribute('aria-pressed', b.dataset.sport === d.sport));
  const bug = byId('bugToggle');
  bug.setAttribute('aria-pressed', d.bugVisible);
  bug.textContent = d.bugVisible ? '● Scorebug ON AIR' : 'Scorebug off — show';
  const s = d.settings[d.sport];
  d.teams.forEach((team, i) => {
    byId('teamCard' + i).style.setProperty('--team-color', team.color);
    setText('teamName' + i, team.name);
    setText('score' + i, g.score[i]);
    setText('timeouts' + i, g.timeouts[i]);
    if (d.sport === 'basketball') {
      setText('fouls' + i, g.fouls[i]);
      byId('bonus' + i).hidden = g.fouls[1 - i] < s.bonusAt;
    }
  });
  byId('showClock').checked = g.showClock;
  byId('showAux').checked = g.showAux && !g.auxOff;
  setText('periodLength', `${s.minutes}:00 periods`);
  buttons(byId('periodButtons'), PERIODS[d.sport].map(p => [p, p]), g.period, v => changeGame(game => { game.period = v; }));
  if (d.sport === 'football') buttons(byId('possessionButtons'), [[0, d.teams[0].name], [-1, 'None'], [1, d.teams[1].name]], g.possession, v => changeGame(game => { game.possession = Number(v); }));
  if (d.sport === 'basketball') buttons(byId('arrowButtons'), [[0, '◀ ' + d.teams[0].name], [-1, 'Off'], [1, d.teams[1].name + ' ▶']], g.arrow, v => changeGame(game => { game.arrow = Number(v); }));
  if (d.sport === 'football') {
    const downs = byId('downButtons');
    if (!downs.children.length) {
      downs.innerHTML = [1, 2, 3, 4].map(n => `<button type="button" data-down="${n}">${['1st', '2nd', '3rd', '4th'][n - 1]} down</button>`).join('');
      $$('[data-down]', downs).forEach(b => { b.onclick = () => changeGame(game => { game.down = Number(b.dataset.down); }); });
    }
    $$('[data-down]').forEach(b => b.setAttribute('aria-pressed', Number(b.dataset.down) === g.down));
    byId('distanceInput').placeholder = g.distance;
    byId('ballOnInput').placeholder = g.ballOn || 'WES 34';
  }
  $$('[data-status]').forEach(b => b.setAttribute('aria-pressed', b.dataset.status === g.status));
  const bannerSide = byId('bannerSide');
  options(bannerSide, sideOptions(), bannerSide.dataset.touched ? undefined : (g.possession >= 0 && d.sport === 'football' ? g.possession : 0));
  if (!byId('bannerSeconds').value) byId('bannerSeconds').value = d.style.bannerSeconds;
  tick();
}

function tick() {
  if (!liveDoc.ready) return;
  const g = G();
  const now = serverNow();
  setText('gameReadout', clockText(remaining(g.game, now), L().sport === 'basketball'));
  setText('auxReadout', Math.ceil(remaining(g.aux, now) / 1000));
  const gameRunning = running(g.game, now);
  setText('gameToggle', gameRunning ? 'Stop' : 'Start');
  byId('gameToggle').classList.toggle('danger', gameRunning);
  byId('gameToggle').classList.toggle('primary', !gameRunning);
  const toggle = byId('auxToggle');
  if (toggle) setText(toggle, running(g.aux, now) ? 'Stop' : 'Start');
  const banner = L().banner;
  const bannerUp = banner && (!banner.until || now < banner.until);
  setText('bannerLive', bannerUp ? banner.text + (banner.until ? ` (${Math.ceil((banner.until - now) / 1000)}s)` : '') : 'None');
  byId('monitorClearBanner').disabled = !bannerUp;
  const graphic = L().graphic;
  const graphicUp = graphic && (!graphic.until || now < graphic.until);
  setText('graphicLive', graphicUp ? `${graphic.title}${graphic.until ? ` (${Math.ceil((graphic.until - now) / 1000)}s)` : ''}` : 'None');
  byId('monitorClearGraphic').disabled = !graphicUp;
  byId('gClear').disabled = !graphicUp;
  byId('sgClear').disabled = !graphicUp;
  const full = L().full;
  const fullOn = fullUp(full, now);
  setText('fullLive', fullOn ? fsLabel(full.kind) : full && full.showAt > now ? `${fsLabel(full.kind)} (cueing)` : 'None');
  byId('monitorClearFull').disabled = !full || (!fullOn && !(full.showAt > now));
  fsRenderState(now);
  const onAir = L().bugVisible || bannerUp || graphicUp || fullOn || tickerDoc.doc?.visible;
  // On-air chips light up when something is up.
  $$('.airChip').forEach(chip => { const text = byId(chip.dataset.chip).textContent; chip.classList.toggle('on', text !== 'None' && text !== 'Off'); });
  const status = byId('outputStatus');
  setText(status, onAir ? 'ON AIR' : 'STANDBY');
  status.classList.toggle('live', Boolean(onAir));
}
setInterval(tick, 100);

// The top Football / Basketball switch moves everything: scorebug and stats.
// With plays logged it asks first (the old stat game is backed up in this browser).
byId('sportPicker').onclick = async event => {
  const sport = event.target.dataset?.sport;
  if (!sport || sport === L().sport) return;
  const stats = statsDoc.ready ? statsDoc.doc : null;
  let moveStats = Boolean(stats && stats.sport !== sport);
  if (moveStats && stats.events.length) {
    moveStats = await confirmBox(`Switch stats to ${sport} too?`, `The ${stats.sport} stat game has ${stats.events.length} plays. It's saved in this browser as a backup (and you can download it from Box score & plays first), then a new ${sport} stat game starts with each team's saved ${sport} roster.`, 'Switch stats');
    if (moveStats) local.set('statsBackup', stats);
  }
  const ok = await change(d => { d.sport = sport; }, `Switched to ${sport}. Team names, colors and logos stay.`);
  if (ok && moveStats) switchStatsSport(sport);
};
byId('bugToggle').onclick = () => change(d => { d.bugVisible = !d.bugVisible; });
byId('gameToggle').onclick = () => toggleClock('game');
byId('gameReset').onclick = () => changeGame((g, d) => { g.game = {ms: periodMs(d, d.sport, g.period), end: 0}; });
byId('gameSet').onsubmit = event => {
  event.preventDefault();
  const ms = parseClock(byId('gameInput').value);
  if (!Number.isFinite(ms) || ms > 60 * 60000) { toast('Use MM:SS, like 12:00 or 0:09.4', 'error'); return; }
  setClock('game', ms);
  byId('gameSet').reset();
};
byId('auxSet').onsubmit = event => {
  event.preventDefault();
  setClock('aux', clamp(Number(byId('auxInput').value), 0, 99) * 1000);
  byId('auxSet').reset();
};
$$('[data-nudge]').forEach(button => { button.onclick = () => nudgeClock(button.dataset.nudge, Number(button.dataset.by)); });
byId('showClock').onchange = event => changeGame(g => { g.showClock = event.target.checked; });
byId('showAux').onchange = event => setAuxOnBug(event.target.checked);
// Off the bug by hand stays off even while ScoreSight keeps sending readings;
// the next period or a shot/play clock reset puts it back.
function setAuxOnBug(on) { changeGame(g => { g.showAux = on; g.auxOff = !on; }); }
byId('linkAux').checked = local.get('linkAux', true);
byId('linkAux').onchange = event => local.set('linkAux', event.target.checked);
byId('nextPeriod').onclick = nextPeriod;
byId('distanceForm').onsubmit = event => {
  event.preventDefault();
  const value = byId('distanceInput').value.trim();
  changeGame(g => { g.distance = /^g(oal)?$/i.test(value) ? 'Goal' : value.slice(0, 6); g.status = ''; });
  byId('distanceForm').reset();
};
byId('ballOnForm').onsubmit = event => {
  event.preventDefault();
  changeGame(g => { g.ballOn = byId('ballOnInput').value.trim().slice(0, 12); });
  byId('ballOnForm').reset();
};
byId('firstTen').onclick = () => changeGame(g => { g.down = 1; g.distance = '10'; g.status = ''; });
byId('goal').onclick = () => changeGame(g => { g.distance = 'Goal'; g.status = ''; });
byId('bannerSide').onchange = event => { event.target.dataset.touched = '1'; };
byId('bannerForm').onsubmit = event => { event.preventDefault(); showBanner(byId('bannerText').value, Number(byId('bannerSide').value)); };
const clearBanner = () => change(d => { d.banner = null; });
byId('bannerClear').onclick = clearBanner;
byId('monitorClearBanner').onclick = clearBanner;

// Put setups from another device into this page.
function takeShared(names, doc) {
  if (names.has('lower') && doc.lower) { draft = {...draft, ...doc.lower}; loadDraftForm(); }
  if (names.has('gSeconds')) byId('gSeconds').value = doc.gSeconds || '';
  if (names.has('full') && doc.full) {
    for (const [kind, saved] of Object.entries(doc.full)) if (fsDrafts[kind] && saved) Object.assign(fsDrafts[kind], saved);
  }
  if (names.has('fsSize')) fsSize = doc.fsSize === 'lower' ? 'lower' : 'full';
  if (names.has('fsWipe')) byId('fsWipe').checked = doc.fsWipe !== false;
  if (names.has('full') || names.has('fsSize')) renderFullTab(true);
  if (names.has('sgPlayer')) sgPlayer = doc.sgPlayer || null;
  if (names.has('sgPlace')) { sgPlace = doc.sgPlace === 'bug' ? 'bug' : 'team'; renderSgPlace(); }
  if (names.has('sgSeconds')) byId('sgSeconds').value = doc.sgSeconds || '';
  if (names.has('sgPlayer') || names.has('sgPlace')) renderStatGraphics(true);
  if (names.has('breaks')) { breakSettings = cleanBreaks(doc.breaks); renderBreaksCard(true); renderBreakRow(); }
  if (liveDoc.ready) renderSimple();
}

// ── Graphics tab ────────────────────────────────────────────────────────────
let draft = shared.get('lower', null) || {type: 'player', kicker: '', title: '', subtitle: '', number: '', stat: '', side: 0, photo: '', image: '', rows: []};
let draftLoaded = false;

function readDraftForm() {
  draft.kicker = byId('gKicker').value.trim();
  draft.title = byId('gTitle').value.trim();
  draft.subtitle = byId('gSub').value.trim();
  draft.number = byId('gNumber').value.trim();
  draft.stat = byId('gStat').value.trim();
  draft.side = Number(byId('gSide').value);
  draft.rows = $$('.gRowEdit', byId('gRows')).map(row => {
    const inputs = $$('input', row).map(i => i.value.trim());
    return draft.type === 'compare' ? {left: inputs[0], label: inputs[1], right: inputs[2]} : {label: inputs[0], left: inputs[1]};
  }).filter(r => r.label);
  shared.set('lower', draft);
}

function rowEditor(row = {}) {
  const element = document.createElement('div');
  const compare = draft.type === 'compare';
  element.className = 'gRowEdit' + (compare ? '' : ' single');
  element.innerHTML = compare
    ? `<input maxlength="30" placeholder="Left" value="${esc(row.left || '')}"><input maxlength="40" placeholder="Label" value="${esc(row.label || '')}"><input maxlength="30" placeholder="Right" value="${esc(row.right || '')}"><button type="button" class="ghost" aria-label="Remove row">✕</button>`
    : `<input maxlength="40" placeholder="Label" value="${esc(row.label || '')}"><input maxlength="30" placeholder="Value" value="${esc(row.left || '')}"><button type="button" class="ghost" aria-label="Remove row">✕</button>`;
  $('button', element).onclick = () => { element.remove(); readDraftForm(); };
  return element;
}

function loadDraftForm() {
  const type = draft.type;
  $$('#graphicType [data-type]').forEach(b => b.setAttribute('aria-pressed', b.dataset.type === type));
  byId('gKicker').value = draft.kicker || '';
  byId('gTitle').value = draft.title || '';
  byId('gSub').value = draft.subtitle || '';
  byId('gNumber').value = draft.number || '';
  byId('gStat').value = draft.stat || '';
  if (liveDoc.ready) options(byId('gSide'), sideOptions(), draft.side ?? -1);
  setText('gTitleLabel', type === 'player' ? 'Name' : 'Headline');
  $$('.gPlayer').forEach(e => { e.hidden = type !== 'player'; });
  $('.gImageRow').hidden = type === 'compare';
  setText('gImageLabel', type === 'player' ? 'Player photo' : 'Logo / sponsor image');
  const image = type === 'player' ? draft.photo : draft.image;
  byId('gImagePreview').hidden = !validImage(image);
  if (validImage(image)) byId('gImagePreview').src = image;
  const [photoX, photoY] = photoPosition(draft.photoPos).split(' ');
  $('.gPhotoPos').hidden = type !== 'player' || !validImage(draft.photo);
  byId('gImagePreview').classList.toggle('square', type === 'player');
  byId('gImagePreview').style.objectPosition = type === 'player' ? photoPosition(draft.photoPos) : '';
  options(byId('gPhotoX'), PHOTO_X, photoX);
  options(byId('gPhotoY'), PHOTO_Y, photoY);
  setText('gImageStatus', validImage(image) ? '' : 'No image');
  byId('gRows').replaceChildren(...(draft.rows || []).map(rowEditor));
  setText($('#gRowsBox legend'), type === 'compare' ? 'Stat rows (left team · label · right team)' : 'Rows (label · value, optional)');
}

$$('#graphicType [data-type]').forEach(b => {
  b.onclick = () => {
    readDraftForm();
    if (draft.type !== b.dataset.type) {
      draft.type = b.dataset.type;
      draft.rows = (draft.rows || []).map(r => ({label: r.label, left: r.left, right: r.right}));
      if (draft.type === 'compare' && !draft.rows.length) draft.rows = [{label: '', left: '', right: ''}];
    }
    loadDraftForm();
  };
});
byId('graphicForm').oninput = () => readDraftForm();
// Empties every field (keeps the graphic type and color side) so nothing from
// the last graphic carries over by accident. Doesn't touch what's on air.
byId('gBlank').onclick = () => {
  draft = {type: draft.type, side: draft.side, kicker: '', title: '', subtitle: '', number: '', stat: '', photo: '', photoPos: '', image: '', rows: []};
  shared.set('lower', draft);
  loadDraftForm();
  byId('gImage').value = '';
  toast('Fields cleared');
};
['gPhotoX', 'gPhotoY'].forEach(id => byId(id).addEventListener('change', () => {
  draft.photoPos = `${byId('gPhotoX').value} ${byId('gPhotoY').value}`;
  shared.set('lower', draft);
  loadDraftForm();
}));
byId('gAddRow').onclick = () => {
  if ($$('.gRowEdit').length >= 6) { toast('Six rows at most.', 'error'); return; }
  byId('gRows').append(rowEditor());
};
byId('gImage').onchange = async event => {
  try {
    const isPhoto = draft.type === 'player';
    const data = await readImage(event.target.files[0], isPhoto ? {maxWidth: 420, maxHeight: 420, type: 'image/jpeg', quality: 0.84} : {maxWidth: 360, maxHeight: 180});
    if (isPhoto) { draft.photo = data; draft.photoPos = 'center top'; } else draft.image = data;
    shared.set('lower', draft);
    loadDraftForm();
  } catch (error) { fail(error); }
  event.target.value = '';
};
byId('gImageClear').onclick = () => { if (draft.type === 'player') draft.photo = ''; else draft.image = ''; loadDraftForm(); shared.set('lower', draft); };

function graphicFromDraft(source = draft) {
  const graphic = {type: source.type, title: source.title.slice(0, 90), kicker: source.kicker || '', subtitle: source.subtitle || '', side: source.side ?? -1, rows: (source.rows || []).slice(0, 6)};
  if (source.type === 'player') Object.assign(graphic, {number: source.number || '', stat: source.stat || '', photo: source.photo || '', photoPos: photoPosition(source.photoPos)});
  if (source.type === 'message') graphic.image = source.image || '';
  return graphic;
}

function takeGraphic(source) {
  const graphic = graphicFromDraft(source);
  if (!graphic.title) { toast('Add a name or headline first.', 'error'); return; }
  const seconds = Number(byId('gSeconds').value) || 0;
  shared.set('gSeconds', seconds);
  change(d => { d.graphic = {...graphic, id: uid(), until: seconds > 0 ? serverNow() + seconds * 1000 : 0}; }, 'Graphic is live');
}
byId('graphicForm').onsubmit = event => { event.preventDefault(); readDraftForm(); takeGraphic(draft); };
const clearGraphic = () => change(d => { d.graphic = null; });
byId('gClear').onclick = clearGraphic;
byId('monitorClearGraphic').onclick = clearGraphic;
byId('gSeconds').value = shared.get('gSeconds', 0) || '';
byId('gSave').onclick = () => {
  readDraftForm();
  if (!draft.title) { toast('Add a name or headline first.', 'error'); return; }
  libraryDoc.commit(lib => {
    lib.presets.unshift({id: uid(), graphic: graphicFromDraft()});
    lib.presets = lib.presets.slice(0, 60);
  }).then(() => toast('Preset saved')).catch(fail);
};

function renderPresets() {
  const list = byId('presets');
  const presets = libraryDoc.doc?.presets || [];
  if (!presets.length) { list.innerHTML = '<p class="muted">Save a graphic to reuse it with one click.</p>'; return; }
  list.replaceChildren(...presets.map(preset => {
    const row = document.createElement('div');
    row.className = 'listRow';
    const g = preset.graphic;
    row.innerHTML = `<span class="onair">${esc(g.type.toUpperCase())}</span><strong>${esc(g.title)}${g.kicker ? ` <span class="muted">· ${esc(g.kicker)}</span>` : ''}</strong>
      <button type="button" class="primary" data-act="take">Take live</button><button type="button" data-act="edit">Edit</button><button type="button" class="ghost" data-act="delete" aria-label="Delete">✕</button>`;
    row.querySelector('[data-act=take]').onclick = () => takeGraphic(g);
    row.querySelector('[data-act=edit]').onclick = () => { draft = {...copy(g), photo: g.photo || '', image: g.image || ''}; loadDraftForm(); shared.set('lower', draft); };
    row.querySelector('[data-act=delete]').onclick = () => libraryDoc.commit(lib => { lib.presets = lib.presets.filter(p => p.id !== preset.id); }).catch(fail);
    return row;
  }));
}

// Pull from the stat keeper.
function renderStatsLinks() {
  const stats = statsDoc.doc;
  if (!stats || !liveDoc.ready) return;
  const sameSport = stats.sport === L().sport;
  setText('statsInfo', stats.events.length ? `${stats.events.length} plays logged · ${stats.sport}` : 'No stats yet. Open the stat keeper to start.');
  options(byId('statTeam'), [[0, L().teams[0].name], [1, L().teams[1].name]]);
  const team = Number(byId('statTeam').value) || 0;
  const players = stats.teams[team]?.players || [];
  options(byId('statPlayer'), players.length ? players.map(p => [p.id, `#${p.num} ${p.name}`]) : [['', 'No roster loaded']]);
  byId('loadPlayer').disabled = !players.length || !sameSport;
  byId('loadCompare').disabled = !stats.events.length || !sameSport;
  // Score check against the bug.
  const bar = byId('statsSync');
  if (sameSport && stats.events.length) {
    const s = statsScore(stats.sport, stats.events);
    const g = G();
    const differs = s[0] !== g.score[0] || s[1] !== g.score[1];
    bar.hidden = !differs;
    if (differs) setText('statsSyncText', `Stat keeper has ${s[0]}–${s[1]}, scorebug shows ${g.score[0]}–${g.score[1]}.`);
  } else bar.hidden = true;
}
byId('statTeam').onchange = renderStatsLinks;
byId('statsSyncApply').onclick = () => {
  const s = statsScore(statsDoc.doc.sport, statsDoc.doc.events);
  changeGame(g => { g.score = s; });
};

async function photoData(ref) {
  if (!ref) return '';
  if (validImage(ref)) return ref;
  if (!/^photo:/.test(ref)) return '';
  try {
    return (await getDoc(ref))?.data || '';
  } catch { return ''; }
}

byId('loadPlayer').onclick = async () => {
  const stats = statsDoc.doc;
  const team = Number(byId('statTeam').value) || 0;
  const id = byId('statPlayer').value;
  const player = stats.teams[team].players.find(p => p.id === id);
  if (!player) return;
  const box = boxScore(stats.sport, stats);
  const entry = box.teams[team].players.find(p => p.player.id === id);
  draft = {
    ...playerBase(player, team, L().teams),
    stat: statLine(stats.sport, entry?.line) || 'Tonight',
    photo: await photoData(player.photo), image: '',
  };
  loadDraftForm();
  shared.set('lower', draft);
  toast('Player card loaded. Check it, then take it live.');
};
byId('loadCompare').onclick = () => {
  const stats = statsDoc.doc;
  const g = G();
  draft = {type: 'compare', side: -1, title: 'Team Stats', kicker: g.period === 'HALF' ? 'Halftime' : g.period === 'FINAL' ? 'Final' : `${g.period} ${stats.sport === 'football' ? 'Quarter' : 'Period'}`,
    subtitle: '', rows: compareRows(stats.sport, boxScore(stats.sport, stats)), photo: '', image: ''};
  loadDraftForm();
  shared.set('lower', draft);
};

// ── Live tab: stat entry ─────────────────────────────────────────────────────
// The stat keeper's players and action pad, in the middle of the Live tab.
// Keyboard shortcuts stay with the control panel (Space, Esc…), so the stat
// pad's own U / Esc keys are off here; tap a player again to deselect.
const gameEntry = createStatEntry({statsDoc, liveDoc, fail, headers: false, keys: false, rosterHint: 'Load the team on the Teams tab, or add players in the Team builder.',
  els: {side0: byId('gside0'), side1: byId('gside1'), selected: byId('gSelected'), actions: byId('gActions'), recent: byId('gRecent')},
  afterChange: () => renderGame(true)});
let gameKey = '';
let switchingStats = false;
function renderGame(force = false) {
  if (!liveDoc.ready || !statsDoc.ready) return;
  const stats = statsDoc.doc;
  const sport = L().sport;
  // Stats follow the scorebug's sport. With no plays logged yet, switch quietly
  // and load each team's saved roster for that sport.
  if (stats.sport !== sport && !stats.events.length && !switchingStats) { switchStatsSport(sport); return; }
  const key = JSON.stringify([statsDoc.packet.session, statsDoc.packet.revision, L().teams.map(t => [t.color, t.short]), sport]);
  if (force || key !== gameKey) { gameKey = key; gameEntry.render(); }
  byId('gAutoSend').checked = stats.autoSend !== false;
  const bar = byId('gMismatch');
  const fix = byId('gFix');
  if (stats.sport !== sport) {
    bar.hidden = false;
    setText('gMismatchText', `Stats are on ${stats.sport}, the scorebug is on ${sport}.`);
    fix.textContent = `Switch stats to ${sport}`;
    fix.onclick = async () => {
      if (await confirmBox(`Switch stats to ${sport}?`, 'This clears the logged plays for a new game. Download a backup from Box score & plays first if you need it.', 'Switch')) switchStatsSport(sport);
    };
    return;
  }
  const s = statsScore(sport, stats.events);
  const g = L().games[sport];
  const differs = stats.events.length && (s[0] !== g.score[0] || s[1] !== g.score[1]);
  bar.hidden = !differs || gameEntry.sending;
  if (differs) {
    setText('gMismatchText', `Scorebug shows ${g.score[0]}–${g.score[1]}, stats have ${s[0]}–${s[1]}.`);
    fix.textContent = 'Set scorebug to stats';
    fix.onclick = () => gameEntry.sendToBug(true);
  }
}
async function switchStatsSport(sport) {
  switchingStats = true;
  try {
    const fresh = defaultStats();
    const rosters = [0, 1].map(side => copy(savedRoster(L().teams[side], sport)?.players || []));
    await statsDoc.commit(s => {
      Object.assign(s, {...fresh, sport, autoSend: s.autoSend});
      rosters.forEach((players, side) => { s.teams[side].players = players; });
    });
  } catch (error) { fail(error); }
  finally { switchingStats = false; renderGame(true); }
}
byId('gUndo').onclick = () => gameEntry.undo();
byId('gAutoSend').onchange = event => statsDoc.commit(s => { s.autoSend = event.target.checked; }).catch(fail);

// ── Box score & plays tab ───────────────────────────────────────────────────
const boxTeams = {name: i => L().teams[i].name, short: i => L().teams[i].short, color: i => L().teams[i].color};
function renderBoxTab() {
  if (!liveDoc.ready || !statsDoc.ready || byId('tab-stats').hidden) return;
  const stats = statsDoc.doc;
  setText('bxInfo', `${stats.sport === 'football' ? 'Football' : 'Basketball'} · ${stats.events.length} plays${stats.sport !== L().sport ? ` · the scorebug is on ${L().sport}` : ''}`);
  // "On air" next to a player takes their game line (same as Stat graphics → Game line)
  renderBoxScore(byId('bxBox'), stats, boxTeams, stats.sport === 'basketball' ? (team, id) => sgTake({scope: 'player', key: 'line', team, id}) : null);
  renderPlays(byId('bxPlays'), stats, boxTeams, id => statsDoc.commit(s => { s.events = s.events.filter(e => e.id !== id); })
    .then(() => gameEntry.sendToBug(false, true)).catch(fail), id => gameEntry.assignPlay(id), e => gameEntry.assignable(e));
}
byId('bxCompare').onclick = () => {
  if (statsDoc.doc.sport === 'basketball') { sgTake({scope: 'team', key: 'compare'}); return; }
  const g = L().games[statsDoc.doc.sport];
  change(d => { d.graphic = {type: 'compare', side: -1, title: 'Team Stats', kicker: g.period === 'HALF' ? 'Halftime' : g.period === 'FINAL' ? 'Final' : '', subtitle: '',
    rows: compareRows(statsDoc.doc.sport, boxScore(statsDoc.doc.sport, statsDoc.doc)), id: uid(), until: serverNow() + 12000}; }, 'Team stats are on air');
};
// A clean, print-ready page (line score, team stats, box scores, then the
// play-by-play) in a new window; the browser's print dialog saves it as a PDF.
byId('bxPdf').onclick = () => {
  const stats = statsDoc.doc;
  const win = open('', '_blank');
  if (!win) { toast('Allow pop-ups for this site to save the PDF.', 'error'); return; }
  const g = L().games[stats.sport];
  const s = statsScore(stats.sport, stats.events);
  const title = `${L().teams[0].name} ${s[0]}, ${L().teams[1].name} ${s[1]}`;
  const when = new Date(stats.startedAt || Date.now()).toLocaleDateString(undefined, {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'});
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)} · Box score</title>
<style>
  body{font:12px/1.35 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#111;margin:28px}
  h1{font-size:22px;margin:0}.meta{color:#555;margin:2px 0 16px}
  .card{break-inside:avoid;margin:0 0 14px}.card header h2,.boxTeam h3{font-size:14px;text-transform:uppercase;letter-spacing:.04em;margin:0 0 4px}
  .label{display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:#666;margin:6px 0 2px}
  table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ccc;padding:3px 5px;text-align:left}th{font-size:10px;color:#555;text-transform:uppercase}
  .n{text-align:right;font-variant-numeric:tabular-nums}.muted{color:#777}
  .plays{break-before:page}.pbpRow{display:grid;grid-template-columns:70px 70px 1fr;gap:8px;padding:3px 0;border-bottom:1px solid #e3e3e3}
  .pbpRow button,.swatch{display:none}.pts{font-weight:700}.t{color:#555}
  .tip{background:#fff6d6;border:1px solid #e8c95a;padding:8px 10px;border-radius:6px;margin-bottom:14px}
  @page{margin:0.5in}
  @media print{.tip{display:none}body{margin:0}}
</style></head><body>
<p class="tip">In the print window, pick <b>Save as PDF</b> as the destination.</p>
<h1>${esc(title)}</h1><p class="meta">${esc(stats.sport === 'football' ? 'Football' : 'Basketball')} · ${esc(when)} · ${esc(g.period === 'FINAL' ? 'Final' : g.period)}</p>
<div id="box"></div><section class="plays"><h2 style="font-size:14px;text-transform:uppercase">Play-by-play</h2><div id="plays"></div></section>
</body></html>`);
  win.document.close();
  renderBoxScore(win.document.getElementById('box'), stats, boxTeams, null);
  const plays = win.document.getElementById('plays');
  renderPlays(plays, {...stats, events: [...stats.events].reverse()}, boxTeams, () => {}); // oldest first on paper
  win.focus();
  setTimeout(() => win.print(), 300);
};
byId('bxCsv').onclick = () => download(`box-score-${statsDoc.doc.sport}-${new Date().toISOString().slice(0, 10)}.csv`, boxCsv(statsDoc.doc, boxTeams), 'text/csv');
byId('bxBackup').onclick = () => download(`stats-${statsDoc.doc.sport}-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(statsDoc.doc, null, 1), 'application/json');
byId('bxRestore').onchange = async event => {
  try {
    const data = JSON.parse(await event.target.files[0].text());
    if (!Array.isArray(data.events) || !Array.isArray(data.teams)) throw new Error('That file is not a stat keeper backup.');
    if (await confirmBox('Restore this backup?', `It replaces the current stat game with ${data.events.length} plays.`, 'Restore')) await statsDoc.commit(s => { Object.assign(s, data); });
  } catch (error) { fail(error); }
  event.target.value = '';
};
byId('bxNew').onclick = async () => {
  if (!await confirmBox('Start a new stat game?', 'Every logged play is cleared. Rosters stay.', 'Clear plays')) return;
  local.set('statsBackup', statsDoc.doc);
  statsDoc.commit(s => { s.events = []; s.startedAt = 0; }).then(() => toast('New stat game. The old one is saved in this browser as a backup.')).catch(fail);
};

// ── Stat graphics tab ───────────────────────────────────────────────────────
// Pick a player (or a team graphic), see it in the preview with the numbers
// already filled in, then Take. The numbers are copied into the on-air
// graphic at the moment of Take, so they don't change while it's up.
let sgPlayer = shared.get('sgPlayer', null); // {team, id}
let sgPick = null;                           // {scope: 'player'|'team', key, team, id}
const sgPhotos = new Map();
let sgKey = '';

function sgPhoto(ref) {
  if (!ref) return '';
  if (validImage(ref)) return ref;
  if (sgPhotos.has(ref)) return sgPhotos.get(ref);
  sgPhotos.set(ref, '');
  photoData(ref).then(data => { if (data) { sgPhotos.set(ref, data); renderStatGraphics(true); } });
  return '';
}
const sgPeriod = () => L().games.basketball.period;
const sgRoster = (team, id) => statsDoc.doc?.teams[team]?.players.find(p => p.id === id);

function sgItems(scope, team, id) {
  const stats = statsDoc.doc;
  if (scope === 'team') return teamGraphics({stats, teams: L().teams, period: sgPeriod()});
  const player = sgRoster(team, id);
  if (!player) return [];
  return playerGraphics({stats, teams: L().teams, team, playerId: id, period: sgPeriod(), photo: sgPhoto(player.photo)});
}
const sgFind = pick => pick && sgItems(pick.scope, pick.team, pick.id).find(item => item.key === pick.key);
const sgName = pick => {
  const player = pick?.scope === 'player' && sgRoster(pick.team, pick.id);
  return player ? `#${player.num} ${player.name}`.trim() : '';
};

function sgSendPreview() {
  const item = sgFind(sgPick);
  byId('sgPreview').contentWindow?.postMessage({studioPreview: item?.graphic ? withPlace(item.graphic) : null}, location.origin);
  const picked = byId('sgPicked');
  if (item) {
    const who = sgName(sgPick);
    picked.innerHTML = `${esc(who ? `${who} · ${item.label}` : item.label)}<small>${esc(item.text)}</small>`;
  } else picked.textContent = 'Pick a graphic below';
  byId('sgTake').disabled = !item;
  byId('sgEdit').disabled = !item;
}

function sgList(element, items, scope, team, id, empty) {
  if (!items.length) { element.innerHTML = `<p class="empty">${esc(empty)}</p>`; return; }
  element.innerHTML = items.map(item => {
    const selected = sgPick && sgPick.scope === scope && sgPick.key === item.key && (scope === 'team' || (sgPick.team === team && sgPick.id === id));
    return `<div class="sgItem ${selected ? 'sel' : ''}" data-key="${esc(item.key)}" role="button" tabindex="0" aria-pressed="${Boolean(selected)}">
      <div class="what"><small>${esc(item.label)}</small><strong>${esc(item.text)}</strong></div><button type="button" class="primary" data-take>Take</button></div>`;
  }).join('');
  $$('.sgItem', element).forEach(row => {
    const pick = {scope, key: row.dataset.key, team, id};
    const choose = () => { sgPick = pick; renderStatGraphics(true); };
    row.onclick = choose;
    row.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); } };
    $('[data-take]', row).onclick = event => { event.stopPropagation(); sgPick = pick; renderStatGraphics(true); sgTake(pick); };
  });
}

function renderStatGraphics(force = false) {
  if (!liveDoc.ready || !statsDoc.ready) return;
  const stats = statsDoc.doc;
  const hoops = stats.sport === 'basketball';
  byId('sgNotice').hidden = hoops;
  byId('sgBody').hidden = !hoops;
  if (!hoops) {
    setText('sgNoticeText', 'Stat graphics are for basketball for now. Switch the stat keeper to basketball to use them.');
    return;
  }
  if (byId('tab-statgfx').hidden && !force) return;
  const teams = L().teams;
  const photosReady = [...sgPhotos.values()].filter(Boolean).length;
  const key = JSON.stringify([statsDoc.packet.session, statsDoc.packet.revision, teams.map(t => [t.name, t.short, t.color]), sgPeriod(), sgPlayer, sgPick, photosReady]);
  if (!force && key === sgKey) return;
  sgKey = key;

  setText('sgInfo', `${stats.events.length} plays logged${L().sport !== 'basketball' ? ' · scorebug is on football' : ''}`);
  if (sgPlayer && !sgRoster(sgPlayer.team, sgPlayer.id)) { sgPlayer = null; shared.set('sgPlayer', null); }
  if (sgPick?.scope === 'player' && !sgRoster(sgPick.team, sgPick.id)) sgPick = null;

  const box = boxScore('basketball', stats);
  byId('sgPlayers').innerHTML = [0, 1].map(team => {
    const players = stats.teams[team]?.players || [];
    const pts = id => box.teams[team].players.find(p => p.player.id === id)?.line.pts ?? 0;
    return `<div class="sgTeam" style="--c:${esc(teams[team].color)}"><h3>${esc(teams[team].name)}</h3><div class="chips">${players.length
      ? players.map(p => `<button type="button" data-team="${team}" data-id="${esc(p.id)}" aria-pressed="${sgPlayer?.team === team && sgPlayer?.id === p.id}"><b>${esc(p.num)}</b><span>${esc(p.name)}</span><small>${pts(p.id)}</small></button>`).join('')
      : '<span class="muted">No roster yet. Add players in the stat keeper.</span>'}</div></div>`;
  }).join('');
  $$('#sgPlayers [data-id]').forEach(b => {
    b.onclick = () => {
      sgPlayer = {team: Number(b.dataset.team), id: b.dataset.id};
      shared.set('sgPlayer', sgPlayer);
      sgPick = {scope: 'player', key: 'line', ...sgPlayer};
      renderStatGraphics(true);
    };
  });

  const player = sgPlayer && sgRoster(sgPlayer.team, sgPlayer.id);
  setText('sgPlayerTitle', player ? `#${player.num} ${player.name}`.trim() : 'Player graphics');
  sgList(byId('sgPlayerList'), player ? sgItems('player', sgPlayer.team, sgPlayer.id) : [], 'player', sgPlayer?.team, sgPlayer?.id,
    player ? 'No stats for this player yet.' : 'Tap a player to see their graphics.');
  sgList(byId('sgTeamList'), sgItems('team'), 'team', undefined, undefined, 'Team graphics show up once plays are logged.');
  sgSendPreview();
}

// Where stat graphics show: out from the team's end of the scorebug, or above
// the bug. Team graphics (both teams) can't come from one side.
let sgPlace = shared.get('sgPlace', 'team') === 'bug' ? 'bug' : 'team';
const withPlace = graphic => ({...graphic, place: sgPlace === 'team' && !(graphic.type === 'player' && graphic.side >= 0) ? 'bug' : sgPlace});
function renderSgPlace() { $$('#sgPlace [data-place]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.place === sgPlace))); }
byId('sgPlace').onclick = event => {
  const place = event.target.closest('[data-place]')?.dataset.place;
  if (!place) return;
  sgPlace = place;
  shared.set('sgPlace', place);
  renderSgPlace();
  renderStatGraphics(true);
};
renderSgPlace();
async function sgTake(pick) {
  await statsDoc.poll(); // newest numbers before locking them in
  let item = sgFind(pick);
  if (item && pick.scope === 'player') {
    const ref = sgRoster(pick.team, pick.id)?.photo;
    if (ref && !validImage(ref) && !sgPhotos.get(ref)) {
      const data = await photoData(ref);
      if (data) sgPhotos.set(ref, data);
      item = sgFind(pick);
    }
  }
  if (!item) { toast('That graphic isn’t available anymore. The stats changed.', 'error'); renderStatGraphics(true); return; }
  const seconds = Number(byId('sgSeconds').value) || 0;
  shared.set('sgSeconds', seconds);
  const who = sgName(pick);
  change(d => { d.graphic = {...withPlace(item.graphic), id: uid(), until: seconds > 0 ? serverNow() + seconds * 1000 : 0}; },
    `${who ? who + ' · ' : ''}${item.label} is live`);
}

byId('sgSeconds').value = shared.get('sgSeconds', 8) || '';
byId('sgTake').onclick = () => { if (sgPick) sgTake(sgPick); };
byId('sgClear').onclick = () => clearGraphic();
byId('sgEdit').onclick = () => {
  const item = sgFind(sgPick);
  if (!item) return;
  draft = {kicker: '', subtitle: '', number: '', stat: '', photo: '', image: '', rows: [], ...copy(item.graphic)};
  loadDraftForm();
  shared.set('lower', draft);
  setTab('graphics');
  toast('Loaded into the Graphics tab. Edit it, then take it live.');
};
byId('sgPreview').addEventListener('load', () => setTimeout(sgSendPreview, 300));

// ── Full-screens ────────────────────────────────────────────────────────────
// Pick a full-screen, see it in the preview, then Take. With "Wipe in and
// out" on, the full-screen goes up (and comes down) while a wipe covers the
// screen. The numbers are locked in at Take, like stat graphics.
const fsDrafts = defaultFullDrafts();
for (const [kind, saved] of Object.entries(shared.get('full', {}) || {})) if (fsDrafts[kind]) Object.assign(fsDrafts[kind], saved);
let fsKind = fsDrafts[local.get('fsKind', 'matchup')] ? local.get('fsKind', 'matchup') : 'matchup';
let fsSize = shared.get('fsSize', 'full') === 'lower' ? 'lower' : 'full';
// Every full-screen has a lower-third version.
const fsLower = () => fsKind === 'halftime' || (fsSize === 'lower' && LOWER_KINDS.includes(fsKind));
const fsPhotos = new Map();
const fsLabel = kind => FULL_KINDS.find(([k]) => k === kind)?.[1] || 'Full-screen';
const saveFs = () => { shared.set('full', fsDrafts); local.set('fsKind', fsKind); };
const fsDraft = () => fsDrafts[fsKind];
const pid = p => p.id || `${p.num}|${p.name}`;

function fsPhoto(ref) {
  if (!ref) return '';
  if (validImage(ref)) return ref;
  if (fsPhotos.has(ref)) return fsPhotos.get(ref);
  fsPhotos.set(ref, '');
  photoData(ref).then(data => { if (data) { fsPhotos.set(ref, data); fsSendPreview(); } });
  return '';
}
// This game's roster from the stat keeper, or the team's saved roster.
function fsRoster(side) {
  const sport = L().sport;
  const stats = statsDoc.doc;
  if (stats && stats.sport === sport && stats.teams[side]?.players.length) return stats.teams[side].players;
  return savedRoster(L().teams[side], sport)?.players || [];
}
const fsLineupSide = () => (fsDrafts.lineup.side === 1 ? 1 : 0);
const fsPickKey = () => `${L().sport}:${fsLineupSide()}`;
function fsPicked() {
  const roster = fsRoster(fsLineupSide());
  return (fsDrafts.lineup.picks[fsPickKey()] || []).map(id => roster.find(p => pid(p) === id)).filter(Boolean);
}
// The lineup game the Up next graphic shows: the one picked, else the next one.
function fsUpEntry() {
  if (!gamesDoc.ready) return null;
  return GL().lineup.find(e => e.id === fsDrafts.upnext.game) || nextEntry();
}
function fsBuild() {
  const draft = fsDraft();
  const ctx = {live: L(), stats: statsDoc.doc};
  switch (fsKind) {
    case 'matchup': { const full = matchupFull(draft, L().sport, serverNow()); return fsLower() ? {...full, mode: 'lower'} : full; }
    case 'upnext': {
      const entry = fsUpEntry();
      const teams = entry ? [entry.left, entry.right].map(id => { const {libId, ...team} = cleanTeam(libTeam(id) || {name: 'Team', short: ''}); return team; }) : L().teams.map(t => { const {libId, ...team} = cleanTeam(t); return team; });
      // Headline default: "Boys basketball" when both teams share it (the logos already say who).
      const [a, b] = entry ? [entry.left, entry.right].map(libTeam) : [];
      const tag = a && b && teamTag(a) === teamTag(b) ? teamTag(a) : '';
      const full = upNextFull(draft, teams, entry?.sport || L().sport, serverNow(), {title: tag || entry?.title || '', startTime: entry?.time || ''});
      return fsLower() ? {...full, mode: 'lower'} : full;
    }
    case 'final': return finalFull(draft, L());
    case 'halftime': return halftimeFull(draft, L());
    default: return fsBuildKind(draft, ctx);
  }
}
function fsBuildKind(draft, ctx) {
  const full = fsBuildOne(draft, ctx);
  return fsLower() ? {...full, mode: 'lower'} : full;
}
function fsBuildOne(draft, ctx) {
  switch (fsKind) {
    case 'keys': return keysFull(draft);
    case 'lineup': return lineupFull(draft, fsPicked().map(p => ({...p, photo: fsPhoto(p.photo)})), L().sport);
    case 'stats': return statsFull(draft, ctx);
    default: return leadersFull(draft, ctx);
  }
}
let fsFrame = 0;
function fsSendPreview() {
  cancelAnimationFrame(fsFrame);
  fsFrame = requestAnimationFrame(() => {
    if (!liveDoc.ready || !statsDoc.ready) return;
    byId('fsPreview').contentWindow?.postMessage({studioPreviewFull: fsBuild()}, location.origin);
  });
}

byId('fsKind').innerHTML = FULL_KINDS.map(([kind, label]) => `<button type="button" data-kind="${kind}">${esc(label)}</button>`).join('');
byId('fsKind').onclick = event => {
  const kind = event.target.closest('[data-kind]')?.dataset.kind;
  if (!kind || kind === fsKind) return;
  fsKind = kind;
  saveFs();
  renderFullTab(true);
};
const setField = (id, value) => { const input = byId(id); if (document.activeElement !== input) input.value = value ?? ''; };

function fsRenderState(now) {
  const full = L().full;
  const up = fullUp(full, now);
  const state = byId('fsState');
  setText(state, up ? `ON AIR · ${fsLabel(full.kind).toUpperCase()}${full.mode === 'lower' ? ' (LOWER THIRD)' : ''}` : 'OFF AIR');
  state.classList.toggle('live', up);
  byId('fsClear').disabled = !up;
}

function renderFullTab(force = false) {
  if (!liveDoc.ready || !statsDoc.ready) return;
  fsRenderState(serverNow());
  if (byId('tab-full').hidden && !force) return;
  const draft = fsDraft();
  const sport = L().sport;
  const teams = L().teams;
  const period = L().games[sport].period;
  $$('#fsKind [data-kind]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.kind === fsKind)));
  const canLower = LOWER_KINDS.includes(fsKind);
  $$('#fsSize [data-size]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.size === (fsLower() ? 'lower' : 'full'))));
  byId('fsSizeLower').disabled = !canLower;
  $$('#fsSize [data-size="full"]').forEach(b => { b.disabled = fsKind === 'halftime'; });
  byId('fsWipeWrap').hidden = fsLower();
  setText('fsTake', fsLower() ? 'Take lower third' : 'Take full-screen');
  setText('fsSizeHint', fsLower()
    ? fsKind === 'halftime' ? 'A bigger scorebug along the bottom for halftime or a break: logos, records, names and scores, with the period and the game clock in the middle. It takes the scorebug\'s place while it\'s up; the scorebug comes back when you clear it. The score follows the scorebug.'
    : fsKind === 'matchup' ? 'Both teams in a panel along the bottom, for before the game or a break. It takes the scorebug\'s place while it\'s up; the scorebug comes back when you clear it.'
    : 'Same information in a panel along the bottom, over the game. The scorebug stays up (the panel sits above it); the banner and stat lower thirds step aside until you clear it. Numbers are locked in when you take it; take it again to update.'
    : `The scorebug, banner and lower thirds step aside while a full-screen is up and come back when you clear it. Numbers are locked in when you take it; take it again to update.`);
  $$('#tab-full [data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(fsKind); });
  setField('fsKicker', draft.kicker);
  setField('fsTitle', draft.title);
  setField('fsSub', draft.subtitle);
  byId('fsKicker').placeholder = {upnext: 'Coming up next', matchup: 'Tonight', lineup: teams[fsLineupSide()].name, keys: draft.side >= 0 ? teams[draft.side].name : 'Optional',
    stats: autoKicker(period) || 'Halftime', leaders: autoKicker(period) || 'Halftime', final: autoKicker(period) || 'Final', halftime: autoKicker(period) || 'Halftime'}[fsKind];
  byId('fsTitle').placeholder = {matchup: 'Region 5 · Week 9', lineup: 'Starting Lineup', keys: 'Keys to the Game', stats: 'Team Stats', leaders: 'Game Leaders', upnext: '', final: 'Optional', halftime: 'Optional'}[fsKind];

  if (fsKind === 'upnext') {
    const lineup = gamesDoc.ready ? GL().lineup : [];
    const entry = fsUpEntry();
    options(byId('fsUpGame'), [['', 'Next game in the lineup'], ...lineup.map(e => [e.id, `${entryLabel(e)}${e.time ? ' · ' + e.time : ''}`])], fsDrafts.upnext.game);
    setText('fsUpHint', entry ? `Shows ${entryLabel(entry)}. Teams, logos and records come from the saved teams; the headline defaults to the teams' level (like Boys basketball).`
      : lineup.length ? 'No game after the one on the scorebug. Pick one, or add it in Setup → Teams → Tonight\'s games.' : 'Add games in Setup → Teams → Tonight\'s games first.');
    byId('fsTitle').placeholder = (() => { const [a, b] = entry ? [entry.left, entry.right].map(libTeam) : []; return (a && b && teamTag(a) === teamTag(b) && teamTag(a)) || entry?.title || 'Boys basketball'; })();
    byId('fsKicker').placeholder = 'Coming up next';
  }
  if (fsKind === 'matchup' || fsKind === 'upnext') {
    const m = fsDraft();
    const entryTime = fsKind === 'upnext' ? fsUpEntry()?.time || '' : '';
    byId('fsClock').value = m.clock || 'off';
    setField('fsStart', m.startTime || entryTime);
    setField('fsClockLabel', m.clockLabel);
    byId('fsClockLabel').placeholder = CLOCK_LABEL[sport] || 'Starts in';
    byId('fsStartWrap').hidden = m.clock !== 'start';
    byId('fsClockLabel').closest('label').hidden = !m.clock || m.clock === 'off';
    setText('fsClockHint', m.clock === 'start'
      ? (m.startTime ? 'Counts down live on air until the start time, then reads "Starting soon". Change the time, then take it again.' : 'Pick the start time to show the countdown.')
      : m.clock === 'game' ? 'Shows the scorebug\'s game clock as it runs: set it to the pregame time and start it, or let the scoreboard feed it.' : '');
  }
  if (fsKind === 'lineup' || fsKind === 'keys') {
    const entries = fsKind === 'lineup' ? [[0, teams[0].name], [1, teams[1].name]] : [[-1, 'Both teams'], [0, teams[0].name], [1, teams[1].name]];
    options(byId('fsSide'), entries, fsKind === 'lineup' ? fsLineupSide() : draft.side);
  }
  if (fsKind === 'lineup') {
    const side = fsLineupSide();
    const roster = fsRoster(side);
    const max = LINEUP_MAX[sport];
    const picks = fsDrafts.lineup.picks[fsPickKey()] || [];
    setText('fsLineupHint', sport === 'basketball'
      ? 'Up to 5 players, shown as photo cards (player photos come from the roster).'
      : 'Up to 12 players, shown as a list. Pick in the order you want them shown.');
    setText('fsPickLabel', `${teams[side].name} ${sport} roster`);
    setText('fsPickCount', `${picks.length} of ${max} picked`);
    byId('fsPicks').innerHTML = roster.length
      ? roster.map(p => {
        const order = picks.indexOf(pid(p));
        return `<button type="button" data-pid="${esc(pid(p))}" aria-pressed="${order >= 0}">${order >= 0 ? `<i>${order + 1}</i>` : ''}<b>${esc(p.num)}</b><span>${esc(p.name)}</span><small>${esc(p.pos || '')}</small></button>`;
      }).join('')
      : `<p class="muted">No ${sport} roster for ${esc(teams[side].name)}. Load the teams on the Teams tab or add a roster in the Team builder.</p>`;
    $$('#fsPicks [data-pid]').forEach(b => {
      b.onclick = () => {
        const key = fsPickKey();
        const list = (fsDrafts.lineup.picks[key] || []).filter(id => roster.some(p => pid(p) === id));
        const at = list.indexOf(b.dataset.pid);
        if (at >= 0) list.splice(at, 1);
        else if (list.length >= max) { toast(`A lineup holds ${max} players. Unpick one first.`, 'error'); return; }
        else list.push(b.dataset.pid);
        fsDrafts.lineup.picks[key] = list;
        saveFs();
        renderFullTab(true);
      };
    });
  }
  if (fsKind === 'keys') {
    const box = byId('fsPoints');
    if (!box.children.length) {
      box.innerHTML = Array.from({length: 5}, (_, i) => `<label>Key ${i + 1}<input data-point="${i}" maxlength="140" placeholder="${i === 0 ? 'Win the turnover battle' : ''}"></label>`).join('');
      $$('[data-point]', box).forEach(input => {
        input.oninput = () => { fsDrafts.keys.points[Number(input.dataset.point)] = input.value; saveFs(); fsSendPreview(); };
      });
    }
    $$('[data-point]', box).forEach(input => { if (document.activeElement !== input) input.value = fsDrafts.keys.points[Number(input.dataset.point)] || ''; });
  }
  const stats = statsDoc.doc;
  const sameSport = stats.sport === sport;
  const plays = sameSport ? stats.events.length : 0;
  const score = L().games[sport].score;
  byId('fsShowLine').checked = fsDrafts.stats.showLine !== false;
  setText('fsStatsHint', !sameSport ? `The stat keeper is on ${stats.sport}, so this shows the ${sport} score only.`
    : plays ? `Score from the scorebug (${score[0]}–${score[1]}), team stats from the stat keeper (${plays} plays).`
      : 'No plays logged yet, so this shows the score only.');
  setText('fsLeadersHint', !sameSport ? `The stat keeper is on ${stats.sport}. Switch it to ${sport} for leaders.`
    : plays ? `The top player in each category for each team, from the stat keeper (${plays} plays).` : 'Leaders show up once plays are logged in the stat keeper.');
  fsSendPreview();
}

for (const [id, field] of [['fsKicker', 'kicker'], ['fsTitle', 'title'], ['fsSub', 'subtitle']]) {
  byId(id).oninput = () => { fsDraft()[field] = byId(id).value; saveFs(); fsSendPreview(); };
}
byId('fsSide').onchange = () => { fsDraft().side = Number(byId('fsSide').value); saveFs(); renderFullTab(true); };
byId('fsClock').onchange = event => { fsDraft().clock = event.target.value; saveFs(); renderFullTab(true); };
byId('fsStart').oninput = event => { fsDraft().startTime = event.target.value; saveFs(); renderFullTab(true); };
byId('fsUpGame').onchange = event => { fsDrafts.upnext.game = event.target.value; fsDrafts.upnext.startTime = ''; saveFs(); renderFullTab(true); };
byId('fsClockLabel').oninput = event => { fsDraft().clockLabel = event.target.value; saveFs(); fsSendPreview(); };
byId('fsShowLine').onchange = event => { fsDrafts.stats.showLine = event.target.checked; saveFs(); fsSendPreview(); };
byId('fsPickClear').onclick = () => { fsDrafts.lineup.picks[fsPickKey()] = []; saveFs(); renderFullTab(true); };
byId('fsSize').onclick = event => {
  const size = event.target.closest('[data-size]')?.dataset.size;
  if (!size || event.target.closest('button').disabled) return;
  fsSize = size;
  shared.set('fsSize', fsSize);
  renderFullTab(true);
};
byId('fsWipe').checked = shared.get('fsWipe', true);
byId('fsWipe').onchange = event => shared.set('fsWipe', event.target.checked);
byId('fsPreview').addEventListener('load', () => setTimeout(fsSendPreview, 300));

async function fsTake() {
  await statsDoc.poll(); // newest numbers before locking them in
  if (fsKind === 'lineup') {
    for (const p of fsPicked()) {
      if (p.photo && !validImage(p.photo) && !fsPhotos.get(p.photo)) {
        const data = await photoData(p.photo);
        if (data) fsPhotos.set(p.photo, data);
      }
    }
  }
  const full = fsBuild();
  if (fsKind === 'lineup' && !full.players.length) { toast('Pick the players for the lineup first.', 'error'); return; }
  if (fsKind === 'keys' && !full.points.length) { toast('Type at least one key first.', 'error'); return; }
  const wipe = byId('fsWipe').checked && full.mode !== 'lower';
  const id = uid();
  await change(d => {
    const t = wipe ? newTransition(d.style, serverNow(), full.side, uid()) : null;
    d.full = {...full, id, showAt: t ? coverAt(t) : serverNow(), hideAt: 0};
    if (t) d.transition = t;
  }, `${fsLabel(fsKind)} is live`);
}
function fsClear() {
  const wipe = byId('fsWipe').checked;
  return change(d => {
    if (!d.full) return false;
    if (!wipe || d.full.mode === 'lower' || !fullUp(d.full, serverNow())) { d.full = null; return; }
    const t = newTransition(d.style, serverNow(), d.full.side ?? -1, uid());
    d.transition = t;
    d.full.hideAt = coverAt(t);
  });
}
byId('fsTake').onclick = fsTake;
byId('fsClear').onclick = fsClear;
byId('monitorClearFull').onclick = fsClear;

// ── Backup & restore ────────────────────────────────────────────────────────
// One JSON file with every document. From the online version it also pulls
// in player photos and turns image links back into the images themselves, so
// the OBS version (which has no server) gets everything.
async function inlineImages(value, cache = new Map()) {
  if (Array.isArray(value)) return Promise.all(value.map(item => inlineImages(item, cache)));
  if (value && typeof value === 'object') {
    const entries = await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await inlineImages(v, cache)]));
    return Object.fromEntries(entries);
  }
  if (typeof value === 'string' && /^\/api\/img\/[A-Za-z0-9_-]+$/.test(value)) {
    if (!cache.has(value)) {
      cache.set(value, fetch(value).then(r => (r.ok ? r.blob() : null)).then(blob => blob && new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      })).catch(() => ''));
    }
    return (await cache.get(value)) || '';
  }
  return value;
}
async function makeBackup() {
  if (LOCAL) return exportAll();
  const docs = {live: liveDoc.doc, ticker: tickerDoc.doc, library: libraryDoc.doc, stats: statsDoc.doc, games: gamesDoc.doc, drafts: draftsDoc.doc};
  const refs = new Set(JSON.stringify(docs).match(/photo:[a-z0-9-]{6,40}/g) || []);
  for (const ref of refs) {
    const doc = await getDoc(ref).catch(() => null);
    if (doc) docs[ref] = doc;
  }
  return {app: 'broadcast-studio', version: 1, exportedAt: new Date().toISOString(), docs: await inlineImages(docs)};
}
let backupText = '';
async function readyBackup() {
  setText('backupInfo', 'Gathering…');
  const backup = await makeBackup();
  backupText = JSON.stringify(backup);
  setText('backupInfo', `${Object.keys(backup.docs).length} items · ${(backupText.length / 1e6).toFixed(1)} MB`);
  return backupText;
}
byId('backupOpen').onclick = () => { setText('backupInfo', ''); byId('backupText').value = ''; byId('backupDialog').showModal(); };
byId('backupSave').onclick = async () => {
  try { download(`broadcast-studio-backup-${new Date().toISOString().slice(0, 10)}.json`, await readyBackup(), 'application/json'); }
  catch (error) { fail(error); }
};
byId('backupCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(await readyBackup()); toast('Backup copied. Paste it into Restore on the other copy.'); }
  catch (error) { fail(new Error('Could not copy. Use Save backup file instead.')); }
};
byId('backupRestore').onclick = async () => {
  try {
    const file = byId('backupFile').files[0];
    const text = file ? await file.text() : byId('backupText').value.trim();
    if (!text) { toast('Pick a backup file or paste one first.', 'error'); return; }
    const backup = JSON.parse(text);
    if (!await confirmBox('Restore this backup?', 'Saved teams, rosters, photos, games and the scorebug here are replaced with the backup.', 'Restore')) return;
    if (LOCAL) {
      const count = await importAll(backup, {replace: true});
      toast(`Restored ${count} items. Reloading…`);
    } else {
      const order = ['library', 'games', 'stats', 'ticker', 'drafts', 'live'];
      for (const [key, doc] of Object.entries(backup.docs)) {
        if (!key.startsWith('photo:')) continue;
        // Photos are write-once: save under the same key if it isn't here yet.
        if (await getDoc(key).catch(() => null)) continue;
        const target = new Doc(key, {onChange() {}});
        target.packet = {session: liveDoc.packet.session, revision: 0, doc: {}};
        await target.commit(d => { Object.assign(d, doc); });
      }
      for (const key of order) {
        const doc = backup.docs[key];
        const target = {library: libraryDoc, games: gamesDoc, stats: statsDoc, ticker: tickerDoc, drafts: draftsDoc, live: liveDoc}[key];
        if (doc && target) await target.commit(d => { Object.keys(d).forEach(k => delete d[k]); Object.assign(d, doc); });
      }
      toast('Restored. Reloading…');
    }
    setTimeout(() => location.reload(), 900);
  } catch (error) { fail(error instanceof SyntaxError ? new Error("That isn't a Broadcast Studio backup.") : error); }
};

// ── Transitions & OBS ───────────────────────────────────────────────────────
// More than one window can be open on this computer (say the Simple view in an
// OBS dock and the full panel in a second, bigger dock). They share the game,
// but only one of them reads ScoreSight and fills the OBS text sources: the
// first one opened. If it closes, the next one takes over.
var obsLead = !navigator.locks;
if (navigator.locks) {
  navigator.locks.request('broadcast-studio-obs-lead', () => new Promise(() => {
    obsLead = true;
    if (obs.state === 'on') { textOut.reset(); scoreSightIn?.prime().catch(() => {}); }
  })).catch(() => { obsLead = true; });
}
let wipeSide = local.get('wipeSide', -1);
// In OBS mode the dock also sends the scorebug to the graphics through OBS.
const obs = new ObsLink(() => {
  renderObs();
  if (obs.state !== 'on') breaks?.reset();
  if (breaksReady) { renderBreaksCard(); renderBreakRow(); }
  if (obs.state === 'on') { obsSender?.reset(); publishObs(); if (obsLead) { textOut.reset(); textOut.update(liveDoc.doc, serverNow()); scoreSightIn?.prime().catch(() => {}); } }
}, LOCAL ? {events: (1 << 2) | GENERAL_EVENTS | INPUT_EVENTS, onEvent: (type, data) => { obsSender?.hear(type, data); if (obsLead) scoreSightIn?.hear(type, data); }} : {});

// OBS text sources: fill them from the scorebug (Canva scoreboard), and in
// OBS mode read ScoreSight's text sources into the scoreboard feed.
let textSettings = (() => {
  const saved = local.get('textOut', {});
  const base = defaultTextSettings();
  return {...base, ...saved, names: {...base.names, ...(saved.names || {})}};
})();
const textOut = createTextOut(obs, () => textSettings);
setInterval(() => { if (liveDoc.ready && obsLead) textOut.update(liveDoc.doc, serverNow()); }, 250);
function saveTextSettings() { local.set('textOut', textSettings); textOut.reset(); renderTextOut(); }
function renderTextOut() {
  byId('textOutOn').checked = textSettings.enabled;
  byId('textOutLeft').value = textSettings.leftIs;
  if (document.activeElement !== byId('textOutMark')) byId('textOutMark').value = textSettings.timeoutMark;
  setText('textOutState', textSettings.enabled ? (obs.state === 'on' ? 'FILLING' : 'WAITING FOR OBS') : 'OFF');
  byId('textOutState').classList.toggle('live', textSettings.enabled && obs.state === 'on');
  const box = byId('textOutNames');
  if (!box.childElementCount) {
    box.replaceChildren(...TEXT_FIELDS.map(([id, label]) => {
      const field = document.createElement('label');
      field.textContent = label;
      const input = document.createElement('input');
      input.dataset.field = id;
      input.maxLength = 60;
      input.oninput = () => { textSettings.names[id] = input.value; local.set('textOut', textSettings); textOut.reset(); };
      field.append(input);
      return field;
    }));
  }
  $$('#textOutNames input').forEach(input => { if (document.activeElement !== input) input.value = textSettings.names[input.dataset.field] || ''; });
}
byId('textOutOn').onchange = event => { textSettings.enabled = event.target.checked; saveTextSettings(); };
byId('textOutLeft').onchange = event => { textSettings.leftIs = event.target.value; saveTextSettings(); };
byId('textOutMark').oninput = event => { textSettings.timeoutMark = event.target.value || '●'; local.set('textOut', textSettings); textOut.reset(); };
byId('textOutCheck').onclick = async () => {
  try {
    const {missing, found} = await textOut.check();
    setText('textOutResult', missing.length ? `${found} found · not in OBS: ${missing.join(', ')}` : `All ${found} sources found`);
  } catch (error) { fail(new Error('Connect OBS first (Style → OBS connection).')); }
};
renderTextOut();

let ssPrefix = local.get('ssPrefix', 'SS ');
byId('ssPrefix').value = ssPrefix;
byId('ssPrefix').oninput = event => { ssPrefix = event.target.value; local.set('ssPrefix', ssPrefix); };
var scoreSightIn = LOCAL ? createScoreSightIn(obs, () => ({enabled: true, prefix: ssPrefix}),
  values => liveDoc.ready && change(d => applyFeed(d, values, serverNow()) || false).catch(() => {})) : null;
var obsSender = LOCAL ? createSender(obs, () => (liveDoc.ready && tickerDoc.ready
  ? {live: liveDoc.doc, ticker: tickerDoc.doc, revision: `${liveDoc.packet.revision}.${tickerDoc.packet.revision}`} : null)) : null;
function publishObs() { obsSender?.publish(); }
async function fireWipe(scene) {
  let t = null;
  const ok = await change(d => { t = newTransition(d.style, serverNow(), wipeSide, uid()); d.transition = t; });
  if (!ok || !t || !scene) return;
  // Switch OBS when the wipe covers the screen.
  setTimeout(() => obs.setScene(scene).catch(fail), Math.max(0, coverAt(t) - serverNow()));
}
function renderWipeCard() {
  const teams = L().teams;
  setText('wipeSide0', teams[0].short || 'Left');
  setText('wipeSide1', teams[1].short || 'Right');
  $$('#wipeSide [data-side]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.side) === wipeSide)));
}
byId('wipeSide').onclick = event => {
  const side = event.target.closest('[data-side]')?.dataset.side;
  if (side === undefined) return;
  wipeSide = Number(side);
  local.set('wipeSide', wipeSide);
  renderWipeCard();
};
byId('wipeGo').onclick = () => fireWipe();
byId('wTest').onclick = () => fireWipe();

function renderObs() {
  const on = obs.state === 'on';
  if (byId('textOutState')) renderTextOut();
  const label = {on: 'CONNECTED', connecting: 'CONNECTING', error: 'NOT CONNECTED', off: 'NOT CONNECTED'}[obs.state];
  setText('obsState', label + (on && obs.current ? ` · ${obs.current}` : ''));
  byId('obsState').classList.toggle('live', on);
  setText('obsChip', on ? 'OBS' : 'OBS OFF');
  byId('obsChip').classList.toggle('live', on);
  byId('obsChip').title = obs.state === 'error' ? obs.error : '';
  byId('obsConnect').disabled = obs.state === 'connecting';
  byId('obsDisconnect').disabled = obs.state === 'off' || obs.state === 'error';
  byId('obsSceneBox').hidden = !on;
  byId('wipeHint').hidden = on;
  const box = byId('obsScenes');
  const signature = JSON.stringify([obs.scenes, obs.current]);
  if (box.dataset.sig !== signature) {
    box.dataset.sig = signature;
    box.replaceChildren(...obs.scenes.map(name => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.setAttribute('aria-pressed', String(name === obs.current));
      button.title = `Wipe, and switch OBS to ${name} while the wipe covers the screen`;
      button.onclick = () => fireWipe(name);
      return button;
    }));
  }
}
byId('obsUrl').value = local.get('obsUrl', 'ws://127.0.0.1:4455');
byId('obsPassword').value = local.get('obsPassword', '');
byId('obsAuto').checked = local.get('obsAuto', LOCAL);
byId('obsAuto').onchange = event => local.set('obsAuto', event.target.checked);
async function connectObs(quiet = false) {
  const url = byId('obsUrl').value.trim() || 'ws://127.0.0.1:4455';
  local.set('obsUrl', url);
  local.set('obsPassword', byId('obsPassword').value);
  renderObsLinks();
  try {
    await obs.connect(url, byId('obsPassword').value);
    if (!quiet) toast(`OBS connected · ${obs.scenes.length} scenes`);
  } catch {
    if (!quiet) toast(obs.error || 'Could not connect to OBS.', 'error');
  }
}
byId('obsConnect').onclick = () => connectObs();
byId('obsDisconnect').onclick = () => obs.close();
if (byId('obsAuto').checked) connectObs(true);

// Wipe style, speed and studio logo save right away.
byId('wStyle').onchange = event => change(d => { d.style.wipe = event.target.value; }, 'Wipe style saved');
byId('wSpeed').onchange = event => change(d => { d.style.wipeSpeed = event.target.value; }, 'Wipe speed saved');
byId('wBrand').onchange = async event => {
  try {
    const data = await readImage(event.target.files[0], {maxWidth: 720, maxHeight: 300, type: 'image/png'});
    await change(d => { d.style.brandLogo = data; }, 'Studio logo saved');
  } catch (error) { fail(error); }
  event.target.value = '';
};
byId('wBrandClear').onclick = () => change(d => { d.style.brandLogo = ''; }, 'Studio logo removed');
function renderTransitionStyle() {
  const style = L().style;
  if (document.activeElement !== byId('wStyle')) byId('wStyle').value = style.wipe || 'slash';
  if (document.activeElement !== byId('wSpeed')) byId('wSpeed').value = style.wipeSpeed || 'normal';
  const preview = byId('wBrandPreview');
  preview.hidden = !validImage(style.brandLogo);
  if (validImage(style.brandLogo) && preview.getAttribute('src') !== style.brandLogo) preview.src = style.brandLogo;
  byId('wBrandClear').disabled = !style.brandLogo;
}

// ── Ticker tab ──────────────────────────────────────────────────────────────
let tickerDirty = false;
const markTickerDirty = () => { tickerDirty = true; setText('tickerDirty', 'Unsaved changes'); };
byId('tickerForm').addEventListener('input', markTickerDirty);
byId('tLeagues').innerHTML = Object.entries(LEAGUES).map(([key, league]) => `<label class="check"><input type="checkbox" value="${key}"> ${league.label}${key.includes('top25') ? ' (ranked only)' : ''}</label>`).join('');

function gameRow(game = {}) {
  const tr = document.createElement('tr');
  const cell = (key, cls = '', max = 30) => `<td><input class="${cls}" data-k="${key}" maxlength="${max}" value="${esc(game[key] ?? '')}"></td>`;
  tr.innerHTML = `${cell('league', 'lg', 12)}${cell('away')}${cell('awayScore', 's', 3)}${cell('home')}${cell('homeScore', 's', 3)}${cell('status', '', 16)}
    <td><input type="checkbox" data-k="show" ${game.show === 'no' ? '' : 'checked'}></td><td><button type="button" class="ghost" aria-label="Remove">✕</button></td>`;
  $('button', tr).onclick = () => { tr.remove(); markTickerDirty(); };
  return tr;
}
function sheetRow(sheet = {}) {
  const row = document.createElement('div');
  row.className = 'sheetRow';
  row.innerHTML = `<input data-k="label" placeholder="Label (AHSAA)" maxlength="20" value="${esc(sheet.label || '')}"><input data-k="url" placeholder="https://docs.google.com/spreadsheets/d/…" value="${esc(sheet.url || '')}"><button type="button" class="ghost" aria-label="Remove">✕</button>`;
  $('button', row).onclick = () => { row.remove(); markTickerDirty(); };
  return row;
}
byId('tAddGame').onclick = () => { byId('tGames').tBodies[0].append(gameRow()); markTickerDirty(); };
byId('tAddSheet').onclick = () => { byId('tSheets').append(sheetRow()); markTickerDirty(); };

function renderTicker(force = false) {
  const t = tickerDoc.doc;
  if (!t) return;
  const toggle = byId('tickerToggle');
  toggle.setAttribute('aria-pressed', t.visible);
  toggle.textContent = t.visible ? '● Ticker ON AIR' : 'Ticker off — show';
  setText('tickerLive', t.visible ? 'On air' : 'Off');
  setText('monitorTicker', t.visible ? 'Hide' : 'Show');
  if (tickerDirty && !force) return;
  byId('tLayout').value = t.layout;
  byId('tCorner').value = t.corner;
  byId('tTitle').value = t.title;
  byId('tSeconds').value = t.secondsPerGame;
  byId('tAccent').value = t.accentColor;
  byId('tWinner').value = t.winnerColor;
  byId('tMargin').value = t.edgeMargin;
  byId('tEmpty').value = t.emptyMessage;
  byId('tLogos').checked = t.showLogos;
  byId('tRanks').checked = t.showRankings;
  byId('tRecords').checked = t.showRecords;
  byId('tUpcoming').checked = t.showUpcoming;
  byId('tHideEmpty').checked = t.hideWhenEmpty;
  byId('tLive').checked = t.includeLive;
  byId('tLiveLabel').value = t.liveLabel;
  byId('tTeams').value = (t.teams || []).join(', ');
  $$('#tLeagues input').forEach(i => { i.checked = t.leagues.includes(i.value); });
  byId('tGames').tBodies[0].replaceChildren(...t.games.map(gameRow));
  byId('tSheets').replaceChildren(...t.sheets.map(sheetRow));
  tickerDirty = false;
  setText('tickerDirty', '');
}
byId('tickerForm').onsubmit = event => {
  event.preventDefault();
  const games = [...byId('tGames').tBodies[0].rows].map(tr => {
    const game = {};
    $$('input', tr).forEach(i => { game[i.dataset.k] = i.type === 'checkbox' ? (i.checked ? '' : 'no') : i.value.trim(); });
    return game;
  }).filter(g => g.away || g.home);
  const sheets = $$('.sheetRow').map(r => ({label: $('[data-k=label]', r).value.trim(), url: $('[data-k=url]', r).value.trim()})).filter(s => s.url);
  tickerDoc.commit(t => {
    Object.assign(t, {
      layout: byId('tLayout').value, corner: byId('tCorner').value, title: byId('tTitle').value.trim() || 'SCORES',
      secondsPerGame: clamp(Number(byId('tSeconds').value) || 6, 2, 30), accentColor: byId('tAccent').value, winnerColor: byId('tWinner').value,
      edgeMargin: clamp(Number(byId('tMargin').value) || 0, 0, 200), emptyMessage: byId('tEmpty').value.trim(),
      showLogos: byId('tLogos').checked, showRankings: byId('tRanks').checked, showRecords: byId('tRecords').checked,
      showUpcoming: byId('tUpcoming').checked, hideWhenEmpty: byId('tHideEmpty').checked,
      includeLive: byId('tLive').checked, liveLabel: byId('tLiveLabel').value.trim() || 'THIS GAME',
      teams: byId('tTeams').value.split(',').map(s => s.trim()).filter(Boolean),
      leagues: $$('#tLeagues input:checked').map(i => i.value), games, sheets,
    });
  }).then(() => { tickerDirty = false; renderTicker(true); toast('Ticker saved'); }).catch(fail);
};
const toggleTicker = () => tickerDoc.commit(t => { t.visible = !t.visible; }).catch(fail);
byId('tickerToggle').onclick = toggleTicker;
byId('monitorTicker').onclick = toggleTicker;

// ── Teams tab ───────────────────────────────────────────────────────────────
const teamDrafts = [null, null];
let teamsDirty = false;

function teamEditor(i) {
  const t = teamDrafts[i];
  const box = document.createElement('div');
  box.className = 'sub teamEdit';
  box.style.setProperty('--team-color', t.color);
  const colorField = (key, label) => `<label>${label}<div class="colorPair"><input type="color" data-k="${key}" value="${esc(t[key])}"><input type="text" data-hex="${key}" value="${esc(t[key])}" maxlength="7"></div></label>`;
  box.innerHTML = `
    <div class="teamPreview" style="--t:${esc(t.color)};--td:${shade(t.color, 0.72)};--ti:${readable(t.color)};--ta:${esc(t.accent)}">${validImage(t.logo) ? `<img src="${esc(t.logo)}" alt="">` : ''}<strong>${esc(t.name)}</strong></div>
    <div class="grid2"><label>School / team name<input data-k="name" maxlength="40" value="${esc(t.name)}" required></label><label>Abbreviation<input data-k="short" maxlength="5" value="${esc(t.short)}" required></label></div>
    <div class="grid2"><label>Ranking<input data-k="rank" maxlength="3" value="${esc(t.rank)}" placeholder="—"></label><label>Record<input data-k="record" maxlength="12" value="${esc(t.record || '')}" placeholder="8-2"></label></div>
    <div class="grid2">${colorField('color', 'Main color')}${colorField('accent', 'Edge stripe color')}</div>
    <label>Logo<input type="file" data-logo accept="image/png,image/jpeg,image/webp,image/svg+xml"></label>
    <div class="row"><label class="check"><input type="checkbox" data-k="logoBacking" ${t.logoBacking ? 'checked' : ''}> White circle behind logo</label><button type="button" class="ghost" data-remove-logo ${t.logo ? '' : 'disabled'}>Remove logo</button></div>
    <div class="row"><select data-library aria-label="Saved team profiles"></select><button type="button" data-load>Load team</button><button type="button" data-save>Save team profile</button></div>
    <p class="hint" style="margin:6px 0 0">${esc(profileNote(i))}</p>`;
  $$('[data-k]', box).forEach(input => {
    input.oninput = () => {
      const key = input.dataset.k;
      t[key] = input.type === 'checkbox' ? input.checked : input.value;
      if (input.type === 'color') $(`[data-hex=${key}]`, box).value = input.value;
      teamsDirty = true;
      refreshPreview(box, t);
    };
  });
  $$('[data-hex]', box).forEach(input => {
    input.oninput = () => {
      const value = hexColor(input.value);
      if (!value) return;
      t[input.dataset.hex] = value;
      $(`[data-k=${input.dataset.hex}]`, box).value = value;
      teamsDirty = true;
      refreshPreview(box, t);
    };
  });
  $('[data-logo]', box).onchange = async event => {
    try {
      t.logo = await readImage(event.target.files[0], {maxWidth: 256, maxHeight: 256});
      teamsDirty = true;
      renderTeamEditors(false);
    } catch (error) { fail(error); }
  };
  $('[data-remove-logo]', box).onclick = () => { t.logo = ''; teamsDirty = true; renderTeamEditors(false); };
  const library = libraryDoc.doc?.teams || [];
  options($('[data-library]', box), library.length ? library.map(x => [x.id, x.name]) : [['', 'Library is empty']]);
  $('[data-load]', box).onclick = () => {
    const saved = library.find(x => x.id === $('[data-library]', box).value);
    if (saved) loadProfile(i, saved);
  };
  $('[data-save]', box).onclick = () => saveTeamToLibrary(t, i);
  return box;
}
function refreshPreview(box, t) {
  const preview = $('.teamPreview', box);
  preview.style.cssText = `--t:${t.color};--td:${shade(t.color, 0.72)};--ti:${readable(t.color)};--ta:${t.accent}`;
  $('strong', preview).textContent = t.name;
  box.style.setProperty('--team-color', t.color);
}
let teamsKey = '';
function renderTeamEditors(fromLive = true) {
  if (fromLive) {
    if (teamsDirty) return;
    const key = JSON.stringify([L().teams, (libraryDoc.doc?.teams || []).map(t => t.id), statsDoc.doc?.sport, statsDoc.doc?.teams.map(t => t.players.length)]);
    if (key === teamsKey) return;
    teamsKey = key;
    L().teams.forEach((team, i) => { teamDrafts[i] = copy(team); });
  }
  byId('teamEditors').replaceChildren(teamEditor(0), teamEditor(1));
}
function cleanTeam(t) {
  return {name: t.name.trim().slice(0, 60) || 'Team', short: (t.short.trim() || t.name.slice(0, 3)).toUpperCase().slice(0, 5), rank: String(t.rank || '').trim().slice(0, 3),
    record: String(t.record || '').trim().slice(0, 12), color: hexColor(t.color) || '#323a46', accent: hexColor(t.accent) || '#323a46', logo: t.logo || '', logoBacking: Boolean(t.logoBacking),
    // Which saved team this side was loaded from (several teams can share a school name).
    ...(t.libId ? {libId: String(t.libId).slice(0, 40)} : {})};
}
byId('teamForm').onsubmit = async event => {
  event.preventDefault();
  const before = copy(L().teams);
  // A side renamed by hand is no longer the saved team it was loaded from.
  const ok = await change(d => { d.teams = teamDrafts.map((t, i) => cleanTeam(sameName(t.name, before[i].name) ? t : {...t, libId: ''})); });
  if (!ok) return;
  teamsDirty = false;
  renderTeamEditors();
  const notes = [];
  for (const side of [0, 1]) {
    const team = L().teams[side];
    if (sameName(team.name, before[side].name)) continue; // only a side that got a different team
    try { notes.push(rosterMessage(await switchRoster(side, team, before[side]), team, side)); } catch (error) { fail(error); }
  }
  toast(['Teams applied.', ...notes.filter(Boolean)].join(' '));
};
// ── Team profiles ──
// A profile is a saved team (name, abbreviation, colors, logo, rank, record,
// sport / boys or girls / level) plus its saved roster. Rosters live in the
// library's roster list, linked to the team by id (see teams.js), so rosters
// saved from the stat keeper belong to the same profile.
const rosterSport = () => statsDoc.doc?.sport || L().sport;
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
// The saved roster for a scorebug side (its live team object).
const savedRoster = (liveTeam, sport = rosterSport()) => rosterFor(libraryDoc.doc, savedTeamFor(libraryDoc.doc, liveTeam, sport), sport);
function profileNote(i) {
  const players = statsDoc.doc?.teams[i]?.players.length || 0;
  const sport = rosterSport();
  return players
    ? `Save team profile also saves this side's ${players}-player ${sport} roster from the stat keeper.`
    : `No ${sport} roster on this side yet. Add one in the stat keeper's Rosters tab, then save the profile again.`;
}

// When a different team goes on a side, the stat keeper roster follows it:
// the new team's saved roster for this sport, or an empty roster if it has
// none. Asks first if plays are already logged for that side.
// Returns 'loaded' | 'cleared' | 'kept' | 'same'.
async function switchRoster(side, team, previous) {
  const current = statsDoc.doc?.teams[side]?.players || [];
  const same = team.libId || previous?.libId ? team.libId === previous?.libId : sameName(team.name, previous?.name);
  if (same && current.length) return 'same'; // same team: keep any unsaved roster edits
  const name = teamLabel(savedTeamFor(libraryDoc.doc, team, rosterSport()) || team);
  const roster = savedRoster(team);
  if (!roster && !current.length) return 'cleared';
  if (statsDoc.doc.events.some(e => e.team === side)) {
    const ok = await confirmBox(roster ? `Load ${name}'s roster?` : `Clear the ${side ? 'right' : 'left'} roster?`,
      `Plays are already logged for the ${side ? 'right' : 'left'} team in this stat game. ${roster ? 'Replacing' : 'Clearing'} its roster makes those plays show as "Unknown player".`,
      roster ? 'Load roster' : 'Clear roster');
    if (!ok) return 'kept';
  }
  await statsDoc.commit(s => { s.teams[side].players = roster ? copy(roster.players) : []; });
  return roster ? 'loaded' : 'cleared';
}
function rosterMessage(result, team, side) {
  const roster = savedRoster(team);
  const name = teamLabel(savedTeamFor(libraryDoc.doc, team, rosterSport()) || team);
  if (result === 'loaded') return `${name}'s ${roster.players.length}-player ${rosterSport()} roster is in the stat keeper`;
  if (result === 'cleared') return `No saved ${rosterSport()} roster for ${name}, so the ${side ? 'right' : 'left'} roster is empty`;
  if (result === 'kept') return `Roster on the ${side ? 'right' : 'left'} left as it was`;
  return '';
}

// "Today's game": pick a saved team for each side and load everything at once.
function renderGamePicker() {
  if (!liveDoc.ready) return;
  // Only teams that play the scorebug's sport (and "all sports" teams).
  const teams = (libraryDoc.doc?.teams || []).filter(t => playsSport(t, L().sport));
  const entries = teams.length ? teams.map(t => [t.id, teamLabel(t)]) : [['', `No saved ${L().sport} teams yet`]];
  [0, 1].forEach(side => {
    const select = byId('gsTeam' + side);
    const onBug = savedTeamFor(libraryDoc.doc, L().teams[side], L().sport);
    const keep = select.dataset.picked && teams.some(t => t.id === select.dataset.picked) ? select.dataset.picked : onBug?.id;
    options(select, entries, keep ?? entries[0][0]);
    byId('gsNote' + side).textContent = onBug ? `On the scorebug: ${teamLabel(onBug)}` : `On the scorebug: ${L().teams[side].name} (not a saved team)`;
  });
  byId('gsLoad').disabled = !teams.length;
}
[0, 1].forEach(side => { byId('gsTeam' + side).onchange = event => { event.target.dataset.picked = event.target.value; }; });
byId('gsLoad').onclick = async () => {
  const teams = libraryDoc.doc?.teams || [];
  const picks = [0, 1].map(side => teams.find(t => t.id === byId('gsTeam' + side).value));
  if (picks[0] && picks[1] && picks[0].id === picks[1].id) { toast('Pick two different teams.', 'error'); return; }
  for (const side of [0, 1]) if (picks[side]) await loadProfile(side, picks[side]);
  [0, 1].forEach(side => { delete byId('gsTeam' + side).dataset.picked; });
  renderGamePicker();
};
byId('gsBuilder').onclick = () => setTab('builder');

// ── Tonight's games ─────────────────────────────────────────────────────────
// Queue games ahead; one click archives the game on the scorebug (with its
// stats) and loads the next one: teams, rosters, fresh clock, fan page title.
const GL = () => gamesDoc.doc;
const libTeam = id => (libraryDoc.doc?.teams || []).find(t => t.id === id);
// "Homewood vs. Mountain Brook · Girls basketball" when both teams share the tag.
function entryLabel(entry, short = false) {
  const [a, b] = [entry.left, entry.right].map(libTeam);
  if (!a || !b) return [a, b].map(t => (t ? teamLabel(t) : 'Team not found')).join(' vs. ');
  const name = t => (short ? t.short || t.name : t.name);
  return teamTag(a) === teamTag(b) ? `${name(a)} vs. ${name(b)}${teamTag(a) ? ' · ' + teamTag(a) : ''}` : `${teamLabel(a)} vs. ${teamLabel(b)}`;
}
const formatTime = hhmm => { const [h, m] = hhmm.split(':').map(Number); return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
function previousEntry() {
  const lineup = GL()?.lineup || [];
  const at = lineup.findIndex(e => e.id === GL().current);
  return at > 0 ? lineup[at - 1] : null;
}
function nextEntry() {
  const lineup = GL()?.lineup || [];
  const at = lineup.findIndex(e => e.id === GL().current);
  return lineup[at + 1] || null;
}
function renderLineup() {
  if (!gamesDoc.ready || !liveDoc.ready) return;
  const {lineup, current} = GL();
  const next = nextEntry();
  byId('lineup').replaceChildren(...(lineup.length ? lineup.map((entry, i) => {
    const row = document.createElement('div');
    row.className = `luRow ${entry.id === current ? 'current' : ''} ${entry === next ? 'next' : ''}`;
    const teams = [entry.left, entry.right].map(libTeam);
    const shared = teams[0] && teams[1] && teamTag(teams[0]) === teamTag(teams[1]);
    row.innerHTML = `<span class="n">${i + 1}</span>
      <div class="what"><div class="teams">${teams.map((t, side) => `<span class="sw" style="--c:${esc(t?.color || '#666')}"></span><span>${esc(t ? (shared ? t.name : teamLabel(t)) : 'Team not found')}</span>${side ? '' : '<span class="vs">vs.</span>'}`).join('')}${shared && teamTag(teams[0]) ? `<span class="vs">· ${esc(teamTag(teams[0]))}</span>` : ''}</div>
      <small>${entry.time ? esc(formatTime(entry.time)) + ' · ' : ''}${esc(entry.title || (entry.sport === 'football' ? 'Football' : 'Basketball'))}</small></div>
      <div class="btns">${entry.id === current ? '<span class="tag">ON AIR</span>' : `<button type="button" class="${entry === next ? 'primary' : ''}" data-act="go">${GL().past.some(p => p.lineupId === entry.id) ? 'Go back to this game' : 'Go to this game'}</button>`}
        <button type="button" class="ghost" data-act="up" title="Move up" ${i ? '' : 'disabled'}>↑</button><button type="button" class="ghost" data-act="down" title="Move down" ${i < lineup.length - 1 ? '' : 'disabled'}>↓</button><button type="button" class="ghost" data-act="del" title="Remove">✕</button></div>`;
    const act = name => row.querySelector(`[data-act=${name}]`);
    if (act('go')) act('go').onclick = () => goToGame(entry);
    const move = by => gamesDoc.commit(d => { const at = d.lineup.findIndex(e => e.id === entry.id); const [x] = d.lineup.splice(at, 1); d.lineup.splice(at + by, 0, x); }).catch(fail);
    act('up').onclick = () => move(-1);
    act('down').onclick = () => move(1);
    act('del').onclick = () => gamesDoc.commit(d => { d.lineup = d.lineup.filter(e => e.id !== entry.id); if (d.current === entry.id) d.current = ''; }).catch(fail);
    return row;
  }) : [Object.assign(document.createElement('p'), {className: 'muted', textContent: 'No games lined up. Add tonight\'s games below.'})]));
  // Team pickers for the add form follow the chosen sport.
  const sport = byId('luSport').value;
  const teams = (libraryDoc.doc?.teams || []).filter(t => playsSport(t, sport));
  const entries = teams.length ? teams.map(t => [t.id, teamLabel(t)]) : [['', `No saved ${sport} teams yet`]];
  options(byId('luLeft'), entries);
  options(byId('luRight'), entries);
  const prev = previousEntry();
  const pb = byId('prevGame');
  pb.hidden = !prev;
  if (prev) pb.title = `Go back to ${entryLabel(prev)}`;
  const nb = byId('nextGame');
  nb.hidden = !next;
  if (next) { nb.textContent = `Next ▶ ${entryLabel(next, true)}`; nb.title = `Go to the next game: ${entryLabel(next)}`; }
  renderPastGames();
}
byId('luSport').onchange = () => renderLineup();
byId('lineupAdd').onsubmit = event => {
  event.preventDefault();
  const left = byId('luLeft').value, right = byId('luRight').value;
  if (!left || !right) { toast('Save the teams in Team builder first.', 'error'); return; }
  if (left === right) { toast('Pick two different teams.', 'error'); return; }
  const entry = {id: uid(), sport: byId('luSport').value, left, right, title: byId('luTitle').value.trim().slice(0, 80), time: byId('luTime').value || ''};
  gamesDoc.commit(d => { d.lineup.push(entry); }).then(() => { byId('luTitle').value = ''; byId('luTime').value = ''; toast('Game added'); }).catch(fail);
};
byId('nextGame').onclick = () => { const next = nextEntry(); if (next) goToGame(next); };
byId('prevGame').onclick = () => { const prev = previousEntry(); if (prev) goToGame(prev); };

function gameOnBug() {
  const live = L();
  const g = live.games[live.sport];
  const stats = statsDoc.doc;
  const events = stats?.sport === live.sport ? stats.events : [];
  const entry = GL().lineup.find(e => e.id === GL().current);
  return {live, g, stats, events, played: g.score.some(Boolean) || events.length > 0,
    title: entry?.title || `${live.teams[0].name} vs. ${live.teams[1].name}`};
}

const scoreLine = (teams, score, period) => `${teams[0].short} ${score[0]}, ${teams[1].short} ${score[1]}${period ? ' · ' + period : ''}`;
// A paused copy of the game on the scorebug, for Past games (and for coming back to it).
function snapshot(now) {
  const t = serverNow();
  const game = copy(now.g);
  game.game = {ms: remaining(now.g.game, t), end: 0};
  game.aux = {ms: remaining(now.g.aux, t), end: 0};
  return {id: uid(), lineupId: GL().current || '', at: Date.now(), sport: now.live.sport, title: now.title, period: now.g.period, score: [...now.g.score],
    teams: now.live.teams.map(team => ({name: team.name, short: team.short, color: team.color, ...(team.libId ? {libId: team.libId} : {})})),
    game, stats: now.events.length ? {teams: copy(now.stats.teams), events: copy(now.events)} : null};
}

// Go to a lineup game (picking up where it left off if it was already played)
// or reopen a past game. The game on the scorebug is saved to Past games first.
async function goToGame(entry) {
  const resume = GL().past.find(p => p.lineupId && p.lineupId === entry.id) || null;
  return switchGame({entry, resume});
}
function reopenGame(past) {
  const entry = past.lineupId ? GL().lineup.find(e => e.id === past.lineupId) || null : null;
  return switchGame({entry, resume: past});
}
async function switchGame({entry, resume}) {
  const sport = resume?.sport || entry.sport;
  // Saved teams: the lineup's, else the ones the past game was played with.
  const picks = [0, 1].map(side => libTeam(entry ? [entry.left, entry.right][side] : resume.teams[side].libId) || null);
  if (!resume && (!picks[0] || !picks[1])) { toast('One of those teams is no longer saved. Remove the game and add it again.', 'error'); return; }
  const label = entry ? entryLabel(entry) : resume.title;
  const now = gameOnBug();
  const ok = await confirmBox(resume ? `Back to ${label}?` : `Go to ${label}?`,
    (now.played ? `The game on the scorebug (${scoreLine(now.live.teams, now.g.score)}) is saved to Past games, and you can come back to it. ` : '') +
    (resume ? `This game picks up where it left off: ${scoreLine(resume.teams, resume.score, resume.period)}, with its clocks, fouls, timeouts and stats.`
      : 'The scorebug, clocks, fouls, timeouts and stat keeper start fresh with these two teams and their rosters.') + ' Graphics on air are cleared.',
    resume ? 'Go back to it' : 'Go to this game');
  if (!ok) return;
  try {
    const record = now.played ? snapshot(now) : null;
    await gamesDoc.commit(d => {
      if (record) d.past = d.past.filter(p => !(record.lineupId && p.lineupId === record.lineupId));
      if (resume) d.past = d.past.filter(p => p.id !== resume.id);
      if (record) d.past.unshift(record);
      d.past = d.past.slice(0, 40);
    });
    const rosters = picks.map(team => copy((team && rosterFor(libraryDoc.doc, team, sport)?.players) || []));
    await statsDoc.commit(s => {
      Object.assign(s, {...defaultStats(), sport, autoSend: s.autoSend});
      if (resume?.stats) { s.teams = copy(resume.stats.teams); s.events = copy(resume.stats.events); s.startedAt = Date.now(); }
      else rosters.forEach((players, side) => { s.teams[side].players = players; });
    });
    const okLive = await change(d => {
      d.sport = sport;
      const fresh = freshGame(sport, d.settings);
      d.games[sport] = resume ? {...fresh, ...(resume.game || {}), score: [...resume.score], period: resume.period || fresh.period} : fresh;
      d.banner = null; d.graphic = null; d.full = null;
      [0, 1].forEach(side => {
        const saved = picks[side];
        if (saved) {
          const {id, sport: _s, gender, level, ...team} = saved;
          d.teams[side] = cleanTeam({...d.teams[side], ...team, libId: id});
        } else if (resume) {
          const {libId, ...team} = resume.teams[side];
          d.teams[side] = cleanTeam({...d.teams[side], ...team});
          delete d.teams[side].libId;
        }
      });
      const title = entry?.title || resume?.title || '';
      if (title || d.fans) d.fans = {on: false, title: '', watchUrl: '', ...d.fans, ...(title ? {title} : {})};
      return NO_PLAYS;
    });
    if (!okLive) return;
    await gamesDoc.commit(d => { d.current = entry?.id || ''; });
    teamsKey = ''; renderTeamEditors(); renderGamePicker(); renderLibrary();
    toast(resume ? `Back on the scorebug: ${label}, ${scoreLine(resume.teams, resume.score, resume.period)}.`
      : `On the scorebug: ${label}. Rosters loaded (${rosters[0].length} and ${rosters[1].length} players).`);
  } catch (error) { fail(error); }
}

// ── Past games ──────────────────────────────────────────────────────────────
let pastOpen = null;
function renderPastGames() {
  const past = GL()?.past || [];
  byId('pastGames').replaceChildren(...(past.length ? past.map(game => {
    const row = document.createElement('div');
    row.className = 'listRow';
    const when = new Date(game.at).toLocaleString([], {weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
    const [a, b] = game.teams;
    row.innerHTML = `<div style="flex:1;min-width:0"><strong>${esc(a.short)} ${game.score[0]}, ${esc(b.short)} ${game.score[1]}</strong> <span class="muted">· ${esc(game.period)}</span><div class="muted">${esc(game.title)} · ${esc(when)}</div></div>
      <button type="button" data-act="reopen" title="Put this game back on the scorebug and stat keeper">Reopen</button>${game.stats ? '<button type="button" data-act="box">Box score</button><button type="button" data-act="csv">CSV</button>' : '<span class="muted">No stats kept</span>'}<button type="button" class="ghost" data-act="del" title="Delete">✕</button>`;
    const act = name => row.querySelector(`[data-act=${name}]`);
    if (game.stats) {
      act('box').onclick = () => openPast(game);
      act('csv').onclick = () => pastCsv(game);
    }
    act('reopen').onclick = () => reopenGame(game);
    act('del').onclick = async () => {
      if (!await confirmBox('Delete this game?', `${game.title}: its final and box score are removed for good.`, 'Delete')) return;
      gamesDoc.commit(d => { d.past = d.past.filter(x => x.id !== game.id); }).catch(fail);
    };
    return row;
  }) : [Object.assign(document.createElement('p'), {className: 'muted', textContent: 'Finished games land here, with their box scores, when you go to the next game.'})]));
}
const pastTeams = game => ({name: i => game.teams[i].name, short: i => game.teams[i].short, color: i => game.teams[i].color});
const pastStats = game => ({sport: game.sport, teams: game.stats.teams, events: game.stats.events});
function openPast(game) {
  pastOpen = game;
  setText('pastTitle', `${game.title} · ${game.teams[0].short} ${game.score[0]}, ${game.teams[1].short} ${game.score[1]}`);
  renderBoxScore(byId('pastBox'), pastStats(game), pastTeams(game), null);
  byId('pastDialog').showModal();
}
function pastCsv(game) {
  download(`box-score-${game.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${new Date(game.at).toISOString().slice(0, 10)}.csv`, boxCsv(pastStats(game), pastTeams(game)), 'text/csv');
}
byId('pastCsv').onclick = () => { if (pastOpen) pastCsv(pastOpen); };

async function loadProfile(side, saved) {
  const {id, sport, gender, level, ...team} = saved;
  const previous = copy(L().teams[side]);
  const ok = await change(d => { d.teams[side] = cleanTeam({...d.teams[side], ...team, libId: id}); });
  if (!ok) return;
  let result = 'kept';
  try { result = await switchRoster(side, L().teams[side], previous); } catch (error) { fail(error); }
  toast([`${teamLabel(saved)} is on the ${side ? 'right' : 'left'}.`, rosterMessage(result, L().teams[side], side)].filter(Boolean).join(' '));
  if (teamsDirty) { teamDrafts[side] = copy(L().teams[side]); renderTeamEditors(false); }
  else { teamsKey = ''; renderTeamEditors(); }
  renderLibrary();
}

function saveTeamToLibrary(t, side) {
  const {libId, ...team} = cleanTeam(t);
  const sport = rosterSport();
  const players = statsDoc.doc?.teams[side]?.players || [];
  let saved = null;
  libraryDoc.commit(lib => {
    // The saved team this side came from, else one with this name that plays this sport, else a new one.
    let existing = libId && lib.teams.find(x => x.id === libId);
    if (!existing) existing = savedTeamFor(lib, {name: team.name}, sport);
    if (existing && !playsSport(existing, sport)) existing = null;
    if (existing) Object.assign(existing, team);
    else { existing = {id: uid(), ...team, ...(lib.teams.some(x => sameName(x.name, team.name)) ? {sport} : {})}; lib.teams.push(existing); }
    sortTeams(lib.teams);
    saved = existing;
    if (players.length) {
      lib.rosters = lib.rosters || [];
      const roster = rosterFor(lib, existing, sport);
      if (roster) Object.assign(roster, {players: copy(players), name: team.name, teamId: existing.id});
      else lib.rosters.push({id: uid(), teamId: existing.id, name: team.name, sport, players: copy(players)});
    }
  }).then(async () => {
    if (saved && L().teams[side].libId !== saved.id) await change(d => { d.teams[side] = cleanTeam({...d.teams[side], libId: saved.id}); });
    toast(players.length ? `${teamLabel(saved)} saved with its ${players.length}-player ${sport} roster` : `${teamLabel(saved)} saved (no ${sport} roster on this side yet)`);
  }).catch(fail);
}
byId('swapTeams').onclick = async () => {
  const swapPair = list => [list[1], list[0]];
  const flip = n => (n === 0 ? 1 : n === 1 ? 0 : n);
  const ok = await change(d => {
    d.teams = swapPair(d.teams);
    for (const g of Object.values(d.games)) {
      g.score = swapPair(g.score); g.timeouts = swapPair(g.timeouts); g.possession = flip(g.possession);
      if (g.fouls) g.fouls = swapPair(g.fouls);
      if ('arrow' in g) g.arrow = flip(g.arrow);
      swapPlays(g);
    }
    if (d.banner) d.banner.side = flip(d.banner.side);
    if (d.graphic) d.graphic.side = flip(d.graphic.side ?? -1);
    return NO_PLAYS;
  }, 'Sides swapped');
  if (ok && statsDoc.doc && (statsDoc.doc.events.length || statsDoc.doc.teams.some(t => t.players.length))) {
    statsDoc.commit(s => {
      s.teams = swapPair(s.teams);
      s.events.forEach(e => { e.team = 1 - e.team; });
    }).catch(fail);
  }
  teamsDirty = false;
  renderTeamEditors();
};

function renderLibrary() {
  renderPresets();
  renderSavedBanners();
  builder?.refresh();
  renderGamePicker();
  if (liveDoc.ready) renderTeamEditors(!teamsDirty);
  // The saved-team list lives in the Team builder tab now.
  renderSerialProfiles();
}

// ── Style tab ───────────────────────────────────────────────────────────────
let styleDirty = false;
byId('styleForm').addEventListener('input', () => { styleDirty = true; });
function renderStyle() {
  if (styleDirty) return;
  const {style, settings} = L();
  byId('sLayout').value = style.layout; byId('sPosition').value = style.position; byId('sScale').value = style.scale;
  byId('sNames').value = style.names; byId('sNudgeX').value = style.nudgeX; byId('sNudgeY').value = style.nudgeY;
  byId('sGraphic').value = style.graphicPlacement; byId('sBanner').value = style.bannerSeconds;
  byId('sDark').value = style.dark; byId('sAccent').value = style.accent; byId('sPanel').value = style.panel || '#f2f4f7'; byId('sPoss').value = style.possColor || '#e3262f'; byId('sShot').value = style.shotColor || '#aeb8c6';
  byId('sRank').checked = style.showRank; byId('sRecords').checked = style.showRecords;
  byId('fMinutes').value = settings.football.minutes; byId('fTimeouts').value = settings.football.timeouts; byId('fPlay').value = settings.football.playClock;
  byId('bMinutes').value = settings.basketball.minutes; byId('bOT').value = settings.basketball.otMinutes || 4; byId('bTimeouts').value = settings.basketball.timeouts;
  byId('bShot').value = settings.basketball.shotClock; byId('bBonus').value = settings.basketball.bonusAt;
}
byId('styleForm').onsubmit = event => {
  event.preventDefault();
  const n = (id, min, max) => clamp(Math.round(Number(byId(id).value) || 0), min, max);
  change(d => {
    Object.assign(d.style, {
      layout: byId('sLayout').value, position: byId('sPosition').value, scale: n('sScale', 40, 200), names: byId('sNames').value,
      nudgeX: n('sNudgeX', -1920, 1920), nudgeY: n('sNudgeY', -1080, 1080), graphicPlacement: byId('sGraphic').value,
      bannerSeconds: n('sBanner', 0, 120), dark: byId('sDark').value, accent: byId('sAccent').value, panel: byId('sPanel').value, possColor: byId('sPoss').value, shotColor: byId('sShot').value,
      showRank: byId('sRank').checked, showRecords: byId('sRecords').checked,
    });
    Object.assign(d.settings.football, {minutes: n('fMinutes', 1, 30), timeouts: n('fTimeouts', 0, 9), playClock: n('fPlay', 5, 99)});
    Object.assign(d.settings.basketball, {minutes: n('bMinutes', 1, 30), otMinutes: n('bOT', 1, 10), timeouts: n('bTimeouts', 0, 9), shotClock: n('bShot', 5, 99), bonusAt: n('bBonus', 1, 20)});
  }, 'Style saved').then(ok => { if (ok) { styleDirty = false; builtSport = ''; render(); } });
};
byId('newGame').onclick = async () => {
  const sport = L().sport;
  if (!await confirmBox(`Start a new ${sport} game?`, 'Scores, clocks, timeouts, banner and graphic reset. Teams, colors, logos and style stay.', 'Reset game')) return;
  change(d => { d.games[sport] = freshGame(sport, d.settings); d.banner = null; d.graphic = null; }, 'New game ready');
};

// ── Fan page ───────────────────────────────────────────────────────────────
function renderFans() {
  const fans = L().fans || {on: false};
  byId('fansOn').checked = Boolean(fans.on);
  setText('fansState', fans.on ? 'ON' : 'OFF');
  byId('fansState').classList.toggle('live', Boolean(fans.on));
  if (document.activeElement !== byId('fansTitle')) byId('fansTitle').value = fans.title || '';
  if (document.activeElement !== byId('fansWatch')) byId('fansWatch').value = fans.watchUrl || '';
}
const fansChange = (fn, message) => change(d => { d.fans = {on: false, title: '', watchUrl: '', ...d.fans}; fn(d.fans); }, message);
byId('fansOn').onchange = event => fansChange(f => { f.on = event.target.checked; }, event.target.checked ? 'Fan page is on' : 'Fan page is off');
byId('fansTitle').onchange = event => fansChange(f => { f.title = event.target.value.trim().slice(0, 80); }, 'Fan page title saved');
byId('fansWatch').onchange = event => {
  const value = event.target.value.trim();
  if (value && !/^https:\/\/[^\s"'<>]+$/.test(value)) { toast('Use a full https:// link', 'error'); return; }
  fansChange(f => { f.watchUrl = value.slice(0, 300); }, value ? 'Watch link saved' : 'Watch link removed');
};
byId('fansCopy').onclick = () => copyText(byId('fansUrl').value, 'Fan page link');

function renderObsLinks() {
  if (LOCAL) {
    const target = {url: byId('obsUrl').value.trim() || 'ws://127.0.0.1:4455', password: byId('obsPassword').value};
    const localLinks = [
      ['Full overlay', 'Scorebug, banner, graphics, ticker, full-screens and wipes', overlayUrl('', '', target)],
      ['Scorebug + banner', 'Just the bug', overlayUrl('', 'bug,banner', target)],
      ['Graphics only', 'Lower thirds', overlayUrl('', 'graphic', target)],
      ['Ticker only', 'Score ticker', overlayUrl('', 'ticker', target)],
      ['Full-screens + wipes', 'Put it at the top of every scene (Add Existing), above the other overlay sources', overlayUrl('', 'full,wipe', target)],
      ['Live dock (Simple view)', 'OBS → Docks → Custom Browser Docks. The small panel you run the game from', new URL('/control?mode=obs&view=simple', location.origin).href],
      ['Setup window (full panel)', 'A second custom dock. Pull it out of the OBS window and make it as big as you like (or put it on another screen); it shares the game with the live dock', new URL('/control?mode=obs&view=full', location.origin).href],
    ];
    byId('obsLinks').replaceChildren(...localLinks.map(([name, hint, url]) => {
      const row = document.createElement('div');
      row.className = 'listRow';
      row.innerHTML = `<div style="min-width:160px"><strong>${esc(name)}</strong><div class="muted">${esc(hint)}</div></div><code>${esc(url.replace(/pw=[^&]*/, 'pw=…'))}</code><button type="button">Copy</button>`;
      $('button', row).onclick = () => copyText(url, name);
      return row;
    }));
    return;
  }
  const links = [
    ['Full overlay', 'Scorebug, banner, graphics, ticker, full-screens and wipes', overlayUrl(overlayKey)],
    ['Scorebug + banner', 'Just the bug', overlayUrl(overlayKey, 'bug,banner')],
    ['Graphics only', 'Lower thirds', overlayUrl(overlayKey, 'graphic')],
    ['Ticker only', 'Score ticker', overlayUrl(overlayKey, 'ticker')],
    ['Full-screens + wipes', 'Put it at the top of every scene (Add Existing), above the other overlay sources', overlayUrl(overlayKey, 'full,wipe')],
    ['Gamecast field', 'Virtual gamecast (put it below the scorebug)', new URL('/gamecast?output=1#key=' + overlayKey, location.origin).href],
    ['Gamecast control', 'Enter plays for the virtual gamecast', new URL('/gamecast', location.origin).href],
    ['Control panel dock', 'OBS → Docks → Custom Browser Docks', new URL('/control', location.origin).href],
    ['Phone (Mobile view)', 'Open it on your phone: just the clock, possession, score, timeouts and fouls', new URL('/mobile', location.origin).href],
    ['Stat keeper', 'For the stats laptop or tablet', new URL('/stats', location.origin).href],
  ];
  byId('obsLinks').replaceChildren(...links.map(([name, hint, url]) => {
    const row = document.createElement('div');
    row.className = 'listRow';
    row.innerHTML = `<div style="min-width:160px"><strong>${esc(name)}</strong><div class="muted">${esc(hint)}</div></div><code>${esc(url.replace(/#key=.*/, '#key=…'))}</code><button type="button">Copy</button>`;
    $('button', row).onclick = () => copyText(url, name);
    return row;
  }));
}

// ── Scoreboard (serial) tab ─────────────────────────────────────────────────
let mapping = local.get('serialMapping', {baud: 9600, start: '', end: '', length: 0, fields: {}});
const serialFields = () => [...FIELDS.common, ...FIELDS[L().sport]];
let lastFrame = [];
const changedAt = [];
const lastDecoded = {};
let frames = 0, rateTimer = 0;
const reader = new SerialReader(onFrame, onSerialState);
let serialConnected = false;
const clockTrack = {value: null, changedAt: 0, running: false};

function framing() { return {start: parseHex(mapping.start), end: parseHex(mapping.end), length: Number(mapping.length) || 0}; }
function saveMapping() { local.set('serialMapping', mapping); reader.setFraming(framing()); }

function renderSerial() {
  byId('serBaud').value = String(mapping.baud);
  byId('serStart').value = mapping.start;
  byId('serEnd').value = mapping.end;
  byId('serLength').value = mapping.length || '';
  byId('serApply').checked = local.get('serialApply', false);
  const body = byId('serMap').tBodies[0];
  body.replaceChildren(...serialFields().map(([key, label]) => {
    const f = mapping.fields[key] || {offset: '', length: 1, encoding: 'ascii'};
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${esc(label)}</td><td><input type="number" min="0" max="511" data-f="offset" value="${esc(f.offset)}" placeholder="—"></td>
      <td><input type="number" min="1" max="8" data-f="length" value="${esc(f.length)}"></td>
      <td><select data-f="encoding">${ENCODINGS.map(([v, l]) => `<option value="${v}" ${f.encoding === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td class="dec" id="dec-${key}">—</td>`;
    $$('[data-f]', tr).forEach(input => {
      input.onchange = () => {
        const next = {...(mapping.fields[key] || {offset: '', length: 1, encoding: 'ascii'})};
        next[input.dataset.f] = input.dataset.f === 'encoding' ? input.value : input.value === '' ? '' : Number(input.value);
        if (next.offset === '') delete mapping.fields[key]; else mapping.fields[key] = next;
        saveMapping();
        renderFrame();
      };
    });
    return tr;
  }));
  if (!SerialReader.supported()) {
    byId('serialSupport').textContent = 'This browser cannot read serial ports. Open the control panel in Chrome or Edge on a Windows or Mac laptop to import scoreboard data.';
    byId('serConnect').disabled = true;
  }
}
['serBaud', 'serStart', 'serEnd', 'serLength'].forEach(id => {
  byId(id).onchange = () => {
    mapping.baud = Number(byId('serBaud').value);
    mapping.start = byId('serStart').value.trim();
    mapping.end = byId('serEnd').value.trim();
    mapping.length = Number(byId('serLength').value) || 0;
    saveMapping();
  };
});
byId('serApply').onchange = event => { local.set('serialApply', event.target.checked); renderSerialChip(); };
byId('serConnect').onclick = async () => {
  try { await reader.connect({baud: mapping.baud, framing: framing()}); }
  catch (error) { if (error.name !== 'NotFoundError') toast('Could not open the port: ' + error.message, 'error'); }
};
byId('serDisconnect').onclick = () => reader.disconnect();

function onSerialState(state, detail) {
  serialConnected = state === 'connected';
  const chip = byId('serialState');
  chip.textContent = serialConnected ? 'CONNECTED' : state === 'error' ? 'ERROR' : 'NOT CONNECTED';
  chip.classList.toggle('active', serialConnected);
  byId('serConnect').disabled = serialConnected || !SerialReader.supported();
  byId('serDisconnect').disabled = !serialConnected;
  if (state === 'error') toast('Scoreboard: ' + detail, 'error');
  clearInterval(rateTimer);
  if (serialConnected) rateTimer = setInterval(() => { setText('serRate', `${frames} frames/sec`); frames = 0; }, 1000);
  else setText('serRate', '');
  renderSerialChip();
}
function renderSerialChip() {
  const on = serialConnected && byId('serApply').checked;
  byId('serialChip').hidden = !serialConnected;
  byId('serialChip').textContent = on ? 'SCOREBOARD → BUG' : 'SCOREBOARD (not sending)';
  byId('serialChip').classList.toggle('active', on);
}

let frameDrawAt = 0;
function onFrame(frame) {
  frames += 1;
  const now = Date.now();
  frame.forEach((b, i) => { if (lastFrame[i] !== b) changedAt[i] = now; });
  lastFrame = frame;
  if (now - frameDrawAt > 200) { frameDrawAt = now; renderFrame(); }
  if (liveDoc.ready && byId('serApply').checked) applyFrame(frame);
}

function renderFrame() {
  const now = Date.now();
  const mapped = new Set();
  Object.values(mapping.fields).forEach(f => { for (let i = 0; i < (f.length || 1); i++) mapped.add(Number(f.offset) + i); });
  byId('serFrame').innerHTML = lastFrame.map((b, i) => `<span data-i="${i}" class="${now - (changedAt[i] || 0) < 3000 ? 'hot' : ''} ${mapped.has(i) ? 'mapped' : ''}">${b.toString(16).padStart(2, '0')}</span>`).join('');
  setText('serAscii', 'ASCII: ' + lastFrame.map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '·')).join(''));
  if (!liveDoc.ready) return;
  for (const [key, , kind] of serialFields()) {
    const cell = byId('dec-' + key);
    const f = mapping.fields[key];
    if (!cell) continue;
    if (!f) { cell.textContent = '—'; continue; }
    const value = interpret(kind, decodeRaw(lastFrame, f));
    cell.textContent = value === null ? '?' : kind === 'clock' ? clockText(value, true) : String(value);
  }
}

// Scoreboard → scorebug. Only fields that changed since the last frame are
// written, and changes are batched into one save at most every 300 ms.
let pending = null, pendingTimer = 0;
function queue(apply) {
  pending = pending ? [...pending, apply] : [apply];
  if (!pendingTimer) pendingTimer = setTimeout(() => {
    const batch = pending; pending = null; pendingTimer = 0;
    changeGame((g, d) => { batch.forEach(fn => fn(g, d)); });
  }, 300);
}

function applyFrame(frame) {
  const values = {};
  for (const [key, , kind] of serialFields()) {
    const f = mapping.fields[key];
    if (!f) continue;
    const value = interpret(kind, decodeRaw(frame, f));
    if (value === null) continue;
    values[key] = value;
  }
  const changed = key => key in values && lastDecoded[key] !== values[key];
  const sport = L().sport;
  for (const i of [0, 1]) {
    if (changed('score' + i)) { const v = clamp(values['score' + i], 0, 299); queue(g => { g.score[i] = v; }); }
    if (changed('timeouts' + i)) { const v = clamp(values['timeouts' + i], 0, 9); queue(g => { g.timeouts[i] = v; }); }
    if (sport === 'basketball' && changed('fouls' + i)) { const v = clamp(values['fouls' + i], 0, 99); queue(g => { g.fouls[i] = v; }); }
  }
  if (changed('period')) { const v = values.period; queue(g => { g.period = v; }); }
  if (changed('aux')) {
    const ms = clamp(values.aux, 0, 99) * 1000;
    queue(g => { const now = serverNow(); g.aux = ms > 0 && lastDecoded.aux > values.aux ? {ms, end: now + ms} : {ms, end: 0}; });
  }
  if (sport === 'football') {
    if (changed('down') && values.down >= 1 && values.down <= 4) { const v = values.down; queue(g => { g.down = v; }); }
    if (changed('distance')) { const v = String(values.distance).slice(0, 6); queue(g => { g.distance = /^g/i.test(v) ? 'Goal' : v; }); }
    if (changed('ballOn')) { const v = String(values.ballOn).slice(0, 12); queue(g => { g.ballOn = v; }); }
    if (changed('poss0') || changed('poss1')) { const v = values.poss0 ? 0 : values.poss1 ? 1 : -1; queue(g => { g.possession = v; }); }
  } else if (changed('arrow0') || changed('arrow1')) {
    const v = values.arrow0 ? 0 : values.arrow1 ? 1 : -1; queue(g => { g.arrow = v; });
  }
  // Game clock: from a text field or minutes/seconds/tenths fields.
  let clockMs = 'clock' in values ? values.clock : null;
  if (clockMs === null && ('clockMin' in values || 'clockSec' in values)) {
    clockMs = ((values.clockMin || 0) * 60 + (values.clockSec || 0)) * 1000 + (values.clockTenths || 0) * 100;
  }
  if (clockMs !== null) trackClock(clockMs);
  Object.assign(lastDecoded, values);
}

function trackClock(ms) {
  const now = Date.now();
  if (clockTrack.value === null) { clockTrack.value = ms; clockTrack.changedAt = now; }
  if (ms !== clockTrack.value) {
    clockTrack.running = ms < clockTrack.value;
    clockTrack.value = ms;
    clockTrack.changedAt = now;
  } else if (now - clockTrack.changedAt > 1500) clockTrack.running = false;
  const g = G();
  const at = serverNow();
  const shown = remaining(g.game, at);
  const isRunning = running(g.game, at);
  const drift = Math.abs(shown - ms);
  if (clockTrack.running !== isRunning || drift > (clockTrack.running ? 1100 : 90)) {
    const runningNow = clockTrack.running;
    queue(game => { const t = serverNow(); game.game = runningNow ? {ms, end: t + ms} : {ms, end: 0}; });
  }
}

function renderSerialProfiles() {
  const profiles = libraryDoc.doc?.serialProfiles || [];
  options(byId('serProfiles'), profiles.length ? profiles.map(p => [p.id, p.name]) : [['', 'No saved mappings']]);
}
byId('serSaveProfile').onclick = () => {
  const name = byId('serProfileName').value.trim();
  if (!name) { toast('Name the mapping first (e.g. "Home gym FairPlay").', 'error'); return; }
  libraryDoc.commit(lib => {
    lib.serialProfiles = lib.serialProfiles || [];
    const existing = lib.serialProfiles.find(p => p.name === name);
    if (existing) Object.assign(existing, {mapping: copy(mapping)});
    else lib.serialProfiles.push({id: uid(), name, mapping: copy(mapping)});
  }).then(() => toast('Mapping saved')).catch(fail);
};
byId('serLoad').onclick = () => {
  const profile = (libraryDoc.doc?.serialProfiles || []).find(p => p.id === byId('serProfiles').value);
  if (!profile) return;
  mapping = copy(profile.mapping);
  byId('serProfileName').value = profile.name;
  saveMapping();
  renderSerial();
  toast(`Loaded ${profile.name}`);
};
byId('serExport').onclick = () => download('scoreboard-mapping.json', JSON.stringify(mapping, null, 2), 'application/json');
byId('serImport').onchange = async event => {
  try {
    const data = JSON.parse(await event.target.files[0].text());
    if (typeof data !== 'object' || !data.fields) throw new Error('That file is not a scoreboard mapping.');
    mapping = {baud: 9600, start: '', end: '', length: 0, ...data};
    saveMapping();
    renderSerial();
  } catch (error) { fail(error); }
  event.target.value = '';
};

// ── Scoreboard camera feed (ScoreSight) ────────────────────────────────────
const ROLE_LABELS = {
  homeScore: 'Home score', awayScore: 'Away score', clock: 'Game clock', period: 'Period', aux: 'Play / shot clock',
  homeFouls: 'Home fouls', awayFouls: 'Away fouls', homeTimeouts: 'Home timeouts', awayTimeouts: 'Away timeouts',
  down: 'Down', distance: 'Yards to go', ballOn: 'Ball on', homePoss: 'Home possession', awayPoss: 'Away possession',
};
const FOOTBALL_ONLY = new Set(['down', 'distance', 'ballOn', 'homePoss', 'awayPoss']);
const feedDefaults = () => ({enabled: false, homeSide: 1, last: {}, track: null, raw: {}, seenAt: 0});

function renderFeed() {
  const feed = {...feedDefaults(), ...(L().feed || {})};
  byId('feedEnabled').checked = feed.enabled;
  if (document.activeElement !== byId('feedHome')) byId('feedHome').value = String(feed.homeSide);
  const age = feed.seenAt ? Math.round((serverNow() - feed.seenAt) / 1000) : null;
  const live = age !== null && age < 10;
  const state = byId('feedState');
  state.textContent = !feed.seenAt ? 'NO DATA YET' : live ? (feed.enabled ? 'RECEIVING → BUG' : 'RECEIVING (not sending)') : 'NO RECENT DATA';
  state.classList.toggle('active', live && feed.enabled);
  setText('feedSeen', feed.seenAt ? `Last reading ${age < 2 ? 'just now' : age + 's ago'}` : '');
  const rows = Object.entries(feed.raw || {});
  const body = byId('feedValues').tBodies[0];
  const key = JSON.stringify([rows, L().sport]);
  if (body.dataset.key === key) return;
  body.dataset.key = key;
  body.innerHTML = rows.length ? rows.map(([name, text]) => {
    const role = roleOf(name);
    const target = !role ? '<span class="muted">Not used. Rename the box to match a field.</span>'
      : FOOTBALL_ONLY.has(role) && L().sport !== 'football' ? `<span class="muted">${ROLE_LABELS[role]} (football only)</span>`
      : (role === 'homeFouls' || role === 'awayFouls') && L().sport !== 'basketball' ? `<span class="muted">${ROLE_LABELS[role]} (basketball only)</span>`
      : esc(ROLE_LABELS[role]);
    return `<tr><td>${esc(name)}</td><td class="num">${esc(text)}</td><td>${target}</td></tr>`;
  }).join('') : '<tr><td colspan="3" class="muted">Nothing received yet. Point ScoreSight at the feed URL.</td></tr>';
}
setInterval(() => { if (liveDoc.ready) renderFeed(); }, 1000);
byId('feedEnabled').onchange = event => change(d => {
  // Start fresh so every current reading is applied right away.
  d.feed = {...feedDefaults(), ...(d.feed || {}), enabled: event.target.checked, last: {}, track: null};
}, event.target.checked ? 'ScoreSight now drives the scorebug' : 'ScoreSight stopped sending to the scorebug');
byId('feedHome').onchange = event => change(d => { d.feed = {...feedDefaults(), ...(d.feed || {}), homeSide: Number(event.target.value), last: {}}; });
byId('feedCopy').onclick = () => copyText(byId('feedUrl').value, 'Feed URL');

// ── Commercials ────────────────────────────────────────────────────────────
// Each commercial is an OBS scene with a video in it. Pressing one switches to
// that scene (under a wipe, with OBS's Fade, or as a cut), plays the video from
// the top, and switches back to the scene that was live when the video ends.
let breakSettings = cleanBreaks(shared.get('breaks', null));
let breakState = null;
const saveBreaks = () => shared.set('breaks', breakSettings);

// Use one of OBS's transitions for a switch, then put the usual one back.
async function borrowTransition(name, fn) {
  let previous = '';
  try {
    const current = await obs.request('GetCurrentSceneTransition');
    if (current.transitionName !== name) {
      await obs.request('SetCurrentSceneTransition', {transitionName: name});
      previous = current.transitionName;
    }
  } catch {}
  try { return await fn(); } finally {
    if (previous) setTimeout(() => obs.request('SetCurrentSceneTransition', {transitionName: previous}).catch(() => {}), name === 'Fade' ? 1500 : 400);
  }
}
async function goToScene(scene, how, after) {
  await borrowTransition(how === 'fade' ? 'Fade' : 'Cut', async () => {
    if (how === 'wipe') {
      let t = null;
      const ok = await change(d => { t = newTransition(d.style, serverNow(), wipeSide, uid()); d.transition = t; });
      if (!ok || !t) throw new Error('The wipe did not start.');
      await new Promise(resolve => setTimeout(resolve, Math.max(0, coverAt(t) - serverNow())));
    }
    await obs.setScene(scene);
    await after?.();
  });
}
var breaks = createBreaks(obs, {
  getSettings: () => breakSettings,
  goTo: goToScene,
  onChange: state => { breakState = state; renderBreakRow(); renderBreakState(); },
  onError: fail,
});
var breaksReady = true;
const playBreak = index => breaks.tap(index).catch(fail);
const endBreak = () => breaks.back().catch(fail);

function sceneOptions(selected) {
  const names = obs.scenes.slice();
  if (selected && !names.includes(selected)) names.unshift(selected);
  return `<option value="">Pick an OBS scene…</option>` + names.map(name =>
    `<option value="${esc(name)}"${name === selected ? ' selected' : ''}>${esc(name)}${obs.state === 'on' && !obs.scenes.includes(name) ? ' (not in OBS)' : ''}</option>`).join('');
}
function renderBreakState() {
  const chip = byId('breakState');
  if (!chip) return;
  chip.textContent = breakState ? `ON AIR · ${breakState.label.toUpperCase()}` : obs.state === 'on' ? 'READY' : 'NEEDS OBS';
  chip.classList.toggle('live', Boolean(breakState));
}
function renderBreaksCard(force = false) {
  byId('breakHow').value = breakSettings.how;
  byId('breakAuto').checked = breakSettings.auto;
  renderBreakState();
  const box = byId('breakSlots');
  const signature = JSON.stringify([breakSettings.slots.length, obs.scenes, obs.state === 'on']);
  if (!force && box.dataset.sig === signature) return;
  box.dataset.sig = signature;
  box.innerHTML = breakSettings.slots.length ? breakSettings.slots.map((slot, k) => `
    <div class="breakRow">
      <input data-k="${k}" data-f="label" value="${esc(slot.label)}" placeholder="Commercial ${k + 1}" maxlength="24" aria-label="Button label">
      <select data-k="${k}" data-f="scene" aria-label="OBS scene">${sceneOptions(slot.scene)}</select>
      <span class="muted breakFound" id="breakFound${k}"></span>
      <button type="button" class="ghost" data-play="${k}" title="Play it now">▶</button>
      <button type="button" class="ghost" data-rm="${k}" aria-label="Remove">✕</button>
    </div>`).join('')
    : '<p class="muted" style="margin:0">No commercials yet. Add one, then pick the OBS scene its video is in.</p>';
  byId('breakAdd').disabled = breakSettings.slots.length >= 8;
}
byId('breakHow').onchange = event => { breakSettings.how = event.target.value; saveBreaks(); };
byId('breakAuto').onchange = event => { breakSettings.auto = event.target.checked; saveBreaks(); };
byId('breakAdd').onclick = () => {
  breakSettings.slots.push({label: '', scene: ''});
  saveBreaks();
  renderBreaksCard(true);
  renderBreakRow();
};
byId('breakSlots').addEventListener('input', event => {
  const k = Number(event.target.dataset.k);
  const field = event.target.dataset.f;
  if (!field || !breakSettings.slots[k]) return;
  breakSettings.slots[k][field] = event.target.value.slice(0, field === 'label' ? 24 : 200);
  saveBreaks();
  renderBreakRow();
});
byId('breakSlots').addEventListener('click', event => {
  const rm = event.target.closest('[data-rm]');
  const play = event.target.closest('[data-play]');
  if (rm) {
    breakSettings.slots.splice(Number(rm.dataset.rm), 1);
    saveBreaks();
    renderBreaksCard(true);
    renderBreakRow();
  } else if (play) playBreak(Number(play.dataset.play));
});
byId('breakCheck').onclick = async () => {
  if (obs.state !== 'on') { toast('Connect OBS first (OBS connection, above).', 'error'); return; }
  let missing = 0;
  for (const [k, slot] of breakSettings.slots.entries()) {
    const out = byId('breakFound' + k);
    if (!slot.scene) { out.textContent = 'Pick a scene'; missing++; continue; }
    if (!obs.scenes.includes(slot.scene)) { out.textContent = 'Scene not in OBS'; missing++; continue; }
    const media = await findMedia(obs, slot.scene).catch(() => '');
    out.textContent = media ? `🎬 ${media}` : 'No video in this scene';
    if (!media) missing++;
  }
  toast(missing ? `${missing} commercial${missing === 1 ? '' : 's'} need attention.` : 'Every commercial has a scene and a video.', missing ? 'error' : undefined);
};

// ── Final score from the Simple view ──────────────────────────────────────
// Wipes in when "Wipe in and out" is on in Setup → Full-screens, like Take.
async function takeFinal() {
  const full = finalFull(fsDrafts.final, L());
  const wipe = byId('fsWipe').checked;
  await change(d => {
    const t = wipe ? newTransition(d.style, serverNow(), -1, uid()) : null;
    d.full = {...full, id: uid(), showAt: t ? coverAt(t) : serverNow(), hideAt: 0};
    if (t) d.transition = t;
  }, `${full.kicker} score is up`);
}

// Halftime bug from the Simple view: replaces the scorebug until cleared.
async function takeHalftime() {
  const full = halftimeFull(fsDrafts.halftime, L());
  await change(d => { d.full = {...full, id: uid(), showAt: serverNow(), hideAt: 0}; }, `${full.kicker} bug is up`);
}

// ── Starting lineups from the Simple view ──────────────────────────────────
// Uses the starters picked on Setup → Full-screens → Lineup for each team.
function lineupPicks(side) {
  const roster = fsRoster(side);
  return (fsDrafts.lineup.picks[`${L().sport}:${side}`] || []).map(id => roster.find(p => pid(p) === id)).filter(Boolean);
}
async function takeLineupLower(side) {
  const team = L().teams[side];
  const players = lineupPicks(side);
  if (!players.length) { toast(`Pick ${team.name}'s starters first: Setup ⚙ → Full-screens → Lineup.`, 'error'); return; }
  for (const p of players) {
    if (p.photo && !validImage(p.photo) && !fsPhotos.get(p.photo)) {
      const data = await photoData(p.photo);
      if (data) fsPhotos.set(p.photo, data);
    }
  }
  const full = {...lineupFull({...fsDrafts.lineup, side}, players.map(p => ({...p, photo: fsPhoto(p.photo)})), L().sport), mode: 'lower'};
  await change(d => { d.full = {...full, id: uid(), showAt: serverNow(), hideAt: 0}; }, `${team.short || team.name} starters are up`);
}

// ── Basketball gamecast (behind the scorebug) ──
function toggleGamecast() {
  const on = !(L().gamecast?.on === true);
  return change(d => { d.gamecast = {on}; }, on ? 'Gamecast is on' : 'Gamecast is off').catch(fail);
}
byId('gcToggle').onclick = () => toggleGamecast();
function renderGamecastCard(d) {
  const on = d.gamecast?.on === true;
  const hoops = d.sport === 'basketball';
  byId('gcToggle').textContent = on ? 'Turn the gamecast off' : 'Turn the gamecast on';
  byId('gcToggle').classList.toggle('primary', !on);
  byId('gcToggle').disabled = !hoops && !on;
  byId('gcSport').hidden = hoops;
  byId('gcChip').textContent = on && hoops ? 'ON AIR' : 'OFF';
  byId('gcChip').classList.toggle('live', on && hoops);
}

// ── Live desk ───────────────────────────────────────────────────────────────
// The Live tab with score buttons is one screen: game controls on the left
// (the same controls as the Simple view), the program and a grid of graphics
// in the middle, and the picked graphic's settings on the right. The settings
// are the regular editors from the Graphics and Setup pages, borrowed while
// they're shown here and put back when you leave.
var deskHomes = new Map();
var deskReady = false;
var deskPick = local.get('deskPick', 'banner');
const sectionOf = id => byId(id)?.closest('section.card');
const fullKindCard = (kind, title, sub) => ({
  id: kind, title, sub,
  nodes: () => [...byId('tab-full').children],
  open: () => { byId(`fsKind`).querySelector(`[data-kind="${kind}"]`)?.click(); renderFullTab(true); },
  take: () => { byId('fsTake').click(); },
  live: (d, now) => Boolean(d.full && d.full.kind === kind && fullUp(d.full, now)),
});
const DESK = [
  {id: 'banner', title: 'Banner', sub: 'Next to the scorebug', nodes: () => [sectionOf('bannerForm'), sectionOf('bnSave')],
    take: () => byId('bannerForm').requestSubmit(), live: (d, now) => Boolean(d.banner && (!d.banner.until || now < d.banner.until))},
  {id: 'lower', title: 'Lower third', sub: 'Player · compare · message', nodes: () => [byId('fromStats'), sectionOf('graphicType'), sectionOf('presets')],
    take: () => sectionOf('graphicType').querySelector('form')?.requestSubmit(), live: d => Boolean(d.graphic)},
  {id: 'statgfx', title: 'Stat graphic', sub: 'From the stat keeper', nodes: () => [...byId('tab-statgfx').children],
    open: () => renderStatGraphics(true), take: () => { if (!byId('sgTake').disabled) byId('sgTake').click(); }, live: d => Boolean(d.graphic)},
  fullKindCard('lineup', 'Starting lineup', 'Full screen or lower third'),
  fullKindCard('matchup', 'Matchup', 'Both teams'),
  fullKindCard('stats', 'Team stats', 'Score & stats'),
  fullKindCard('leaders', 'Leaders', 'Top players'),
  fullKindCard('upnext', 'Up next', 'Next game'),
  fullKindCard('final', 'Final score', 'Full screen'),
  fullKindCard('halftime', 'Halftime bug', 'In place of the scorebug'),
  fullKindCard('keys', 'Keys to the game', 'Three keys'),
  {id: 'ticker', title: 'Score ticker', sub: 'Other scores', nodes: () => [...byId('tab-ticker').children],
    take: () => byId('tickerToggle').click(), live: () => Boolean(tickerDoc.ready && tickerDoc.doc?.visible)},
  {id: 'gamecast', title: 'Gamecast', sub: 'No camera · basketball', nodes: () => [byId('gamecastCard')],
    take: () => toggleGamecast(), live: d => d.gamecast?.on === true && d.sport === 'basketball'},
  {id: 'wipe', title: 'Wipe & scenes', sub: 'Transition · OBS scenes', nodes: () => [byId('wipeCard')],
    take: () => byId('wipeGo').click(), live: (d, now) => Boolean(d.transition && now < d.transition.at + 2500)},
  {id: 'breaks', title: 'Commercials', sub: 'Play a break', nodes: () => [byId('breaksCard')], live: () => Boolean(breakState)},
];

function deskOn() {
  return document.body.classList.contains('liveTab') && !document.body.classList.contains('simpleView') && scoringMode === 'buttons';
}
function undock() {
  for (const [node, home] of deskHomes) home.replaceWith(node);
  deskHomes.clear();
}
function dockPick() {
  undock();
  const card = DESK.find(c => c.id === deskPick) || DESK[0];
  deskPick = card.id;
  const host = byId('deskSide');
  for (const node of card.nodes().filter(Boolean)) {
    const home = document.createComment('home');
    node.before(home);
    deskHomes.set(node, home);
    host.append(node);
  }
  setText('deskSideTitle', card.title);
  setText('deskSideSub', card.sub);
  card.open?.();
  renderDeskGrid();
}
function layoutDesk() {
  const on = deskOn();
  document.body.classList.toggle('desk', on);
  const simple = byId('simple');
  const monitor = document.querySelector('section.monitor');
  if (on) {
    simple.classList.add('inDesk');
    simple.style.zoom = '';
    simple.style.width = '';
    simple.style.minHeight = '';
    simple.classList.remove('sLand');
    if (simple.parentElement !== byId('deskGame')) byId('deskGame').append(simple);
    if (monitor.parentElement !== byId('deskMonitor')) byId('deskMonitor').append(monitor);
    dockPick();
    if (liveDoc.ready) renderSimple();
    requestAnimationFrame(sizeDesk);
  } else {
    undock();
    simple.classList.remove('inDesk');
    if (simple.parentElement !== byId('app')) byId('app').prepend(simple);
    if (monitor.parentElement !== document.querySelector('.workspace > aside')) document.querySelector('.workspace > aside').append(monitor);
  }
}
function sizeDesk() {
  const desk = byId('liveDesk');
  if (!document.body.classList.contains('desk')) return;
  desk.style.setProperty('--deskTop', Math.max(0, Math.round(desk.getBoundingClientRect().top + window.scrollY)) + 'px');
}
window.addEventListener('resize', sizeDesk);
function renderDeskGrid() {
  const grid = byId('gfxGrid');
  if (!grid || !document.body.classList.contains('desk') || !liveDoc.ready) return;
  const d = L();
  const now = serverNow();
  const html = DESK.map(card => {
    let live = false;
    try { live = card.live ? card.live(d, now) : false; } catch {}
    return `<button type="button" class="gfxCard${card.id === deskPick ? ' picked' : ''}${live ? ' onAir' : ''}" data-desk="${card.id}"${card.take ? ' title="Double-click to put it on air"' : ''}><b>${esc(card.title)}</b><small>${live ? '● ON AIR' : esc(card.sub)}</small></button>`;
  }).join('');
  if (grid.dataset.html !== html) { grid.dataset.html = html; grid.innerHTML = html; }
}
byId('gfxGrid').addEventListener('click', event => {
  const b = event.target.closest('[data-desk]');
  if (!b || b.dataset.desk === deskPick) return;
  deskPick = b.dataset.desk;
  local.set('deskPick', deskPick);
  dockPick();
});
byId('gfxGrid').addEventListener('dblclick', event => {
  const b = event.target.closest('[data-desk]');
  const card = b && DESK.find(c => c.id === b.dataset.desk);
  if (!card?.take) return;
  if (deskPick !== card.id) { deskPick = card.id; local.set('deskPick', deskPick); dockPick(); }
  card.take();
});
setInterval(renderDeskGrid, 500);

// ── Simple view ─────────────────────────────────────────────────────────────
// A narrow live panel for an OBS dock: clocks, period, score, timeouts, fouls,
// possession, status and banners. Everything else lives in the full panel
// (Setup), one click away. Saved per computer; on by default in OBS mode.
const SIMPLE_POINTS = {basketball: [1, 2, 3, -1], football: [6, 3, 2, 1, -1]};
const SIMPLE_PERIOD_LABEL = {PREGAME: 'Pre', HALF: 'Half', FINAL: 'Final'};
let simpleBuilt = '';
let simpleBannerSide = local.get('simpleBannerSide', 0);

// The Simple view's controls show in the OBS dock (Simple view) and in the
// left column of the Live tab.
function simpleShown() {
  return document.body.classList.contains('simpleView') || document.body.classList.contains('desk');
}

// ?view=simple or ?view=full in the address sets this window's view without
// changing the others (an OBS dock for live and a bigger one for setup).
// /mobile is the same page pinned to the Mobile view.
const VIEW_ASKED = location.pathname.startsWith('/mobile') ? 'mobile' : new URLSearchParams(location.search).get('view');
const VIEW_PIN = ['simple', 'full', 'mobile'].includes(VIEW_ASKED) ? VIEW_ASKED : '';
const IS_PHONE = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 500;
// The Mobile view is the Simple view with most of it hidden and the rest laid
// out for a thumb: game clock, possession, and each team's score, timeouts and
// fouls, one team above the other.
const isMobile = () => document.body.classList.contains('mobileView');
function setView(view) {
  document.body.classList.toggle('simpleView', view !== 'full');
  document.body.classList.toggle('mobileView', view === 'mobile');
  if (!VIEW_PIN) local.set('view', view);
  if (deskReady) layoutDesk();
  if (view !== 'full' && liveDoc.ready) renderSimple();
  keepAwake();
}
const setSimple = on => setView(on ? 'simple' : 'full');

// Keep the phone's screen on while it's running the game. The lock drops when
// the page is hidden, so it's asked for again when it comes back.
let wakeLock = null;
async function keepAwake() {
  if (!navigator.wakeLock) return;
  if (!isMobile()) { wakeLock?.release().catch(() => {}); wakeLock = null; return; }
  if (document.hidden || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* low battery, or it needs a tap first */ }
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('click', keepAwake);

// Fit the panel to the dock: pick the layout from the dock's shape, lay it out
// at a base size, then zoom so it fills the dock without scrolling.
function fitSimple() {
  const box = byId('simple');
  if (!document.body.classList.contains('simpleView') || box.classList.contains('inDesk') || !box.firstElementChild) return;
  if (isMobile()) {
    // Sized by CSS to fill the phone's screen.
    box.classList.remove('sLand');
    box.style.zoom = box.style.width = box.style.minHeight = '';
    return;
  }
  const W = window.innerWidth;
  const H = window.innerHeight;
  const land = W / H >= 1.2;
  box.classList.toggle('sLand', land);
  box.style.zoom = 1;
  box.style.minHeight = '';
  let base = land ? 600 : 380;
  box.style.width = base + 'px';
  if (land) {
    // Wider docks get a wider layout instead of empty bands on the sides.
    base = clamp(Math.round(box.offsetHeight * W / H), 560, 960);
    box.style.width = base + 'px';
  }
  const zoom = clamp(Math.min((W - 8) / base, (H - 4) / box.offsetHeight), 0.7, 3);
  box.style.zoom = zoom;
  // Any height left over goes to the rows, so there's no empty band at the bottom.
  box.style.minHeight = Math.floor((H - 4) / zoom) + 'px';
}
window.addEventListener('resize', () => fitSimple());

function buildSimple(d) {
  const sport = d.sport;
  const hoops = sport === 'basketball';
  const s = d.settings[sport];
  const range = n => Array.from({length: n + 1}, (_, k) => k);
  const pick = (key, i, n) => `<div class="segmented sPick" data-pick="${key}" data-team="${i}" role="group">${range(n).map(k => `<button type="button" data-value="${k}">${k}</button>`).join('')}</div>`;
  const team = i => `
    <div class="sTeam" id="sTeam${i}">
      <div class="sName"><b id="sName${i}"></b>${hoops ? `<span class="bonusTag" id="sBonus${i}" hidden>BONUS</span>` : ''}</div>
      <output class="readout sScore sEdit" id="sScore${i}" data-edit="score" data-team="${i}" title="Tap to type the score"></output>
      <div class="sPts">${SIMPLE_POINTS[sport].map(p => `<button type="button" data-s="points" data-team="${i}" data-by="${p}"${p < 0 ? ' class="minus"' : ''}>${p > 0 ? '+' + p : '−' + -p}</button>`).join('')}</div>
      <div class="sLine"><span>Timeouts</span>${pick('timeouts', i, s.timeouts)}</div>
      ${hoops ? `<div class="sLine"><span>Fouls</span>${pick('fouls', i, Math.max(s.bonusAt, 5))}</div>` : `<button type="button" class="sBall" data-s="ball" data-team="${i}" id="sBall${i}" title="This team has the ball">🏈 Ball</button>`}
    </div>`;
  const nudge = key => `<div class="nudge"><button type="button" data-s="nudge" data-key="${key}" data-by="1000" aria-label="Up one second">▲</button><button type="button" data-s="nudge" data-key="${key}" data-by="-1000" aria-label="Down one second">▼</button></div>`;
  const auxButtons = hoops
    ? `<button type="button" data-s="auxReset" data-kind="reset">${s.shotClock}</button><button type="button" data-s="auxGo" id="sAuxGo">Start</button>`
    : `<button type="button" data-s="auxReset" data-kind="40">${s.playClock}</button><button type="button" data-s="auxReset" data-kind="25">25</button><button type="button" data-s="auxGo" id="sAuxGo">Start</button>`;
  const football = hoops ? '' : `
    <div class="sDown"><div class="segmented" id="sDowns" role="group">${[1, 2, 3, 4].map(n => `<button type="button" data-s="down" data-down="${n}">${['1st', '2nd', '3rd', '4th'][n - 1]}</button>`).join('')}</div>
      <span class="muted">&amp;</span><output class="sDist sEdit" id="sDist" data-edit="distance" title="Tap to type yards to go"></output>
      <button type="button" data-s="dist" data-to="10">10</button><button type="button" data-s="dist" data-to="Goal">Goal</button></div>`;
  byId('simple').innerHTML = `
    <div class="sMobBar">
      <select id="sMobPeriod" aria-label="Period"></select>
      <button type="button" data-s="mobNext" id="sMobNext">Next →</button>
      <span class="sMobConn" id="sMobConn" role="status"></span>
      <button type="button" class="ghost" data-s="mobMore" title="Graphics, banners, commercials and the rest">More</button>
    </div>
    <div class="sHead">
      <button type="button" class="big" id="sBug" data-s="bug"></button>
      <div class="sPeriodRow"><div class="segmented" id="sPeriod" role="group" aria-label="Period"></div><button type="button" data-s="nextPeriod" title="Next period: resets the game clock${hoops ? ', shot clock and team fouls' : ''}"><span class="nx">Next </span>→</button></div>
      <span class="onair" id="sObs" title="The overlay in OBS gets updates through this connection">OBS</span>
      ${IS_PHONE ? '<button type="button" class="ghost" data-s="mobile" title="Just the clock, score, timeouts and fouls">Mobile</button>' : ''}
      <button type="button" class="ghost" data-s="full" id="sSetup" title="Teams, rosters, graphics, style and everything else">Setup ⚙</button>
    </div>
    <div class="sBody ${sport}">
      ${team(0)}
      <div class="sMid">
        <div class="sClock sGameClock"><div class="sAuxHead"><span class="label">Game</span><label class="sOnBug" title="Show the game clock on the scorebug. Off, the period shows big in its place. The next period turns it back on."><input type="checkbox" id="sShowClock" data-s="showClock"> On bug</label></div><div class="readWrap"><output class="readout sEdit" id="sGame" data-edit="game" title="Tap to type the time"></output>${nudge('game')}</div><button type="button" class="big primary" data-s="gameGo" id="sGameGo">Start</button></div>
        <div class="sClock sAuxClock"><div class="sAuxHead"><span class="label">${hoops ? 'Shot' : 'Play'}</span><label class="sOnBug" title="Show the ${hoops ? 'shot' : 'play'} clock on the scorebug. Off stays off even while ScoreSight sends readings; the next period or a reset turns it back on."><input type="checkbox" id="sAuxOn" data-s="auxOn"> On bug</label></div><div class="readWrap"><output class="readout sEdit" id="sAux" data-edit="aux" title="Tap to type seconds"></output>${nudge('aux')}</div><div class="sAuxBtns">${auxButtons}</div></div>
        <div class="sDeskOnly sClockMore"><button type="button" data-s="gameReset" title="Reset the game clock to a full period">Reset clock</button>${hoops ? '<label class="check"><input type="checkbox" id="sLinkAux" data-s="linkAux"> Shot clock stops with game clock</label>' : ''}</div>
        ${hoops ? '<div class="sPossRow"><span class="label">Poss.</span><div class="segmented" id="sPoss" role="group" aria-label="Possession"></div></div>' : ''}
        ${football}
        <div class="sStatus"><span class="label">Status</span><div class="row" id="sStatus"></div></div>
      </div>
      ${team(1)}
    </div>
    <div class="sBreak">
      <span class="label">Graphics</span>
      <div class="row sLineups"><button type="button" data-s="lineup" data-team="0" id="sLineup0"></button><button type="button" data-s="lineup" data-team="1" id="sLineup1"></button><button type="button" data-s="halftime" id="sHalftime" title="A bigger scorebug for halftime: logos, records, scores, the period and the clock">Halftime</button><button type="button" data-s="final" id="sFinal" title="The final score, full screen">Final</button>${hoops ? '<button type="button" data-s="gamecast" id="sGamecast" title="No camera? A full-screen gamecast behind the scorebug: a court that animates each basket, play-by-play, line score. It runs off your score, foul and timeout taps.">Gamecast</button>' : ''}<button type="button" class="ghost" data-s="fullClear" id="sFullClear">Clear</button></div>
      <div class="sAdGroup"><span class="label sBreakLabel">Break</span><div class="sAds" id="sAds"></div></div>
    </div>
    <div class="sBanners">
      <span class="label">Banner</span><div class="segmented sSide" id="sBannerSide" role="group" aria-label="Banner color"></div>
      <div class="sBannerBtns" id="sBannerBtns"></div>
      <button type="button" class="ghost" data-s="bannerClear" id="sBannerClear">Clear</button>
    </div>
    <form class="sEditor" id="sEditor" hidden><input id="sEditInput" autocomplete="off"><button class="primary">Set</button></form>`;
  simpleBuilt = sport + JSON.stringify([s.timeouts, s.bonusAt, s.shotClock, s.playClock]);
}

function renderSimple() {
  if (!simpleShown()) return;
  const d = L();
  const g = G();
  const s = d.settings[d.sport];
  if (simpleBuilt !== d.sport + JSON.stringify([s.timeouts, s.bonusAt, s.shotClock, s.playClock])) buildSimple(d);
  const hoops = d.sport === 'basketball';
  const bug = byId('sBug');
  bug.setAttribute('aria-pressed', d.bugVisible);
  bug.textContent = d.bugVisible ? '● Scorebug' : 'Scorebug off';
  d.teams.forEach((team, i) => {
    byId('sTeam' + i).style.setProperty('--team-color', team.color);
    setText('sName' + i, team.short || team.name);
    byId('sName' + i).title = team.name;
    setText('sScore' + i, g.score[i]);
    $$(`[data-pick][data-team="${i}"]`).forEach(group => {
      const value = g[group.dataset.pick][i];
      const top = group.lastElementChild;
      top.textContent = value > Number(top.dataset.value) ? value : top.dataset.value;
      $$('button', group).forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.value) === value || (b === top && value > Number(b.dataset.value)))));
    });
    if (hoops) byId('sBonus' + i).hidden = g.fouls[1 - i] < s.bonusAt;
  });
  buttons(byId('sPeriod'), PERIODS[d.sport].filter(p => !/^[34]OT$/.test(p) || p === g.period).map(p => [p, SIMPLE_PERIOD_LABEL[p] || p]), g.period, v => changeGame(game => { game.period = v; }));
  options(byId('sMobPeriod'), PERIODS[d.sport].map(p => [p, {PREGAME: 'Pregame', HALF: 'Halftime', FINAL: 'Final'}[p] || p]), g.period);
  const short = i => d.teams[i].short || d.teams[i].name;
  if (hoops) buttons(byId('sPoss'), [[0, '◀\uFE0E ' + short(0)], [-1, 'Off'], [1, short(1) + ' ▶\uFE0E']], g.arrow, v => changeGame(game => { game.arrow = Number(v); }));
  else [0, 1].forEach(i => byId('sBall' + i).setAttribute('aria-pressed', String(g.possession === i)));
  byId('sAuxOn').checked = g.showAux && !g.auxOff;
  byId('sShowClock').checked = g.showClock !== false;
  byId('sGame').closest('.sClock').classList.toggle('offBug', g.showClock === false);
  if (byId('sLinkAux')) byId('sLinkAux').checked = byId('linkAux').checked;
  byId('sAux').closest('.sClock').classList.toggle('offBug', !(g.showAux && !g.auxOff));
  if (!hoops) {
    $$('#sDowns [data-down]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.down) === g.down)));
    setText('sDist', g.distance);
  }
  buttons(byId('sStatus'), [...STATUSES[d.sport].map(x => [x, x]), ['CLEAR', 'Clear']], g.status, v => changeGame(game => { game.status = v !== 'CLEAR' && game.status !== v ? v : ''; }));
  if (simpleBannerSide >= 0 && !d.teams[simpleBannerSide]) simpleBannerSide = 0;
  buttons(byId('sBannerSide'), [[0, short(0)], [1, short(1)], [-1, 'Studio']], simpleBannerSide, v => { simpleBannerSide = Number(v); local.set('simpleBannerSide', simpleBannerSide); renderSimple(); });
  const saved = savedBanners();
  const quick = QUICK_BANNERS[d.sport];
  const signature = JSON.stringify([saved.map(b => [b.id, b.text]), quick, simpleBannerSide, d.teams.map(t => t.name)]);
  const box = byId('sBannerBtns');
  if (box.dataset.sig !== signature) {
    box.dataset.sig = signature;
    const team = simpleBannerSide >= 0 ? d.teams[simpleBannerSide].name.toUpperCase() : '…';
    box.innerHTML = saved.map((b, k) => `<button type="button" data-s="saved" data-k="${k}" class="saved">${esc(b.text.replace(/\{TEAM\}/g, team))}</button>`).join('')
      + quick.map(t => `<button type="button" data-s="quick" data-text="${esc(t)}">${esc(t.replace(/\{TEAM\}/g, team))}</button>`).join('');
  }
  [0, 1].forEach(i => {
    const b = byId('sLineup' + i);
    const n = lineupPicks(i).length;
    b.textContent = `${short(i)} starters${n ? '' : ' (none)'}`;
    b.title = n ? `Starting lineup lower third (${n} players)` : 'Pick the starters in Setup ⚙ → Full-screens → Lineup';
  });
  renderBreakRow();
  tickSimple();
  fitSimple();
}

function renderBreakRow() {
  const box = byId('sAds');
  if (!box || !simpleShown()) return;
  let html;
  const adName = (slot, k) => esc(slot.label || slot.scene || `Commercial ${k + 1}`);
  if (breakState?.phase === 'returning') {
    html = '<span class="sAdNow">Back to the game…</span>';
  } else if (breakState) {
    // While one plays, the others line up to follow it: tap to add, tap again to take out.
    const left = breakState.phase === 'playing' ? timeLeft(breakState) : '';
    const live = breakState.phase === 'playing' || breakState.phase === 'ended';
    html = breakSettings.slots.map((slot, k) => {
      if (k === breakState.index) return `<button type="button" class="sAdOn" aria-pressed="true" disabled>▶\uFE0E ${adName(slot, k)}${left ? ` <em>${left}</em>` : ''}</button>`;
      const at = breakState.queue.indexOf(k);
      return `<button type="button" data-s="ad" data-k="${k}"${at >= 0 ? ' class="sAdQueued" title="Lined up: tap to take it out"' : ' title="Line it up to play next"'}${slot.scene ? '' : ' disabled'}>${at >= 0 ? `<i>${at + 1}</i>` : '+ '}${adName(slot, k)}</button>`;
    }).join('')
      + (breakState.queue.length ? `<button type="button" data-s="adSkip"${live ? '' : ' disabled'} title="Cut this one short and play the next">Next ⏭</button>` : '')
      + `<button type="button" class="primary" data-s="adBack"${live ? '' : ' disabled'}>↩ Back to game</button>`;
  } else if (breakSettings.slots.length) {
    const ready = breakSettings.slots.filter(slot => slot.scene).length;
    html = (ready > 1 ? '<button type="button" class="sAdAll" data-s="adAll" title="Play every commercial in a row, then back to the game">▶\uFE0E Play all</button>' : '')
      + breakSettings.slots.map((slot, k) => `<button type="button" data-s="ad" data-k="${k}"${slot.scene ? '' : ' disabled title="Pick its scene in Setup ⚙ → Style → Commercials"'}>${adName(slot, k)}</button>`).join('');
  } else {
    html = '<button type="button" class="ghost" data-s="adSetup">+ Set up commercials</button>';
  }
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; fitSimple(); }
}

function tickSimple() {
  if (!simpleShown() || !byId('sGame')) return;
  const g = G();
  const now = serverNow();
  const editing = byId('sEditor').dataset.field;
  if (editing !== 'game') setText('sGame', clockText(remaining(g.game, now), L().sport === 'basketball'));
  if (editing !== 'aux') setText('sAux', Math.ceil(remaining(g.aux, now) / 1000));
  const gameRunning = running(g.game, now);
  const go = byId('sGameGo');
  setText(go, gameRunning ? 'Stop' : 'Start');
  go.classList.toggle('danger', gameRunning);
  go.classList.toggle('primary', !gameRunning);
  setText('sAuxGo', running(g.aux, now) ? 'Stop' : 'Start');
  // Lineup buttons light while that team's lineup lower third is up (it can be
  // timed to start a moment from now, so this follows the clock).
  const full = L().full;
  const fullOn = fullUp(full, now);
  [0, 1].forEach(i => byId('sLineup' + i)?.setAttribute('aria-pressed', String(Boolean(fullOn && full.kind === 'lineup' && full.mode === 'lower' && full.side === i))));
  byId('sFinal')?.setAttribute('aria-pressed', String(Boolean((fullOn || (full && now < full.showAt)) && full.kind === 'final')));
  byId('sGamecast')?.setAttribute('aria-pressed', String(L().gamecast?.on === true));
  byId('sHalftime')?.setAttribute('aria-pressed', String(Boolean((fullOn || (full && now < full.showAt)) && full.kind === 'halftime')));
  if (byId('sFullClear')) byId('sFullClear').disabled = !(full && (fullOn || now < full.showAt));
  const banner = L().banner;
  const up = banner && (!banner.until || now < banner.until);
  byId('sBannerClear').disabled = !up;
  byId('sBannerClear').textContent = up ? `Clear${banner.until ? ` ${Math.ceil((banner.until - now) / 1000)}s` : ''}` : 'Clear';
  const obsOn = obs.state === 'on';
  const chip = byId('sObs');
  chip.classList.toggle('live', obsOn);
  chip.textContent = obsOn ? 'OBS' : 'OBS OFF';
  chip.title = obsOn ? 'Connected to OBS' : (obs.error || 'Not connected to OBS. Set it up in Setup ⚙ → Style → OBS connection.');
}

// Tap a readout to type a value: the score, the game clock, the shot/play clock or yards to go.
function openSimpleEditor(target) {
  const form = byId('sEditor');
  const input = byId('sEditInput');
  const field = target.dataset.edit;
  form.dataset.field = field;
  form.dataset.team = target.dataset.team || '';
  input.value = target.textContent.trim();
  input.inputMode = field === 'distance' ? 'text' : 'decimal';
  input.placeholder = {game: 'MM:SS', aux: 'Seconds', score: 'Score', distance: '10 or Goal'}[field];
  target.after(form);
  form.hidden = false;
  input.focus();
  input.select();
}
function closeSimpleEditor() {
  const form = byId('sEditor');
  form.hidden = true;
  form.dataset.field = '';
  tickSimple();
}

// Next period resets the clock and team fouls, so on a phone it takes two taps.
let nextArmed = 0;
function armNext(button) {
  clearTimeout(nextArmed);
  const armed = button.classList.toggle('armed');
  button.textContent = armed ? 'Tap again: next period' : 'Next →';
  if (armed) nextArmed = setTimeout(() => { button.classList.remove('armed'); button.textContent = 'Next →'; }, 3000);
  else nextPeriod();
}

function simpleClick(event) {
  const editTarget = event.target.closest('.sEdit');
  if (editTarget) { openSimpleEditor(editTarget); return; }
  const b = event.target.closest('[data-s], [data-pick] button');
  if (!b) return;
  const group = b.closest('[data-pick]');
  if (group) {
    const key = group.dataset.pick;
    const i = Number(group.dataset.team);
    const value = Number(b.dataset.value);
    changeGame(g => { g[key][i] = value; });
    return;
  }
  const i = Number(b.dataset.team);
  ({
    bug: () => change(d => { d.bugVisible = !d.bugVisible; }),
    full: () => setSimple(false),
    mobile: () => setView('mobile'),
    mobMore: () => setView('simple'),
    mobNext: () => armNext(b),
    gameGo: () => toggleClock('game'),
    auxGo: () => toggleClock('aux'),
    auxReset: () => resetAux(b.dataset.kind),
    auxOn: () => setAuxOnBug(b.checked),
    gameReset: () => byId('gameReset').click(),
    showClock: () => changeGame(g => { g.showClock = b.checked; }),
    linkAux: () => { byId('linkAux').checked = b.checked; local.set('linkAux', b.checked); },
    nudge: () => nudgeClock(b.dataset.key, Number(b.dataset.by)),
    nextPeriod,
    points: () => addPoints(i, Number(b.dataset.by)),
    ball: () => changeGame(g => { g.possession = g.possession === i ? -1 : i; }),
    down: () => changeGame(g => { g.down = Number(b.dataset.down); g.status = ''; }),
    dist: () => changeGame(g => { g.distance = b.dataset.to; if (b.dataset.to === '10') g.down = 1; g.status = ''; }),
    bannerClear: clearBanner,
    lineup: () => takeLineupLower(i).catch(fail),
    fullClear: fsClear,
    final: () => takeFinal().catch(fail),
    halftime: () => takeHalftime().catch(fail),
    gamecast: () => toggleGamecast(),
    ad: () => playBreak(Number(b.dataset.k)),
    adBack: endBreak,
    adAll: () => breaks.playAll().catch(fail),
    adSkip: () => breaks.skip().catch(fail),
    adSetup: () => { setSimple(false); setTab('style'); byId('breaksCard').scrollIntoView({block: 'start'}); },
    quick: () => showBanner(b.dataset.text, simpleBannerSide),
    saved: () => { const banner = savedBanners()[Number(b.dataset.k)]; if (banner) showBanner(banner.text, simpleBannerSide, {...bannerLook(banner), image: banner.image || '', seconds: Number.isFinite(banner.seconds) ? banner.seconds : undefined}); },
  }[b.dataset.s] || (() => {}))();
}
byId('simple').addEventListener('click', simpleClick);
byId('simple').addEventListener('change', event => {
  if (event.target.id !== 'sMobPeriod') return;
  const {value} = event.target;
  event.target.blur();
  changeGame(g => { g.period = value; });
});
byId('simple').addEventListener('submit', event => {
  event.preventDefault();
  const form = byId('sEditor');
  const value = byId('sEditInput').value.trim();
  const field = form.dataset.field;
  const i = Number(form.dataset.team);
  if (field === 'game') {
    const ms = parseClock(value);
    if (!Number.isFinite(ms) || ms > 60 * 60000) { toast('Use MM:SS, like 8:00 or 0:09.4', 'error'); return; }
    setClock('game', ms);
  } else if (field === 'aux') {
    const n = Number(value);
    if (!Number.isFinite(n)) { toast('Type the seconds, like 30', 'error'); return; }
    setClock('aux', clamp(n, 0, 99) * 1000);
  } else if (field === 'score') {
    const n = Number(value);
    if (!Number.isFinite(n) || value === '') { toast('Type a number', 'error'); return; }
    changeGame(g => { g.score[i] = clamp(Math.round(n), 0, 299); });
  } else if (field === 'distance') {
    changeGame(g => { g.distance = /^g(oal)?$/i.test(value) ? 'Goal' : value.slice(0, 6); g.status = ''; });
  }
  closeSimpleEditor();
});
byId('simple').addEventListener('keydown', event => { if (event.key === 'Escape' && event.target.id === 'sEditInput') closeSimpleEditor(); });
byId('simple').addEventListener('focusout', event => {
  if (event.target.id === 'sEditInput') setTimeout(() => { if (!byId('sEditor').contains(document.activeElement)) closeSimpleEditor(); }, 150);
});
byId('simpleOn').onclick = () => setSimple(true);
byId('mobileOn').hidden = !IS_PHONE;
byId('mobileOn').onclick = () => setView('mobile');
setInterval(tickSimple, 100);

// ── Keyboard ────────────────────────────────────────────────────────────────
byId('keysOn').checked = local.get('keys', false);
byId('keysOn').onchange = event => local.set('keys', event.target.checked);
addEventListener('keydown', event => {
  if (!byId('keysOn').checked || !liveDoc.ready || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.target.closest('input, select, textarea, dialog')) return;
  const actions = {
    ' ': () => toggleClock('game'), x: () => toggleClock('aux'), r: () => resetAux('40'), b: () => change(d => { d.bugVisible = !d.bugVisible; }),
    Escape: () => change(d => { d.graphic = null; d.banner = null; }), 1: () => addPoints(0, 1), 2: () => addPoints(1, 1), w: () => fireWipe(),
  };
  const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (action) { event.preventDefault(); action(); }
});

// ── Render + startup ────────────────────────────────────────────────────────
function render() {
  if (!liveDoc.ready) return;
  renderLive();
  renderSimple();
  renderDeskGrid();
  renderStyle();
  if (!draftLoaded) { draftLoaded = true; loadDraftForm(); }
  else options(byId('gSide'), sideOptions());
  if (!teamsDirty) renderTeamEditors();
  renderStatsLinks();
  renderStatGraphics();
  renderFullTab();
  renderWipeCard();
  renderGamecastCard(L());
  renderTransitionStyle();
  renderGamePicker();
  renderLineup();
  renderGame();
  renderFeed();
  renderFans();
  if (!byId('serMap').tBodies[0].children.length || byId('serMap').dataset.sport !== L().sport) {
    byId('serMap').dataset.sport = L().sport;
    renderSerial();
  }
}

onConnection(online => {
  const element = byId('connection');
  element.textContent = online ? 'Connected' : 'Offline — retrying';
  element.classList.toggle('online', online);
  document.body.classList.toggle('offline', !online);
});

byId('signOut').onclick = signOut;

(async () => {
  try {
    const session = await getSession();
    if (!session) return;
    overlayKey = session.overlayKey;
    feedKey = session.feedKey;
    fanKey = session.fanKey || '';
    if (LOCAL) document.body.classList.add('obsMode');
    setView(VIEW_PIN || local.get('view', LOCAL ? 'simple' : IS_PHONE ? 'mobile' : 'full'));
    renderBreaksCard(true);
    deskReady = true;
    layoutDesk();
    byId('fansUrl').value = new URL('/fans/' + fanKey, location.origin).href;
    byId('fansOpen').href = byId('fansUrl').value;
    byId('feedUrl').value = new URL('/api/feed?key=' + feedKey, location.origin).href;
    await Promise.all([liveDoc.start(), tickerDoc.start(), libraryDoc.start(), statsDoc.start(), gamesDoc.start(), draftsDoc.start()]);
    if (!liveDoc.ready) throw new Error(`Could not load the game. ${liveDoc.error && liveDoc.error !== 'Disconnected' ? liveDoc.error : 'Check the database connection and reload.'}`);
    startShared();
    byId('app').hidden = false;
    // Older rosters were matched to teams by name; link them to their team once.
    if (libraryDoc.ready && linkRosters(copy(libraryDoc.doc))) libraryDoc.commit(lib => linkRosters(lib) || false).catch(fail);
    builder = initTeamBuilder({libraryDoc, liveDoc, statsDoc, change, cleanTeam, confirmBox, fail, loadProfile, photoData});
    setTab(local.get('tab', 'live'));
    const url = overlayUrl(overlayKey);
    byId('preview').src = url;
    const obsTarget = () => ({url: byId('obsUrl').value.trim() || 'ws://127.0.0.1:4455', password: byId('obsPassword').value});
    const previewUrl = new URL(overlayUrl(overlayKey, 'bug,graphic'));
    previewUrl.searchParams.set('preview', '1');
    byId('sgPreview').src = previewUrl.href;
    const fullPreviewUrl = new URL(overlayUrl(overlayKey, 'full'));
    fullPreviewUrl.searchParams.set('preview', '1');
    byId('fsPreview').src = fullPreviewUrl.href;
    byId('openOverlay').href = url;
    byId('copyOverlayTop').onclick = () => copyText(LOCAL ? overlayUrl('', '', obsTarget()) : url, 'OBS overlay URL');
    renderObsLinks();
    render();
    renderTicker(true);
    renderLibrary();
  } catch (error) {
    const box = byId('startupError');
    box.hidden = false;
    box.textContent = error.message;
  }
})();
