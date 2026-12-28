// Basketball gamecast: a full screen behind the scorebug for games without a
// camera. A court that animates each basket (free throw, 2, 3) on the scoring
// team's end, a play-by-play feed, the line score and made baskets — all from
// the play log the control panel writes (public/js/plays.js). There's no shot
// location, so a basket's spot on the court is only a stand-in for its kind.
import {validImage} from './common.js';
import {paletteVars} from './full-layer.js';
import {currentRun, describe, gameLog} from './plays.js';

const SVG = 'http://www.w3.org/2000/svg';
function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}
function svg(tag, attrs = {}) {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  return element;
}
function logo(team, className = '') {
  const box = el('div', 'gcLogo ' + className);
  if (validImage(team?.logo)) {
    const image = el('img', team.logoBacking ? 'backed' : '');
    image.alt = '';
    image.src = team.logo;
    box.append(image);
  } else box.append(el('span', 'gcShort', team?.short || ''));
  return box;
}

// High school court, in tenths of a foot: 84 × 50 ft.
const W = 840, H = 500, RIM = 52.5, ARC = 197.5;
const rimX = i => (i === 0 ? RIM : W - RIM);

function courtSvg(live) {
  const root = svg('svg', {viewBox: `-14 -14 ${W + 28} ${H + 28}`, class: 'gcCourtSvg'});
  const defs = svg('defs');
  const wood = svg('linearGradient', {id: 'gcWood', x1: 0, y1: 0, x2: 1, y2: 1});
  wood.append(svg('stop', {offset: 0, 'stop-color': '#e2bd86'}), svg('stop', {offset: 0.5, 'stop-color': '#d6ad72'}), svg('stop', {offset: 1, 'stop-color': '#c99d62'}));
  const planks = svg('pattern', {id: 'gcPlanks', width: 840, height: 12, patternUnits: 'userSpaceOnUse'});
  planks.append(svg('rect', {width: 840, height: 12, fill: 'url(#gcWood)'}), svg('line', {x1: 0, y1: 11.5, x2: 840, y2: 11.5, stroke: '#00000014', 'stroke-width': 1}));
  defs.append(wood, planks);
  root.append(defs);
  root.append(svg('rect', {x: -14, y: -14, width: W + 28, height: H + 28, rx: 10, style: 'fill:var(--dark2)'}));
  root.append(svg('rect', {x: 0, y: 0, width: W, height: H, fill: 'url(#gcPlanks)'}));
  const lines = {fill: 'none', stroke: '#ffffffe6', 'stroke-width': 3};
  [0, 1].forEach(i => {
    const x0 = i === 0 ? 0 : W;
    const dir = i === 0 ? 1 : -1;
    const rx = rimX(i);
    // Each team's end: lane in its color, a big faint logo in its half.
    const lane = svg('rect', {x: i === 0 ? 0 : W - 190, y: 190, width: 190, height: 120, style: `fill:var(--${i === 0 ? 'l' : 'r'})`, opacity: 0.85, class: 'gcLane', 'data-i': i});
    root.append(lane);
    const team = live.teams[i];
    if (validImage(team.logo)) {
      root.append(svg('image', {href: team.logo, x: (i === 0 ? 245 : W - 245) - 70, y: 180, width: 140, height: 140, opacity: 0.14, preserveAspectRatio: 'xMidYMid meet'}));
    }
    root.append(svg('rect', {x: i === 0 ? 0 : W - 190, y: 190, width: 190, height: 120, ...lines}));
    root.append(svg('circle', {cx: x0 + dir * 190, cy: 250, r: 60, ...lines}));
    const cornerY = [250 - ARC, 250 + ARC];
    root.append(svg('path', {d: `M ${x0} ${cornerY[0]} L ${rx} ${cornerY[0]} A ${ARC} ${ARC} 0 0 ${i === 0 ? 1 : 0} ${rx} ${cornerY[1]} L ${x0} ${cornerY[1]}`, ...lines}));
    root.append(svg('path', {d: `M ${rx} 210 A 40 40 0 0 ${i === 0 ? 1 : 0} ${rx} 290`, ...lines, 'stroke-width': 2}));
    // Backboard and rim.
    root.append(svg('line', {x1: x0 + dir * 40, y1: 220, x2: x0 + dir * 40, y2: 280, stroke: '#fff', 'stroke-width': 5}));
    root.append(svg('circle', {cx: rx, cy: 250, r: 9, fill: 'none', stroke: '#ff6a1a', 'stroke-width': 4, class: 'gcRim', 'data-i': i}));
  });
  root.append(svg('rect', {x: 0, y: 0, width: W, height: H, ...lines}));
  root.append(svg('line', {x1: W / 2, y1: 0, x2: W / 2, y2: H, ...lines}));
  root.append(svg('circle', {cx: W / 2, cy: 250, r: 60, ...lines, fill: '#00000010'}));
  if (validImage(live.style.brandLogo)) root.append(svg('image', {href: live.style.brandLogo, x: W / 2 - 42, y: 208, width: 84, height: 84, preserveAspectRatio: 'xMidYMid meet'}));
  root.append(svg('g', {class: 'gcFx'}));
  return root;
}

