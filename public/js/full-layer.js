// Draws a full-screen graphic (from live.full) and the branded wipe (from
// live.transition) on the 1920×1080 overlay canvas. All text goes in with
// textContent; images are checked with validImage.
import {clockText, mix, photoPosition, readable, remaining, shade, validImage} from './common.js';
import {wipeMs} from './transitions.js';

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}
function picture(src, className = '') {
  const image = el('img', className);
  image.alt = '';
  image.src = src;
  return image;
}
function logo(team, className = '') {
  const box = el('div', 'fsLogo ' + className);
  if (validImage(team?.logo)) box.append(picture(team.logo, team.logoBacking ? 'backed' : ''));
  else box.append(el('span', 'fsShort', team?.short || ''));
  return box;
}
const teamLabel = team => [team.rank && team.rank.trim() ? `#${team.rank.replace('#', '')}` : '', team.name].filter(Boolean).join(' ');

// Colors every full-screen and wipe can use.
export function paletteVars(element, live, side) {
  const {teams, style} = live;
  const dark = style.dark || '#101722';
  const color = side >= 0 ? teams[side].color : style.accent;
  const vars = {
    '--dark': dark, '--dark2': shade(dark, 0.55), '--studio': style.accent,
    '--g': color, '--g-dark': shade(color, 0.55), '--g-ink': readable(color), '--g-soft': mix(color, dark, 0.7),
    '--g-acc': side >= 0 ? teams[side].accent : mix(style.accent, '#ffffff', 0.35),
  };
  ['l', 'r'].forEach((key, i) => {
    const c = teams[i].color;
    Object.assign(vars, {[`--${key}`]: c, [`--${key}-dark`]: shade(c, 0.55), [`--${key}-ink`]: readable(c), [`--${key}-soft`]: mix(c, dark, 0.62), [`--${key}-acc`]: teams[i].accent});
  });
  for (const [name, value] of Object.entries(vars)) element.style.setProperty(name, value);
}

const band = side => el('div', side >= 0 ? 'fsBand' : 'fsBand both');

function head(full, team) {
  const box = el('header', 'fsHead');
  if (team) box.append(logo(team, 'headLogo'));
  const text = el('div', 'fsHeadText');
  if (full.kicker) text.append(el('div', 'fsKicker', full.kicker));
  text.append(el('div', 'fsTitle', full.title || ''));
  text.lastChild.dataset.fit = '';
  box.append(text);
  return box;
}

function foot(full, live) {
  const bar = el('footer', 'fsFoot');
  bar.append(el('span', 'fsSub', full.subtitle || ''));
  if (validImage(live.style.brandLogo)) bar.append(picture(live.style.brandLogo, 'fsBrand'));
  return bar;
}

function matchup(root, full, live) {
  const [a, b] = live.teams;
  root.append(el('div', 'mHalf left'), el('div', 'mHalf right'));
  const header = el('header', 'mHead');
  if (full.kicker) header.append(el('div', 'fsKicker', full.kicker));
  if (full.title) header.append(el('div', 'mTitle', full.title));
  root.append(header);
  [a, b].forEach((team, i) => {
    const box = el('div', `mTeam ${i ? 'right' : 'left'}`);
    box.append(logo(team, 'mLogo'));
    const name = el('div', 'mName', teamLabel(team));
    name.dataset.fit = '';
    box.append(name);
    if (team.record) box.append(el('div', 'mRecord', team.record));
    root.append(box);
  });
  root.append(el('div', 'mVs', 'VS'));
  if (full.clock) {
    root.classList.add('withClock');
    const box = el('div', 'mClock');
    box.append(el('span', 'mClockLabel', full.clockLabel || ''), el('span', 'mClockTime', ''));
    root.append(box);
  }
}

