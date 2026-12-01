// Public fan page: /fans/<key>. Polls the fan packet (score, clock, teams and
// the stat keeper's plays) and draws it for a phone. Nothing here can change
// the game; the key only opens this read-only view.
import {clockText, esc, readable, remaining, running, shade} from './common.js';
import {boxScore, compareRows, describe, lineScore, points} from './stats-engine.js';
import {tables} from './box-view.js';

const byId = id => document.getElementById(id);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const key = location.pathname.split('/')[2] || new URLSearchParams(location.search).get('k') || '';

let packet = null;
let offset = 0;          // only used when this phone's clock is far off
let tab = 'plays';
let filter = 'all';
let boxTeam = 0;
let lastEvents = '';
let failures = 0;
let lastOk = 0;
let showAll = false;
const PLAYS_SHOWN = 40;

const now = () => Date.now() + offset;
const isFinal = () => /final/i.test(packet?.game?.period || '');
const image = value => typeof value === 'string' && (/^https:\/\//.test(value) || value.startsWith('/api/fans?'));

function showMessage(text) {
  byId('message').textContent = text;
  byId('message').hidden = !text;
}

async function poll() {
  if (!key) { showMessage('This fan page link is missing its code. Ask for the link again.'); return; }
  try {
    const response = await fetch(`/api/fans?k=${encodeURIComponent(key)}`, {cache: 'no-store'});
    if (response.status === 404) { showMessage("This fan page link isn't right. Ask for the link again."); byId('game').hidden = true; return; }
    if (!response.ok) throw new Error(String(response.status));
    const next = await response.json();
    // A cached packet is a moment old; Age says how old. Only correct the
    // phone's clock if it is clearly wrong.
    const age = Number(response.headers.get('Age')) || 0;
    const skew = next.now + age * 1000 - Date.now();
    offset = Math.abs(skew) > 4000 ? skew : 0;
    packet = next;
    failures = 0;
    lastOk = Date.now();
    render();
  } catch {
    failures += 1;
    if (failures > 2) byId('updated').textContent = 'Reconnecting…';
  }
}

function schedule() {
  const wait = document.hidden ? 15000 : 3000;
  setTimeout(async () => { await poll(); schedule(); }, wait);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

function render() {
  const p = packet;
  if (image(p.brand)) { byId('brand').src = p.brand; byId('brand').hidden = false; } else byId('brand').hidden = true;
  if (!p.on) {
    byId('game').hidden = true;
    byId('livePill').hidden = true;
    byId('title').textContent = 'Live scores';
    byId('subtitle').textContent = 'Scores and stats';
    showMessage("There's no game on right now. Check back at game time.");
    document.title = 'Live scores';
    return;
  }
  showMessage('');
  byId('game').hidden = false;
  const [a, b] = p.teams;
  const title = p.title || `${a.name} vs. ${b.name}`;
  byId('title').textContent = title;
  byId('subtitle').textContent = p.sport === 'basketball' ? 'Live basketball · scores and stats' : 'Live football · scores and stats';
  document.title = `${a.short || a.name} ${p.game.score[0]}, ${b.short || b.name} ${p.game.score[1]} · ${title}`;
  byId('livePill').hidden = false;
  byId('livePill').textContent = isFinal() ? 'FINAL' : 'LIVE';
  byId('livePill').classList.toggle('final', isFinal());

  p.teams.forEach((team, i) => renderSide(i, team));
  renderState();
  byId('watch').hidden = !p.watchUrl || isFinal();
  if (p.watchUrl) byId('watch').href = p.watchUrl;

  const stats = p.stats;
  byId('statsArea').hidden = !stats;
  byId('last').hidden = !stats?.events.length;
  if (!stats) return;
  const latest = stats.events.at(-1);
  if (latest) byId('lastText').textContent = `${p.teams[latest.team]?.short || ''} · ${playText(latest)}`;
  // Redraw the tabs only when the plays change.
  const signature = JSON.stringify([stats.events.length, latest?.id, stats.teams.map(t => t.players.length), p.teams.map(t => t.short)]) + stats.events.map(e => e.id + (e.player || '')).join();
  if (signature !== lastEvents) {
    lastEvents = signature;
    renderTabs();
  }
}

function renderSide(i, team) {
  const side = byId('side' + i);
  const color = team.color || '#323a46';
  side.style.setProperty('--team', color);
  side.style.setProperty('--team-dark', shade(color, 0.6));
  side.style.setProperty('--team-ink', readable(color));
  const logo = side.querySelector('[data-f=logo]');
  const src = image(team.logo) ? team.logo : '';
  if (logo.dataset.src !== src) {
    logo.dataset.src = src;
    logo.innerHTML = src ? `<img alt="" src="${esc(src)}">` : `<span>${esc(team.short || team.name.slice(0, 3))}</span>`;
  }
  side.querySelector('[data-f=name]').textContent = `${team.rank ? '#' + team.rank + ' ' : ''}${team.name}`;
  side.querySelector('[data-f=record]').textContent = team.record;
  side.querySelector('[data-f=score]').textContent = packet.game.score[i];
  const g = packet.game;
  const extras = [];
  if (packet.sport === 'basketball' && !isFinal()) {
    extras.push(`<span>${g.fouls[i]} fouls</span>`);
    if (g.fouls[1 - i] >= g.bonusAt) extras.push('<span class="bonus">Bonus</span>');
  }
  if (!isFinal()) extras.push(`<span class="tos" title="Timeouts left">${Array.from({length: Math.min(g.timeouts[i], 9)}, () => '<i></i>').join('')}</span>`);
  side.querySelector('[data-f=extras]').innerHTML = extras.join('');
  const ball = packet.sport === 'football' && g.possession === i && !isFinal();
  side.classList.toggle('ball', ball);
}

function renderState() {
  const g = packet.game;
  byId('period').textContent = isFinal() ? 'Final' : g.period;
  const showClock = g.showClock && !isFinal();
  byId('clock').hidden = !showClock;
  if (showClock) {
    const ms = remaining(g.clock, now());
    byId('clock').textContent = clockText(ms, packet.sport === 'basketball');
    byId('clock').classList.toggle('running', running(g.clock, now()));
  }
  const arrow = packet.sport === 'basketball' && !isFinal() ? g.arrow : -1;
  byId('arrow0').classList.toggle('on', arrow === 0);
  byId('arrow1').classList.toggle('on', arrow === 1);
  const situation = packet.sport === 'football' && !isFinal() && g.distance
    ? `${ordinal(g.down)} & ${g.distance}${g.ballOn ? ' · ' + g.ballOn : ''}` : '';
  byId('situation').hidden = !situation;
  byId('situation').textContent = situation;
  byId('status').hidden = !g.status || isFinal();
  byId('status').textContent = g.status;
}
const ordinal = n => ['', '1st', '2nd', '3rd', '4th'][n] || n;

// ── plays ──────────────────────────────────────────────────────────────────
function playText(e) {
  return describe(packet.stats.sport, e, packet.stats);
}

function renderTabs() {
  renderPlays();
  renderBox();
  renderTeam();
}

function renderPlays() {
  const {sport, events} = packet.stats;
  const running = [0, 0];
  const rows = events.map(e => {
    const pts = points(sport, e);
    running[e.team] += pts;
    return {e, pts, score: [...running]};
  }).reverse().filter(r => filter === 'all' || r.pts);
  const teams = packet.teams;
  const shown = showAll ? rows : rows.slice(0, PLAYS_SHOWN);
  byId('morePlays').hidden = shown.length === rows.length;
  byId('plays').innerHTML = rows.length ? shown.map(({e, pts, score}) => {
    const t = teams[e.team];
    const when = `${e.period || ''}${e.clock != null ? ' ' + clockText(e.clock, sport === 'basketball') : ''}`;
    return `<li class="${pts ? 'scoring' : ''}" style="--team:${esc(t.color)}">
      <span class="when">${esc(when)}</span>
      <span class="what"><b>${esc(t.short || t.name)}</b> ${esc(playText(e))}</span>
      ${pts ? `<span class="pts">+${pts}<small>${score[0]}–${score[1]}</small></span>` : '<span></span>'}
    </li>`;
  }).join('') : `<li class="empty">${filter === 'all' ? 'Plays show up here as they happen.' : 'No scoring yet.'}</li>`;
}

byId('morePlays').onclick = () => { showAll = true; renderPlays(); };
$$('[data-filter]').forEach(button => {
  button.onclick = () => {
    filter = button.dataset.filter;
    $$('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    if (packet?.stats) renderPlays();
  };
});

// ── box score ──────────────────────────────────────────────────────────────
function renderBox() {
  const {sport} = packet.stats;
  const box = boxScore(sport, packet.stats);
  byId('boxTeams').innerHTML = packet.teams.map((t, i) =>
    `<button data-box="${i}" aria-pressed="${i === boxTeam}" style="--team:${esc(t.color)}">${esc(t.name)}</button>`).join('');
  $$('[data-box]').forEach(b => { b.onclick = () => { boxTeam = Number(b.dataset.box); renderBox(); }; });
  // "C. Underwood" keeps the name column narrow on a phone.
  const short = full => { const parts = String(full).trim().split(/\s+/); return parts.length > 1 ? `${parts[0][0]}. ${parts.slice(1).join(' ')}` : full; };
  const name = p => `<span class="num">${esc(p.player.num || '')}</span><span title="${esc(p.player.name)}">${esc(short(p.player.name))}</span>`;
  let blocks;
  if (sport === 'basketball') {
    const team = box.teams[boxTeam];
    const played = team.players.filter(p => Object.values(p.line).some(Boolean)).sort((x, y) => y.line.pts - x.line.pts);
    const cells = l => [l.pts, l.oreb + l.dreb, l.ast, `${l.fgm}-${l.fga}`, `${l.tpm}-${l.tpa}`, `${l.ftm}-${l.fta}`, l.stl, l.blk, l.to, l.pf];
    blocks = [{title: '', columns: ['PTS', 'REB', 'AST', 'FG', '3PT', 'FT', 'STL', 'BLK', 'TO', 'PF'],
      rows: [...played.map(p => ({name: name(p), cells: cells(p.line)})), {name: 'Team', cells: cells(team.line), total: true}]}];
  } else {
    blocks = tables(sport, box)[boxTeam].blocks.map(b => ({title: b.title, columns: b.columns.slice(1),
      rows: b.rows.map(r => ({name: r.p ? name(r.p) : esc(r.cells[0]), cells: r.cells.slice(1)}))}));
  }
  const empty = !blocks.length || blocks.every(b => b.rows.filter(r => !r.total).length === 0);
  byId('boxTables').innerHTML = empty ? '<p class="empty">No stats for this team yet.</p>' : blocks.map(b => `
    ${b.title ? `<h3>${esc(b.title)}</h3>` : ''}
    <div class="scroll"><table class="box"><thead><tr><th>Player</th>${b.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${b.rows.map(r => `<tr class="${r.total ? 'total' : ''}"><th>${r.name}</th>${r.cells.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`).join('');
}

// ── team stats ─────────────────────────────────────────────────────────────
function renderTeam() {
  const {sport, events} = packet.stats;
  const box = boxScore(sport, packet.stats);
  const teams = packet.teams;
  const lines = lineScore(sport, events);
  byId('lineScore').innerHTML = `<thead><tr><th></th>${lines.columns.map(c => `<th>${esc(c)}</th>`).join('')}<th>T</th></tr></thead>
    <tbody>${[0, 1].map(i => `<tr><th><span class="dot" style="--team:${esc(teams[i].color)}"></span>${esc(teams[i].short || teams[i].name)}</th>${lines.rows[i].map(n => `<td>${n}</td>`).join('')}<td class="t">${box.totals[i]}</td></tr>`).join('')}</tbody>`;

  const rows = compareRows(sport, box);
  if (sport === 'basketball') {
    const [x, y] = box.teams.map(t => t.line);
    rows.splice(5, 0, {label: 'Assists', left: String(x.ast), right: String(y.ast)},
      {label: 'Steals', left: String(x.stl), right: String(y.stl)}, {label: 'Blocks', left: String(x.blk), right: String(y.blk)});
  }
  const value = text => parseFloat(String(text).split(/[-/]/)[0]) || 0;
  byId('compare').innerHTML = `<div class="cmpHead"><span style="--team:${esc(teams[0].color)}">${esc(teams[0].short || teams[0].name)}</span><span style="--team:${esc(teams[1].color)}">${esc(teams[1].short || teams[1].name)}</span></div>` +
    rows.map(r => {
      const [l, rr] = [value(r.left), value(r.right)];
      const total = l + rr;
      const share = total ? l / total : 0.5;
      return `<div class="cmp"><b>${esc(r.left)}</b><span class="label">${esc(r.label)}</span><b>${esc(r.right)}</b>
        <div class="bar" style="--l:${teams[0].color};--r:${teams[1].color};--share:${(share * 100).toFixed(1)}%"></div></div>`;
    }).join('');

  const categories = sport === 'basketball'
    ? [['Points', l => l.pts], ['Rebounds', l => l.oreb + l.dreb], ['Assists', l => l.ast]]
    : [['Passing yds', l => l.pass.yds], ['Rushing yds', l => l.rush.yds], ['Receiving yds', l => l.rec.yds], ['Tackles', l => l.def.tkl]];
  const leader = (t, stat) => {
    const best = box.teams[t].players.filter(p => stat(p.line) > 0).sort((a, b) => stat(b.line) - stat(a.line))[0];
    return best ? `<b>${stat(best.line)}</b><span class="pl">${best.player.num ? '#' + esc(best.player.num) + ' ' : ''}${esc(best.player.name)}</span>` : '<span class="pl muted">—</span>';
  };
  byId('leaders').innerHTML = categories.map(([label, stat]) => `<div class="lead"><span class="label">${esc(label)}</span>
    <div class="ld" style="--team:${esc(teams[0].color)}">${leader(0, stat)}</div><div class="ld right" style="--team:${esc(teams[1].color)}">${leader(1, stat)}</div></div>`).join('');
}

// ── tabs ───────────────────────────────────────────────────────────────────
$$('[data-tab]').forEach(button => {
  button.onclick = () => {
    tab = button.dataset.tab;
    $$('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b === button)));
    $$('.panel').forEach(panel => { panel.hidden = panel.id !== 'tab-' + tab; });
  };
});

// The clock ticks between polls.
setInterval(() => {
  if (!packet?.on) return;
  renderState();
  const age = Math.round((Date.now() - lastOk) / 1000);
  byId('updated').textContent = failures > 2 ? 'Reconnecting…' : age > 20 ? `Updated ${age}s ago` : 'Updates live';
}, 200);

poll().then(schedule);
