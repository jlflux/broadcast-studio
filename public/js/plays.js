// Play-by-play for the basketball gamecast, written from what the scorebug
// operator already does: +1/+2/+3 taps, team fouls, timeouts and period
// changes. No individual stats: each play is "Homewood, 3-pointer".
//
// A play: {id, t, k, i, n, p, c, s}
//   k: 'pts' (n points), 'foul' (n = team fouls after), 'to' (n = timeouts
//      left), 'per' (period started, p). Older logs may hold 'fix' (a score
//      correction); those aren't shown or kept any more.
//   i: team index (0 left, 1 right; -1 for period plays)
//   p: period, c: game clock text at the time, s: score after [left, right]
//
// Next to the log, the game keeps running totals in g.box: points by period
// (line) and made baskets by kind (made). The log only holds the last plays, so
// these can't be added up from it.
import {clockText, remaining} from './common.js';

export const MAX_PLAYS = 60;

export function snapshot(doc) {
  const g = doc.games?.basketball;
  if (doc.sport !== 'basketball' || !g) return null;
  return {score: [...g.score], fouls: [...g.fouls], timeouts: [...g.timeouts], period: g.period};
}

let counter = 0;
const playId = now => `${now.toString(36)}${(counter++ % 1296).toString(36).padStart(2, '0')}`;

// ── Points by period and made baskets ──
const ORDER = ['1st', '2nd', '3rd', '4th', 'OT', '2OT', '3OT', '4OT', '5OT'];
const inOrder = line => ORDER.filter(p => line[p]);
const emptyBox = () => ({line: {}, made: [[0, 0, 0], [0, 0, 0]]});
const total = (line, i) => inOrder(line).reduce((n, p) => n + line[p][i], 0);

// The period that points belong to: halftime counts as the 2nd, after the final
// horn as the last period played.
function quarterOf(period, line) {
  if (period === 'PREGAME') return '1st';
  if (period === 'HALF') return '2nd';
  if (ORDER.includes(period)) return period;
  return inOrder(line).at(-1) || '4th';
}

function addPoints(box, period, i, n) {
  const q = quarterOf(period, box.line);
  box.line[q] ||= [0, 0];
  box.line[q][i] = Math.max(0, box.line[q][i] + n);
}

// The periods always add up to the score, however it was changed: extra points
// go to the period being played, missing ones come off the latest periods.
function settle(box, score, period) {
  for (const i of [0, 1]) {
    let diff = score[i] - total(box.line, i);
    if (diff > 0) addPoints(box, period, i, diff);
    for (const p of inOrder(box.line).reverse()) {
      if (diff >= 0) break;
      const take = Math.min(-diff, box.line[p][i]);
      box.line[p][i] -= take;
      diff += take;
    }
  }
  return box;
}

const count = (box, i, n, by) => { if (n >= 1 && n <= 3) box.made[i][n - 1] = Math.max(0, box.made[i][n - 1] + by); };

// A game from before totals were kept: work them out from the log it has.
function boxFromPlays(plays, score, period) {
  const box = emptyBox();
  for (const play of plays) {
    if (play.k !== 'pts') continue;
    addPoints(box, play.p, play.i, play.n);
    count(box, play.i, play.n, 1);
  }
  return settle(box, score, period);
}

// What the gamecast shows for this game.
export function gameLog(g) {
  let plays = (Array.isArray(g.plays) ? g.plays : []).filter(p => p.k !== 'fix');
  // 0–0 with baskets in the log is a new game the log hasn't caught up with.
  const stale = g.score[0] + g.score[1] === 0 && plays.some(p => p.k === 'pts');
  if (stale) plays = [];
  const box = stale ? emptyBox() : g.box ? settle(structuredClone(g.box), g.score, g.period) : boxFromPlays(plays, g.score, g.period);
  return {plays, line: box.line, made: box.made.map(([ft, two, three]) => ({ft, two, three}))};
}