// Runs a few times a second while a full-screen is up: the matchup clock
// counts down to the start time, or shows the scorebug's game clock.
export function updateFullClock(root, full, live, now) {
  // Halftime bug: the game clock (the halftime countdown on most scoreboards);
  // hidden while it sits at 0:00.
  const hb = root.querySelector('.hbClock');
  if (hb) {
    const game = live.games[live.sport];
    const ms = game ? remaining(game.game, now) : 0;
    const text = ms > 0 || game?.game?.end ? clockText(ms, live.sport === 'basketball') : '';
    if (hb.textContent !== text) hb.textContent = text;
  }
  const time = root.querySelector('.mClockTime');
  if (!time || !full?.clock) return;
  let text;
  let done = false;
  if (full.clock === 'game') {
    const game = live.games[live.sport];
    text = clockText(remaining(game.game, now));
  } else {
    const ms = Math.max(0, (full.startAt || 0) - now);
    done = ms === 0;
    const seconds = Math.ceil(ms / 1000);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = String(seconds % 60).padStart(2, '0');
    text = done ? 'Starting soon' : h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }
  if (time.textContent !== text) time.textContent = text;
  root.querySelector('.mClock').classList.toggle('done', done);
}

function lineup(root, full, live) {
  const team = live.teams[full.side];
  root.append(band(full.side), head({...full, kicker: full.kicker || team.name}, team));
  const players = full.players || [];
  if (!players.length) { root.append(el('div', 'fsEmpty', 'Pick players for the lineup')); return; }
  if (players.length <= 5) {
    const cards = el('div', 'luCards');
    cards.style.setProperty('--n', players.length);
    players.forEach(p => {
      const card = el('div', 'luCard');
      const shot = el('div', 'luPhoto');
      if (validImage(p.photo)) {
        const image = picture(p.photo);
        image.style.objectPosition = photoPosition(p.photoPos);
        shot.append(image);
      } else {
        if (validImage(team.logo)) shot.append(picture(team.logo, 'luMark'));
        shot.append(el('span', 'luBigNum', p.num ? '#' + p.num : ''));
      }
      if (p.num && validImage(p.photo)) shot.append(el('span', 'luNum', p.num));
      card.append(shot);
      const info = el('div', 'luInfo');
      const parts = p.name.trim().split(/\s+/);
      const last = parts.length > 1 ? parts.pop() : parts[0];
      info.append(el('div', 'luFirst', parts.length && parts[0] !== last ? parts.join(' ') : ''));
      const lastName = el('div', 'luLast', last);
      lastName.dataset.fit = '';
      info.append(lastName);
      info.append(el('div', 'luMeta', [p.pos, p.cls].filter(Boolean).join(' · ')));
      card.append(info);
      cards.append(card);
    });
    root.append(cards);
    return;
  }
  const list = el('div', 'luList');
  list.style.setProperty('--rows', Math.ceil(players.length / 2));
  players.forEach(p => {
    const row = el('div', 'luRow');
    row.append(el('span', 'luRowNum', p.num), el('span', 'luRowName', p.name), el('span', 'luRowMeta', [p.pos, p.cls].filter(Boolean).join(' · ')));
    row.children[1].dataset.fit = '';
    list.append(row);
  });
  root.append(list);
}

function keys(root, full, live) {
  const team = full.side >= 0 ? live.teams[full.side] : null;
  root.append(band(full.side), head({...full, kicker: full.kicker || team?.name || ''}, null));
  const list = el('ol', 'kList');
  (full.points || []).forEach((point, i) => {
    const item = el('li', 'kItem');
    item.append(el('span', 'kNum', String(i + 1)), el('span', 'kText', point));
    list.append(item);
  });
  if (!full.points?.length) list.append(el('li', 'fsEmpty', 'Type up to five keys'));
  list.style.setProperty('--n', Math.max(1, full.points?.length || 1));
  root.append(list);
  const mark = el('div', 'kMark');
  if (team) mark.append(logo(team, 'kLogo'));
  else if (validImage(live.style.brandLogo)) mark.append(picture(live.style.brandLogo, 'kBrand'));
  else mark.append(logo(live.teams[0], 'kLogo small'), el('span', 'kVs', 'VS'), logo(live.teams[1], 'kLogo small'));
  root.append(mark);
}

