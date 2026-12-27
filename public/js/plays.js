// Play-by-play for the basketball gamecast, written from what the scorebug
// operator already does: +1/+2/+3 taps, team fouls, timeouts and period
// changes. No individual stats: each play is "Homewood, 3-pointer".
//
// A play: {id, t, k, i, n, p, c, s}
//   k: 'pts' (n points), 'foul' (n = team fouls after), 'to' (n = timeouts
//      left), 'per' (period started, p), 'fix' (score corrected down)
//   i: team index (0 left, 1 right; -1 for period plays)
//   p: period, c: game clock text at the time, s: score after [left, right]
import {clockText, remaining} from './common.js';

export const MAX_PLAYS = 60;

export function snapshot(doc) {
  const g = doc.games?.basketball;
  if (doc.sport !== 'basketball' || !g) return null;
  return {score: [...g.score], fouls: [...g.fouls], timeouts: [...g.timeouts], period: g.period};
}

let counter = 0;
const playId = now => `${now.toString(36)}${(counter++ % 1296).toString(36).padStart(2, '0')}`;

// Compares the game before and after a change and writes the plays it shows.
export function notePlays(before, doc, now) {
  if (!before || doc.sport !== 'basketball') return;
  const g = doc.games.basketball;
  let plays = Array.isArray(g.plays) ? g.plays : [];
  const clock = clockText(remaining(g.game, now), true);
  const add = play => plays.push({id: playId(now), t: now, p: g.period, c: clock, s: [...g.score], ...play});
  // A new game (or the score reset to 0–0): start the log over.
  if (g.score[0] === 0 && g.score[1] === 0 && before.score[0] + before.score[1] > 0) plays = [];
  else {
    // Next period resets team fouls (and sometimes timeouts): that's not an undo.
    const newPeriod = g.period !== before.period;
    if (newPeriod) add({k: 'per', i: -1, n: 0});
    for (const i of [0, 1]) {
      const delta = g.score[i] - before.score[i];
      if (delta > 0) add({k: 'pts', i, n: delta});
      else if (delta < 0) {
        // Taking points back: drop the matching play if it was the team's last.
        const at = lastIndex(plays, p => p.i === i && (p.k === 'pts' || p.k === 'fix'));
        if (at >= 0 && plays[at].k === 'pts' && plays[at].n === -delta) plays.splice(at, 1);
        else add({k: 'fix', i, n: delta});
        fixScores(plays, i, g.score[i]);
      }
      const fouls = g.fouls[i] - before.fouls[i];
      if (fouls > 0) add({k: 'foul', i, n: g.fouls[i]});
      else if (fouls < 0 && !newPeriod) removeLast(plays, p => p.i === i && p.k === 'foul');
      const tos = g.timeouts[i] - before.timeouts[i];
      if (tos < 0) add({k: 'to', i, n: g.timeouts[i]});
      else if (tos > 0 && !newPeriod) removeLast(plays, p => p.i === i && p.k === 'to');
    }
  }
  g.plays = plays.slice(-MAX_PLAYS);
}

function lastIndex(list, test) {
  for (let k = list.length - 1; k >= 0; k -= 1) if (test(list[k])) return k;
  return -1;
}
function removeLast(list, test) {
  const at = lastIndex(list, test);
  if (at >= 0) list.splice(at, 1);
}
// After a correction, later plays can't show a higher score than the team has.
function fixScores(plays, i, score) {
  for (let k = plays.length - 1; k >= 0 && plays[k].s[i] > score; k -= 1) plays[k].s[i] = score;
}

// Points per period from the score after each play, in the order periods came.
export function lineScore(plays, score) {
  const order = [];
  const last = new Map();
  for (const play of plays || []) {
    if (play.p === 'PREGAME' || play.p === 'HALF' || play.p === 'FINAL') continue;
    if (!last.has(play.p)) order.push(play.p);
    last.set(play.p, play.s);
  }
  let prev = [0, 0];
  const rows = order.map(p => {
    const s = last.get(p);
    const pts = [Math.max(0, s[0] - prev[0]), Math.max(0, s[1] - prev[1])];
    prev = s;
    return {period: p, pts};
  });
  return {rows, total: score};
}

// Made baskets by kind, from the plays.
export function madeByKind(plays) {
  const made = [{ft: 0, two: 0, three: 0}, {ft: 0, two: 0, three: 0}];
  for (const play of plays || []) {
    if (play.k !== 'pts') continue;
    const m = made[play.i];
    if (play.n === 1) m.ft += 1;
    else if (play.n === 2) m.two += 1;
    else if (play.n === 3) m.three += 1;
  }
  return made;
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
    case 'fix': return {head: 'Score corrected', text: team};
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