// Compares the game before and after a change and writes the plays it shows.
export function notePlays(before, doc, now) {
  if (!before || doc.sport !== 'basketball') return;
  const g = doc.games.basketball;
  let plays = (Array.isArray(g.plays) ? g.plays : []).filter(p => p.k !== 'fix');
  const leftover = before.score[0] + before.score[1] === 0 && plays.some(p => p.k === 'pts');
  const had = before.score[0] + before.score[1] > 0 || leftover;
  // A new game (or the score reset to 0–0): start over.
  if (g.score[0] === 0 && g.score[1] === 0 && had) { g.plays = []; g.box = emptyBox(); return; }
  // The score was already 0–0 but the log still has the last game in it.
  if (leftover) { plays = []; g.box = emptyBox(); }
  const box = g.box ? g.box : boxFromPlays(plays, before.score, before.period);
  const clock = clockText(remaining(g.game, now), true);
  const add = play => plays.push({id: playId(now), t: now, p: g.period, c: clock, s: [...g.score], ...play});
  // Next period resets team fouls (and sometimes timeouts): that's not an undo.
  const newPeriod = g.period !== before.period;
  if (newPeriod) add({k: 'per', i: -1, n: 0});
  for (const i of [0, 1]) {
    const delta = g.score[i] - before.score[i];
    if (delta > 0) { add({k: 'pts', i, n: delta}); addPoints(box, g.period, i, delta); count(box, i, delta, 1); }
    else if (delta < 0) takeBack(plays, box, i, -delta);
    const fouls = g.fouls[i] - before.fouls[i];
    if (fouls > 0) add({k: 'foul', i, n: g.fouls[i]});
    else if (fouls < 0 && !newPeriod) removeLast(plays, p => p.i === i && p.k === 'foul');
    const tos = g.timeouts[i] - before.timeouts[i];
    if (tos < 0) add({k: 'to', i, n: g.timeouts[i]});
    else if (tos > 0 && !newPeriod) removeLast(plays, p => p.i === i && p.k === 'to');
  }
  if (ORDER.includes(g.period)) box.line[g.period] ||= [0, 0];
  g.box = settle(box, g.score, g.period);
  g.plays = plays.slice(-MAX_PLAYS);
}

// Points taken off a team come off its latest basket: −1 turns a 3 into a 2,
// and once all its points are gone the play is gone too. So a basket entered
// twice, then ticked down, leaves the real one with nothing after it.
function takeBack(plays, box, i, points) {
  let left = points;
  while (left > 0) {
    const at = lastIndex(plays, p => p.i === i && p.k === 'pts');
    if (at < 0) return;
    const play = plays[at];
    const take = Math.min(left, play.n);
    left -= take;
    addPoints(box, play.p, i, -take);
    count(box, i, play.n, -1);
    for (let k = at; k < plays.length; k += 1) plays[k].s[i] = Math.max(0, plays[k].s[i] - take);
    play.n -= take;
    if (play.n > 0) count(box, i, play.n, 1);
    else plays.splice(at, 1);
  }
}

// The two teams trade sides.
export function swapPlays(g) {
  const swap = list => [list[1], list[0]];
  if (Array.isArray(g.plays)) g.plays.forEach(p => { if (p.i >= 0) p.i = 1 - p.i; p.s = swap(p.s); });
  if (g.box) { for (const p of Object.keys(g.box.line)) g.box.line[p] = swap(g.box.line[p]); g.box.made = swap(g.box.made); }
}

function lastIndex(list, test) {
  for (let k = list.length - 1; k >= 0; k -= 1) if (test(list[k])) return k;
  return -1;
}
function removeLast(list, test) {
  const at = lastIndex(list, test);
  if (at >= 0) list.splice(at, 1);
}

// The scoring run going on now: team and points since the other team last scored.
export function currentRun(plays) {
  let team = -1;
  let pts = 0;
  for (let k = (plays || []).length - 1; k >= 0; k -= 1) {
    const play = plays[k];
    if (play.k !== 'pts') continue;
    if (team === -1) team = play.i;
    if (play.i !== team) break;
    pts += play.n;
  }
  return {team, pts};
}

export const ORDINAL_NAME = {'1st': '1st quarter', '2nd': '2nd quarter', '3rd': '3rd quarter', '4th': '4th quarter', OT: 'overtime', '2OT': '2nd overtime', '3OT': '3rd overtime', HALF: 'halftime', FINAL: 'final', PREGAME: 'pregame'};

// One line of text for a play.
export function describe(play, teams, bonusAt = 5) {
  const team = teams[play.i]?.name || '';
  switch (play.k) {
    case 'pts': return {head: play.n === 1 ? 'Free throw' : play.n === 2 ? '2-point basket' : play.n === 3 ? '3-pointer' : `+${play.n} points`, text: team};
    case 'foul': return {head: 'Team foul', text: `${team} · ${play.n} ${play.n === 1 ? 'foul' : 'fouls'}${play.n >= bonusAt ? ` · ${teams[1 - play.i]?.name || ''} in the bonus` : ''}`};
    case 'to': return {head: 'Timeout', text: `${team} · ${play.n} left`};
    case 'per': {
      if (play.p === 'HALF') return {head: 'Halftime', text: ''};
      if (play.p === 'FINAL') return {head: 'Final', text: ''};
      if (play.p === 'PREGAME') return {head: 'Pregame', text: ''};
      return {head: `Start of the ${ORDINAL_NAME[play.p] || play.p}`, text: ''};
    }
    default: return {head: '', text: ''};
  }
}