function scoreTop(full, live) {
  const top = el('div', 'sTop');
  live.teams.forEach((team, i) => {
    const box = el('div', `sTeam ${i ? 'right' : 'left'}`);
    const name = el('div', 'sName');
    const label = el('div', 'sTeamName', teamLabel(team));
    label.dataset.fit = '';
    name.append(label);
    if (team.record) name.append(el('div', 'sRecord', team.record));
    const score = el('div', 'sScore', String(full.score?.[i] ?? ''));
    box.append(logo(team, 'sLogo'), name, score);
    if (full.score && full.score[i] > full.score[1 - i] && /final/i.test(full.kicker || full.period || '')) box.classList.add('won');
    top.append(box);
    if (i === 0) {
      const mid = el('div', 'sMid');
      mid.append(el('div', 'sKicker', full.kicker || full.period || ''));
      top.append(mid);
    }
  });
  return top;
}

function stats(root, full, live) {
  root.append(scoreTop(full, live));
  const body = el('div', full.line ? 'sBody withLine' : 'sBody');
  if (full.line) {
    const table = el('table', 'sLine');
    const headRow = el('tr');
    headRow.append(el('th', '', ''), ...full.line.columns.map(c => el('th', '', c)), el('th', 'total', 'T'));
    table.append(headRow);
    full.line.rows.forEach((row, i) => {
      const tr = el('tr', i ? 'r' : 'l');
      tr.append(el('td', 'team', live.teams[i].short), ...row.map(n => el('td', '', String(n))), el('td', 'total', String(full.score?.[i] ?? row.reduce((s, n) => s + n, 0))));
      table.append(tr);
    });
    body.append(table);
  }
  if (full.rows?.length) {
    const rows = el('div', 'sRows');
    rows.append(el('div', 'sRowsTitle', full.title || 'Team Stats'));
    full.rows.forEach(item => {
      const row = el('div', 'sRow');
      const left = el('span', 'v l', item.left || '—');
      const right = el('span', 'v r', item.right || '—');
      const l = parseFloat(item.left), r = parseFloat(item.right);
      // Lower is better for turnovers; otherwise the bigger number leads.
      const lowWins = /turnover/i.test(item.label);
      if (Number.isFinite(l) && Number.isFinite(r) && l !== r) ((l > r) !== lowWins ? left : right).classList.add('lead');
      row.append(left, el('span', 'k', item.label), right);
      rows.append(row);
    });
    body.append(rows);
  }
  root.append(body);
}

function leaders(root, full, live) {
  root.append(band(-1), head(full, null));
  const teams = el('div', 'ldTeams');
  live.teams.forEach((team, i) => {
    const box = el('div', `ldTeam ${i ? 'right' : 'left'}`);
    box.append(logo(team, 'ldLogo'), el('span', '', team.name));
    teams.append(box);
    if (i === 0) teams.append(el('span'));
  });
  root.append(teams);
  const rows = el('div', 'ldRows');
  (full.leaders || []).forEach(item => {
    const row = el('div', 'ldRow');
    [item.left, item.right].forEach((who, i) => {
      const cell = el('div', `ldWho ${i ? 'right' : 'left'}`);
      if (!who) { cell.append(el('span', 'ldNone', '—')); cell.classList.add('none'); }
      else {
        const text = el('div', 'ldText');
        const name = el('div', 'ldName', `${who.num ? '#' + who.num + ' ' : ''}${who.name}`);
        name.dataset.fit = '';
        text.append(name, el('div', 'ldDetail', who.detail || ''));
        cell.append(text, el('div', 'ldStat', who.stat));
      }
      row.append(cell);
      if (i === 0) {
        const mid = el('div', 'ldCat');
        mid.append(el('span', '', item.label));
        if (item.unit) mid.append(el('small', '', item.unit));
        row.append(mid);
      }
    });
    rows.append(row);
  });
  if (!full.leaders?.length) rows.append(el('div', 'fsEmpty', 'Leaders show up once plays are logged'));
  root.append(rows);
}