// Where a basket of this kind "comes from" on the scoring team's end. Seeded by
// the play id so every viewer sees the same spot.
function shotSpot(play) {
  let seed = 0;
  for (const ch of play.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const rx = rimX(play.i);
  const dir = play.i === 0 ? 1 : -1;
  if (play.n === 1) return [rx + dir * 137.5, 250];
  const angle = (rand() - 0.5) * Math.PI * (play.n === 3 ? 0.92 : 0.8);
  const dist = play.n === 3 ? ARC + 25 + rand() * 25 : 60 + rand() * 100;
  return [rx + dir * Math.cos(angle) * dist, Math.max(20, Math.min(H - 20, 250 + Math.sin(angle) * dist))];
}

const KIND = {1: 'Free throw', 2: '2 points', 3: '3-pointer'};

export function createGamecast(root) {
  let shape = '';
  let seen = null;
  const queue = [];
  let busy = false;
  let current = null;
  let latest = null;
  let onLog = new Map();
  const parts = {};

  function build(live) {
    root.replaceChildren();
    paletteVars(root, live, -1);
    const head = el('header', 'gcHead');
    head.append(el('div', 'gcLive', ''), el('div', 'gcTag', 'Live gamecast'));
    parts.title = el('div', 'gcTitle');
    head.append(parts.title);
    const court = el('div', 'gcCourtCard');
    const tilt = el('div', 'gcTilt');
    parts.svg = courtSvg(live);
    tilt.append(parts.svg);
    parts.state = el('div', 'gcState');
    parts.call = el('div', 'gcCall');
    court.append(tilt, parts.state, parts.call);
    const feed = el('aside', 'gcFeed');
    feed.append(el('div', 'gcPanelHead', 'Play-by-play'));
    parts.list = el('ol', 'gcList');
    feed.append(parts.list);
    parts.line = el('div', 'gcLine');
    parts.made = el('div', 'gcMade');
    const inner = el('div', 'gcInner');
    inner.append(head, court, feed, parts.line, parts.made);
    root.append(inner);
  }

  function paintFeed(live, plays) {
    const {teams} = live;
    const recent = plays.slice(-6).reverse();
    const key = recent.map(p => p.id + '+' + p.n + ':' + p.s.join('-')).join('|');
    if (parts.list.dataset.key === key) return;
    const fresh = new Set(recent.map(p => p.id).filter(id => !parts.list.querySelector(`[data-id="${id}"]`)));
    parts.list.dataset.key = key;
    parts.list.replaceChildren(...recent.map(play => {
      const row = el('li', `gcPlay k-${play.k}${play.i >= 0 ? ` t${play.i}` : ''}${fresh.has(play.id) && parts.list.dataset.ready ? ' fresh' : ''}`);
      row.dataset.id = play.id;
      const {head: h, text} = describe(play, teams, live.settings.basketball.bonusAt);
      if (play.i >= 0) row.append(logo(teams[play.i], 'gcPlayLogo'));
      else row.append(el('div', 'gcPlayIcon', '◷'));
      const body = el('div', 'gcPlayBody');
      body.append(el('div', 'gcPlayHead', h));
      if (text) body.append(el('div', 'gcPlayText', text));
      row.append(body);
      const side = el('div', 'gcPlaySide');
      const score = el('div', 'gcPlayScore');
      play.s.forEach((n, i) => { if (i) score.append(el('span', 'dash', '–')); score.append(el('span', play.k === 'pts' && play.i === i ? 'hot' : '', String(n))); });
      side.append(score, el('div', 'gcPlayTime', [play.p, play.k === 'per' ? '' : play.c].filter(Boolean).join(' · ')));
      row.append(side);
      return row;
    }));
    if (!recent.length) parts.list.append(el('li', 'gcEmpty', 'Plays show here as the score changes.'));
    parts.list.dataset.ready = '1';
  }

  function paintLine(live, g, line) {
    const {teams} = live;
    const periods = ['1st', '2nd', '3rd', '4th', ...['OT', '2OT', '3OT', '4OT', '5OT'].filter(p => line[p])];
    const box = el('div', 'gcLineGrid');
    box.style.gridTemplateColumns = `190px repeat(${periods.length}, 1fr) 86px`;
    box.append(el('b', '', ''), ...periods.map(p => el('b', p === g.period ? 'now' : '', p.replace(/(st|nd|rd|th)$/, ''))), el('b', 'tot', 'T'));
    // Periods already played show a 0; ones still to come stay blank.
    const reached = periods.reduce((at, p, k) => (line[p] ? k : at), -1);
    [0, 1].forEach(i => {
      const name = el('span', `gcMadeTeam t${i}`);
      name.append(el('i', ''), el('em', '', teams[i].short || teams[i].name));
      box.append(name, ...periods.map((p, k) => el('span', p === g.period ? 'now' : '', k <= reached ? String(line[p]?.[i] ?? 0) : '')), el('span', 'tot', String(g.score[i])));
    });
    const key = box.outerHTML;
    if (parts.line.dataset.key !== key) { parts.line.dataset.key = key; parts.line.replaceChildren(box); }
  }

  function paintMade(live, g, plays, made) {
    const {teams} = live;
    const run = currentRun(plays);
    const box = el('div', 'gcMadeInner');
    const top = el('div', 'gcMadeHead');
    top.append(el('span', '', 'Momentum'));
    if (run.team >= 0 && run.pts >= 6) top.append(el('span', `gcRun t${run.team}`, `${run.pts}–0 ${teams[run.team].short || teams[run.team].name} run`));
    else {
      const lead = Math.abs(g.score[0] - g.score[1]);
      top.append(el('span', 'gcRun', lead ? `${teams[g.score[0] > g.score[1] ? 0 : 1].short || teams[g.score[0] > g.score[1] ? 0 : 1].name} by ${lead}` : g.score[0] ? 'Tied' : 'Tip-off'));
    }
    box.append(top);
    const grid = el('div', 'gcMadeGrid');
    grid.append(el('b', 'gcMadeLabel', 'Made'), el('b', '', '3PT'), el('b', '', '2PT'), el('b', '', 'FT'), el('b', '', 'Fouls'));
    [0, 1].forEach(i => {
      const name = el('span', `gcMadeTeam t${i}`);
      name.append(el('i', ''), el('em', '', teams[i].short || teams[i].name));
      grid.append(name, el('span', '', String(made[i].three)), el('span', '', String(made[i].two)), el('span', '', String(made[i].ft)), el('span', '', String(g.fouls[i])));
    });
    box.append(grid);
    const key = box.outerHTML;
    if (parts.made.dataset.key !== key) { parts.made.dataset.key = key; parts.made.replaceChildren(box); }
  }

  function paintState(live, g) {
    const word = {HALF: 'Halftime', FINAL: 'Final', PREGAME: 'Pregame'}[g.period] || '';
    parts.state.hidden = !word || Boolean(current);
    if (word) {
      const key = word + g.score.join('-');
      if (parts.state.dataset.key !== key) {
        parts.state.dataset.key = key;
        const box = el('div', 'gcStateBox');
        box.append(el('div', 'gcStateWord', word));
        box.append(el('div', 'gcStateSub', g.period === 'PREGAME' ? 'Tip-off is coming up' : `${live.teams[0].short || live.teams[0].name} ${g.score[0]} · ${live.teams[1].short || live.teams[1].name} ${g.score[1]}`));
        parts.state.replaceChildren(box);
      }
    }
  }

  // ── Animations ────────────────────────────────────────────────────────────
  function callout(live, play, ms) {
    const team = live.teams[play.i];
    const card = el('div', `gcCallCard ${play.k === 'pts' ? 'score' : 'note'} t${Math.max(0, play.i)}${play.i === 1 ? ' right' : ''}`);
    if (play.k === 'pts') {
      card.append(logo(team, 'gcCallLogo'));
      const text = el('div', 'gcCallText');
      text.append(el('div', 'gcCallKind', play.n <= 3 ? KIND[play.n] : `+${play.n} points`), el('div', 'gcCallTeam', team.name));
      card.append(text, el('div', 'gcCallPts', `+${play.n}`));
    } else {
      const {head: h, text} = describe(play, live.teams, live.settings.basketball.bonusAt);
      if (play.i >= 0) card.append(logo(team, 'gcCallLogo small'));
      const box = el('div', 'gcCallText');
      box.append(el('div', 'gcCallKind', h));
      if (text) box.append(el('div', 'gcCallTeam', text));
      card.append(box);
    }
    parts.call.replaceChildren(card);
    card.style.animationDuration = ms + 'ms';
  }

  function ballFlight(play, ms) {
    const fx = parts.svg.querySelector('.gcFx');
    const [sx, sy] = shotSpot(play);
    const ex = rimX(play.i), ey = 250;
    const shadow = svg('ellipse', {rx: 9, ry: 5, fill: '#0006'});
    const ball = svg('circle', {r: 9, class: 'gcBall'});
    const spot = svg('circle', {cx: sx, cy: sy, r: 14, class: `gcSpot t${play.i}`});
    fx.replaceChildren(spot, shadow, ball);
    const start = performance.now();
    const peak = play.n === 3 ? 150 : play.n === 2 ? 110 : 90;
    return new Promise(resolve => {
      const step = t => {
        const k = Math.min(1, (t - start) / ms);
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        const x = sx + (ex - sx) * e, y = sy + (ey - sy) * e;
        const lift = Math.sin(Math.PI * k) * peak;
        shadow.setAttribute('cx', x); shadow.setAttribute('cy', y + 4);
        ball.setAttribute('cx', x); ball.setAttribute('cy', y - lift);
        ball.setAttribute('r', 9 + Math.sin(Math.PI * k) * 6);
        if (k < 1) requestAnimationFrame(step);
        else {
          const ring = svg('circle', {cx: ex, cy: ey, r: 10, class: `gcSwish t${play.i}`});
          fx.append(ring);
          parts.svg.querySelector(`.gcRim[data-i="${play.i}"]`)?.classList.add('hit');
          parts.svg.querySelector(`.gcLane[data-i="${play.i}"]`)?.classList.add('glow');
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  async function run() {
    if (busy) return;
    busy = true;
    while (queue.length) {
      // Fall behind (a burst of taps): skip to the last few.
      while (queue.length > 3) queue.shift();
      // Taken back before its turn: nothing to show.
      const play = onLog.get(queue.shift().id);
      if (!play) continue;
      const live = latest;
      current = play;
      paintState(live, live.games.basketball);
      const fast = queue.length > 0;
      if (play.k === 'pts') {
        root.classList.add('playing');
        await ballFlight(play, fast ? 650 : 1000);
        if (onLog.get(play.id)?.n === play.n) {
          callout(live, play, fast ? 1500 : 2600);
          await wait(fast ? 1500 : 2600);
        }
      } else {
        callout(live, play, fast ? 1400 : 2400);
        await wait(fast ? 1400 : 2400);
      }
      parts.svg.querySelector('.gcFx')?.replaceChildren();
      parts.svg.querySelectorAll('.hit,.glow').forEach(n => n.classList.remove('hit', 'glow'));
      parts.call.replaceChildren();
      root.classList.remove('playing');
      current = null;
    }
    busy = false;
    if (latest) paintState(latest, latest.games.basketball);
  }

  return {
    paint(live, now) {
      const g = live.games.basketball;
      const {plays, line, made} = gameLog(g);
      latest = live;
      onLog = new Map(plays.map(p => [p.id, p]));
      const nextShape = JSON.stringify([live.teams.map(t => [t.name, t.short, t.color, t.accent, t.logo.length, t.logoBacking]), live.style.dark, live.style.accent, live.style.brandLogo?.length]);
      if (nextShape !== shape) { shape = nextShape; build(live); }
      root.classList.toggle('bugTop', live.style.position.startsWith('top'));
      parts.title.textContent = live.fans?.title || `${live.teams[0].name} vs ${live.teams[1].name}`;
      // New plays animate; the ones already there when the page opened don't.
      if (!seen) seen = new Set(plays.map(p => p.id));
      for (const play of plays) {
        if (seen.has(play.id)) continue;
        seen.add(play.id);
        if (now - play.t < 20000) queue.push(play);
      }
      if (seen.size > 400) seen = new Set(plays.map(p => p.id));
      paintFeed(live, plays);
      paintLine(live, g, line);
      paintMade(live, g, plays, made);
      // A basket taken back while its card is up: take the card down.
      if (current?.k === 'pts' && onLog.get(current.id)?.n !== current.n) parts.call.replaceChildren();
      paintState(live, g);
      if (queue.length) run();
    },
  };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
