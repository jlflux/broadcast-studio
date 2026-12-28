import test from 'node:test';
import assert from 'node:assert/strict';
import {currentRun, gameLog, notePlays, snapshot, describe, swapPlays} from '../public/js/plays.js';
import {defaultLive} from '../lib/defaults.js';
import {validLive} from '../lib/validate.js';

function hoops() {
  const doc = defaultLive();
  doc.sport = 'basketball';
  doc.games.basketball.period = '1st';
  return doc;
}
// Run a change the way the control panel does.
function change(doc, fn, now = 1000) {
  const before = snapshot(doc);
  fn(doc.games.basketball, doc);
  notePlays(before, doc, now);
}

test('score taps, fouls, timeouts and periods become plays', () => {
  const doc = hoops();
  change(doc, g => { g.score[0] += 3; });
  change(doc, g => { g.score[1] += 2; });
  change(doc, g => { g.fouls[1] += 1; });
  change(doc, g => { g.timeouts[0] -= 1; });
  change(doc, g => { g.period = '2nd'; });
  change(doc, g => { g.score[0] += 1; });
  const plays = doc.games.basketball.plays;
  assert.deepEqual(plays.map(p => [p.k, p.i, p.n, p.p]), [['pts', 0, 3, '1st'], ['pts', 1, 2, '1st'], ['foul', 1, 1, '1st'], ['to', 0, doc.games.basketball.timeouts[0], '1st'], ['per', -1, 0, '2nd'], ['pts', 0, 1, '2nd']]);
  assert.deepEqual(plays.at(-1).s, [4, 2]);
  assert.ok(validLive(doc));
  assert.equal(describe(plays[0], doc.teams).head, '3-pointer');
});

test('a 3 entered twice, then ticked down, leaves just the real one', () => {
  const doc = hoops();
  change(doc, g => { g.period = '4th'; });
  change(doc, g => { g.score[0] += 3; });
  change(doc, g => { g.score[1] += 3; });
  const real = structuredClone(doc.games.basketball.plays);
  change(doc, g => { g.score[1] += 3; });
  change(doc, g => { g.score[1] -= 1; });
  assert.equal(describe(doc.games.basketball.plays.at(-1), doc.teams).head, '2-point basket');
  change(doc, g => { g.score[1] -= 1; });
  change(doc, g => { g.period = 'FINAL'; });
  change(doc, g => { g.score[1] -= 1; });
  const g = doc.games.basketball;
  assert.deepEqual(g.plays.slice(0, -1), real);
  assert.deepEqual([g.plays.at(-1).k, g.plays.at(-1).s], ['per', [3, 3]]);
  const log = gameLog(g);
  assert.deepEqual(log.line, {'4th': [3, 3]});
  assert.deepEqual(log.made, [{ft: 0, two: 0, three: 1}, {ft: 0, two: 0, three: 1}]);
  assert.ok(validLive(doc));
});

test('a long game keeps every quarter, after the log has dropped its first plays', () => {
  const doc = hoops();
  for (const period of ['1st', '2nd', 'HALF', '3rd', '4th', 'FINAL']) {
    change(doc, g => { g.period = period; });
    if (period === 'HALF' || period === 'FINAL') continue;
    for (let k = 0; k < 15; k += 1) {
      change(doc, g => { g.score[0] += 1; });
      change(doc, g => { g.score[1] += 2; g.fouls[0] += 1; });
    }
  }
  const g = doc.games.basketball;
  assert.equal(g.plays.length, 60);
  assert.deepEqual(gameLog(g).line, {'1st': [15, 30], '2nd': [15, 30], '3rd': [15, 30], '4th': [15, 30]});
  assert.deepEqual(gameLog(g).made, [{ft: 60, two: 0, three: 0}, {ft: 0, two: 60, three: 0}]);
  assert.ok(validLive(doc));
  // 0–0 set by something that doesn't write plays still reads as a new game.
  g.score = [0, 0];
  assert.deepEqual([gameLog(g).plays, gameLog(g).line], [[], {}]);
  change(doc, h => { h.score = [2, 0]; h.period = '1st'; });
  assert.deepEqual(g.plays.map(p => p.k), ['per', 'pts']);
  assert.deepEqual(gameLog(g).line, {'1st': [2, 0]});
});

test('quarters always add up to the score, even when it changed elsewhere; sides swap', () => {
  const doc = hoops();
  change(doc, g => { g.score[0] += 3; });
  change(doc, g => { g.period = '2nd'; });
  const g = doc.games.basketball;
  g.score = [7, 2];
  assert.deepEqual(gameLog(g).line, {'1st': [3, 0], '2nd': [4, 2]});
  g.score = [2, 2];
  assert.deepEqual(gameLog(g).line, {'1st': [2, 0], '2nd': [0, 2]});
  change(doc, h => { h.score[1] += 2; });
  g.score.reverse();
  swapPlays(g);
  assert.deepEqual(gameLog(g).line, {'1st': [0, 2], '2nd': [4, 0]});
  assert.equal(g.plays.at(-1).i, 0);
});

test('taking back the exact points removes the play', () => {
  const doc = hoops();
  change(doc, g => { g.score[0] += 3; });
  change(doc, g => { g.score[1] += 2; });
  change(doc, g => { g.score[0] -= 3; });
  assert.deepEqual(doc.games.basketball.plays.map(p => [p.i, p.n, p.s]), [[1, 2, [0, 2]]]);
});

test('line score, made baskets and the current run', () => {
  const doc = hoops();
  change(doc, g => { g.score[0] += 2; });
  change(doc, g => { g.score[0] += 3; });
  change(doc, g => { g.score[1] += 1; });
  change(doc, g => { g.period = '2nd'; });
  change(doc, g => { g.score[1] += 2; });
  change(doc, g => { g.score[1] += 2; });
  const g = doc.games.basketball;
  assert.deepEqual(gameLog(g).line, {'1st': [5, 1], '2nd': [0, 4]});
  assert.deepEqual(gameLog(g).made, [{ft: 0, two: 1, three: 1}, {ft: 1, two: 2, three: 0}]);
  assert.deepEqual(currentRun(g.plays), {team: 1, pts: 5});
});

test('football changes write no plays', () => {
  const doc = defaultLive();
  doc.sport = 'football';
  const before = snapshot(doc);
  doc.games.football.score[0] += 7;
  notePlays(before, doc, 1);
  assert.equal(doc.games.football.plays, undefined);
});

test('Next period resetting team fouls keeps the foul plays', () => {
  const doc = hoops();
  change(doc, g => { g.fouls[0] = 3; });
  change(doc, g => { g.period = '2nd'; g.fouls = [0, 0]; });
  assert.deepEqual(doc.games.basketball.plays.map(p => p.k), ['foul', 'per']);
});