// Final score: floats over the game video (no backdrop). Each team: a white
// strip with record, ranking and name over a team-color box with the logo and
// the score. The middle has the brand logo over the label (FINAL).
// Pieces the final-score looks share.
function finalTeam(live, full, i) {
  const t = live.teams[i];
  const score = (live.games[live.sport]?.score || full.score || [0, 0])[i] ?? 0;
  const rank = String(t.rank || '').trim();
  return {t, score: String(score), rank: rank ? (/^\d+$/.test(rank) ? `#${rank}` : rank) : '', record: t.record || ''};
}
// At a final with a winner, the loser's score is dimmed.
function finalWinner(live, full) {
  const score = live.games[live.sport]?.score || full.score || [0, 0];
  return /final/i.test(full.kicker || '') && score[0] !== score[1] ? (score[0] > score[1] ? 0 : 1) : -1;
}
function finalName(team, className) {
  const name = el('div', className);
  if (team.rank) name.append(el('small', 'fxRank', team.rank));
  name.append(el('span', 'fxNameText', team.t.name));
  name.dataset.fit = '';
  return name;
}
function finalScore(team, className, dim) {
  const node = el('span', `${className} fnScore${team.score.length > 2 ? ' wide' : ''}${dim ? ' dim' : ''}`, team.score);
  return node;
}
function finalBrand(live, className) {
  const box = el('div', className);
  if (validImage(live.style.brandLogo)) box.append(picture(live.style.brandLogo));
  return box;
}
const finalTitle = full => [full.title, full.subtitle].filter(Boolean).join(' · ');

// Stage: the studio backdrop with each team's color glowing in from its side;
// logo, name and record over each team, giant scores either side of the label.
function finalStage(root, full, live) {
  root.append(el('div', 'fsBg two'));
  const win = finalWinner(live, full);
  const top = el('div', 'stTop');
  if (finalTitle(full)) top.append(el('div', 'stTitle', finalTitle(full)));
  root.append(top);
  const row = el('div', 'stRow');
  const team = i => {
    const data = finalTeam(live, full, i);
    const box = el('div', `stTeam ${i ? 'right' : 'left'}`);
    box.append(logo(data.t, 'stLogo'), finalName(data, 'stName'), el('div', 'stRecord', data.record));
    return [box, finalScore(data, 'stScore', win >= 0 && win !== i)];
  };
  const [t0, s0] = team(0);
  const [t1, s1] = team(1);
  const label = el('div', 'stLabel', full.kicker || 'Final');
  label.dataset.fit = '';
  row.append(t0, s0, label, s1, t1);
  root.append(row, finalBrand(live, 'stBrand'));
}

// Final score (and halftime): the Stage look.
function final(root, full, live) {
  finalStage(root, full, live);
}

// Halftime bug: the Up next panel along the bottom with scores, replacing the
// scorebug. Each team: color block, logo, record and name, big score toward
// the middle; the middle says Halftime (or the period) with the game clock.
function lowerScore(root, full, live) {
  const panel = el('div', 'lmPanel hbPanel');
  const row = el('div', 'lmRow hbRow');
  const center = el('div', 'lmCenter hbCenter');
  const label = el('div', 'hbLabel', full.kicker || 'Halftime');
  label.dataset.fit = '';
  center.append(label, el('div', 'hbClock'));
  live.teams.forEach((team, i) => {
    const data = finalTeam(live, full, i);
    const side = el('div', `lmTeam hbTeam ${i ? 'right' : 'left'}`);
    const text = el('div', 'lmText');
    if (team.record) text.append(el('div', 'lmRecord', team.record));
    const name = el('div', 'lmName', teamLabel(team));
    name.dataset.fit = '';
    text.append(name);
    side.append(logo(team, 'lmLogo'), text, el('span', `hbScore fnScore${data.score.length > 2 ? ' wide' : ''}`, data.score));
    row.append(side);
    if (!i) row.append(center);
  });
  panel.append(row);
  if (finalTitle(full) || validImage(live.style.brandLogo)) {
    const foot = el('footer', 'lmFoot');
    foot.append(el('span', '', finalTitle(full)));
    if (validImage(live.style.brandLogo)) foot.append(picture(live.style.brandLogo, 'ltBrand'));
    panel.append(foot);
  }
  root.append(panel);
}

const KINDS = {matchup, lineup, keys, stats, leaders, final};

// ── Lower-third versions ────────────────────────────────────────────────────
// Same information as the full-screens, in a panel along the bottom of the
// screen (above the scorebug when it's down there), so the game stays visible.
function ltHead(full, live, team) {
  const bar = el('header', 'ltHead');
  if (team) bar.append(logo(team, 'ltLogo'));
  if (full.kicker) bar.append(el('span', 'ltKicker', full.kicker));
  bar.append(el('span', 'ltTitle', full.title || ''));
  return bar;
}

function ltLineup(body, full, live) {
  const team = live.teams[full.side];
  const players = full.players || [];
  if (players.length <= 5) {
    body.classList.add('ltCards');
    body.style.setProperty('--n', Math.max(players.length, 1));
    players.forEach(p => {
      const card = el('div', 'ltCard');
      const shot = el('div', 'ltPhoto');
      if (validImage(p.photo)) {
        const image = picture(p.photo);
        image.style.objectPosition = photoPosition(p.photoPos);
        shot.append(image);
      } else shot.append(el('span', 'ltPhotoNum', p.num ? '#' + p.num : ''));
      const parts = p.name.trim().split(/\s+/);
      const last = parts.length > 1 ? parts.pop() : parts[0];
      const info = el('div', 'ltInfo');
      // The number goes on the card once: as a badge over a photo, or in the photo's spot.
      if (validImage(p.photo) && p.num) info.append(el('span', 'ltNum', p.num));
      info.append(el('span', 'ltFirst', parts.length && parts[0] !== last ? parts.join(' ') : ''));
      const lastName = el('span', 'ltLast', last);
      lastName.dataset.fit = '';
      info.append(lastName, el('span', 'ltMeta', [p.pos, p.cls].filter(Boolean).join(' · ')));
      card.append(shot, info);
      body.append(card);
    });
  } else {
    body.classList.add('ltList');
    body.style.setProperty('--rows', Math.ceil(players.length / 3));
    players.forEach(p => {
      const row = el('div', 'ltRow');
      const name = el('span', 'ltRowName', p.name);
      name.dataset.fit = '';
      row.append(el('span', 'ltRowNum', p.num), name, el('span', 'ltRowMeta', [p.pos, p.cls].filter(Boolean).join(' · ')));
      body.append(row);
    });
  }
  if (!players.length) body.append(el('div', 'ltEmpty', 'Pick players for the lineup'));
  return team;
}

function ltKeys(body, full) {
  body.classList.add('ltKeys');
  const points = full.points || [];
  body.style.setProperty('--rows', Math.ceil(Math.max(points.length, 1) / 2));
  points.forEach((point, i) => {
    const item = el('div', 'ltKey');
    item.append(el('span', 'ltKeyNum', String(i + 1)), el('span', 'ltKeyText', point));
    body.append(item);
  });
  if (!points.length) body.append(el('div', 'ltEmpty', 'Type up to five keys'));
}

function ltStats(body, full, live) {
  body.classList.add('ltStats');
  const board = el('div', 'ltBoard');
  const columns = full.line?.columns || [];
  board.style.setProperty('--cols', columns.length);
  if (columns.length) {
    board.append(el('span', 'ltBoardHead'), ...columns.map(c => el('span', 'ltQ', c.replace(/(st|nd|rd|th)$/, ''))), el('span', 'ltQ', 'T'));
  }
  live.teams.forEach((team, i) => {
    const name = el('span', 'ltBoardTeam');
    name.append(logo(team, 'ltBoardLogo'), el('b', '', team.short || team.name));
    name.style.setProperty('--c', team.color);
    board.append(name);
    columns.forEach((c, j) => board.append(el('span', 'ltQn', String(full.line.rows[i][j]))));
    const total = el('span', 'ltTotal', String(full.score?.[i] ?? ''));
    if (full.score && full.score[i] > full.score[1 - i]) total.classList.add('lead');
    board.append(total);
  });
  body.append(board);
  const rows = full.rows || [];
  if (rows.length) {
    const grid = el('div', 'ltRows');
    grid.style.setProperty('--rows', Math.ceil(rows.length / 3));
    rows.forEach(item => {
      const row = el('div', 'ltStat');
      const left = el('span', 'v l', item.left || '—');
      const right = el('span', 'v r', item.right || '—');
      const l = parseFloat(item.left), r = parseFloat(item.right);
      const lowWins = /turnover/i.test(item.label);
      if (Number.isFinite(l) && Number.isFinite(r) && l !== r) ((l > r) !== lowWins ? left : right).classList.add('lead');
      row.append(left, el('span', 'k', item.label), right);
      grid.append(row);
    });
    body.append(grid);
  }
}

function ltLeaders(body, full, live) {
  body.classList.add('ltLeaders');
  const list = full.leaders || [];
  body.style.setProperty('--n', Math.max(list.length, 1));
  list.forEach(item => {
    const col = el('div', 'ltCat');
    col.append(el('div', 'ltCatName', item.label + (item.unit ? ` (${item.unit})` : '')));
    [item.left, item.right].forEach((who, i) => {
      const row = el('div', `ltWho ${i ? 'r' : 'l'}`);
      row.style.setProperty('--c', live.teams[i].color);
      if (!who) row.append(el('span', 'ltNone', '—'));
      else {
        const text = el('div', 'ltWhoText');
        const name = el('div', 'ltWhoName', `${who.num ? '#' + who.num + ' ' : ''}${who.name}`);
        name.dataset.fit = '';
        text.append(name, el('div', 'ltWhoDetail', who.detail || ''));
        row.append(el('span', 'ltWhoStat', who.stat), text);
      }
      col.append(row);
    });
    body.append(col);
  });
  if (!list.length) body.append(el('div', 'ltEmpty', 'Leaders show up once plays are logged'));
}

// Matchup lower third: both teams in their colors around a center block with
// the kicker, title and (when set) the pregame clock.
function lowerMatchup(root, full, live) {
  const panel = el('div', 'lmPanel');
  const row = el('div', 'lmRow');
  const center = el('div', 'lmCenter');
  if (full.kicker) center.append(el('div', 'lmKicker', full.kicker));
  if (full.title) {
    const title = el('div', 'lmTitle', full.title);
    title.dataset.fit = '';
    center.append(title);
  }
  if (full.clock) {
    const box = el('div', 'mClock lmClock');
    box.append(el('span', 'mClockLabel', full.clockLabel || ''), el('span', 'mClockTime', ''));
    center.append(box);
  }
  if (!full.kicker && !full.title && !full.clock) center.append(el('div', 'lmVs', 'VS'));
  live.teams.forEach((team, i) => {
    const side = el('div', `lmTeam ${i ? 'right' : 'left'}`);
    const text = el('div', 'lmText');
    if (team.record) text.append(el('div', 'lmRecord', team.record));
    const name = el('div', 'lmName', teamLabel(team));
    name.dataset.fit = '';
    text.append(name);
    side.append(logo(team, 'lmLogo'), text);
    row.append(side);
    if (!i) row.append(center);
  });
  panel.append(row);
  if (full.subtitle || validImage(live.style.brandLogo)) {
    const foot = el('footer', 'lmFoot');
    foot.append(el('span', '', full.subtitle || ''));
    if (validImage(live.style.brandLogo)) foot.append(picture(live.style.brandLogo, 'ltBrand'));
    panel.append(foot);
  }
  root.append(panel);
}

function renderLower(root, full, live) {
  root.className = `fs lower ${full.kind}`;
  if (full.kind === 'matchup') { paletteVars(root, live, -1); lowerMatchup(root, full, live); return; }
  paletteVars(root, live, full.kind === 'lineup' || full.kind === 'keys' ? full.side : -1);
  const panel = el('div', 'ltPanel');
  const body = el('div', 'ltBody');
  let team = null;
  if (full.kind === 'lineup') team = ltLineup(body, {...full, kicker: full.kicker || live.teams[full.side].name}, live);
  else if (full.kind === 'keys') { ltKeys(body, full); team = full.side >= 0 ? live.teams[full.side] : null; }
  else if (full.kind === 'stats') ltStats(body, full, live);
  else if (full.kind === 'leaders') ltLeaders(body, full, live);
  const kicker = full.kind === 'lineup' ? full.kicker || live.teams[full.side].name : full.kicker || (full.kind === 'keys' && team ? team.name : '');
  panel.append(ltHead({...full, kicker}, live, team), body);
  if (full.subtitle || validImage(live.style.brandLogo)) {
    const foot = el('footer', 'ltFoot');
    foot.append(el('span', '', full.subtitle || ''));
    if (validImage(live.style.brandLogo)) foot.append(picture(live.style.brandLogo, 'ltBrand'));
    panel.append(foot);
  }
  root.append(panel);
}

export const LOWER_KINDS = ['matchup', 'lineup', 'keys', 'stats', 'leaders', 'upnext', 'halftime'];

// "Coming up next" is a matchup of the next game's teams (carried on the
// graphic itself), not the teams on the scorebug.
function asUpNext(full, live) {
  return [{...full, kind: 'matchup'}, {...live, teams: full.teams}];
}

export function renderFull(root, full, live) {
  if (full.kind === 'upnext' && Array.isArray(full.teams) && full.teams.length === 2) {
    renderFull(root, ...asUpNext(full, live));
    root.classList.add('upnext');
    return;
  }
  root.replaceChildren();
  if (full.kind === 'halftime') { root.className = 'fs lower halftime'; paletteVars(root, live, -1); lowerScore(root, full, live); return; }
  if (full.mode === 'lower' && LOWER_KINDS.includes(full.kind)) { renderLower(root, full, live); return; }
  root.className = `fs ${full.kind}`;
  paletteVars(root, live, full.kind === 'lineup' || full.kind === 'keys' ? full.side : -1);
  if (full.kind === 'final') { root.classList.add('look-stage'); final(root, full, live); return; }
  const two = ['matchup', 'stats', 'leaders'].includes(full.kind);
  root.append(el('div', two ? 'fsBg two' : 'fsBg'));
  (KINDS[full.kind] || keys)(root, full, live);
  root.append(foot(full, live));
}

// Shrink text marked data-fit until it fits its box (down to 55%).
export function fitText(root) {
  root.querySelectorAll('[data-fit]').forEach(node => {
    node.style.fontSize = '';
    const base = parseFloat(getComputedStyle(node).fontSize);
    let size = base;
    while (node.scrollWidth > node.clientWidth + 1 && size > base * 0.55) {
      size -= 2;
      node.style.fontSize = size + 'px';
    }
  });
}

// ── Wipe ────────────────────────────────────────────────────────────────────
export function renderWipe(root, transition, live, now) {
  const side = transition.side;
  const team = side >= 0 ? live.teams[side] : null;
  root.replaceChildren();
  root.className = `wipe ${transition.style}`;
  paletteVars(root, live, side);
  if (side < 0) { // studio wipe: dark panels with the accent, so the brand logo reads
    const dark = live.style.dark || '#101722';
    root.style.setProperty('--g', mix(dark, '#ffffff', 0.14));
    root.style.setProperty('--g-dark', shade(dark, 0.7));
  }
  root.style.setProperty('--d', wipeMs(transition.speed) + 'ms');
  root.style.setProperty('--t0', (transition.at - now) + 'ms');
  const count = transition.style === 'stripes' ? 6 : transition.style === 'iris' ? 2 : 3;
  const holder = el('div', 'wPanels');
  for (let i = 0; i < count; i += 1) {
    const panel = el('div', 'wp');
    panel.style.setProperty('--i', i);
    holder.append(panel);
  }
  root.append(holder);
  const mark = el('div', 'wLogo');
  if (team) mark.append(logo(team));
  else if (validImage(live.style.brandLogo)) mark.append(picture(live.style.brandLogo, 'wBrand'));
  else mark.append(logo(live.teams[0], 'pair'), logo(live.teams[1], 'pair'));
  root.append(mark);
}
