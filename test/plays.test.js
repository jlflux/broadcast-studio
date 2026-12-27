import test from 'node:test';
import assert from 'node:assert/strict';
import {currentRun, lineScore, madeByKind, notePlays, snapshot, describe} from '../public/js/plays.js';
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

test('-1 after a +2 takes the basket back; a new game clears the log', () => {
  const doc = hoops();
  change(doc, g => { g.score[0] += 2; });
  change(doc, g => { g.score[1] += 3; });
  change(doc, g => { g.score[0] -= 1; });
  change(doc, g => { g.score[0] -= 1; });
  let plays = doc.games.basketball.plays;
  // The -1 didn't match the +2 the first time, so it's a correction; the second -1 then can't match a +2 either.
  assert.equal(plays.filter(p => p.k === 'pts').length, 2);
  assert.deepEqual(plays.at(-1).s, [0, 3]);
  change(doc, g => { g.score[1] -= 3; });
  plays = doc.games.basketball.plays;
  assert.equal(plays.length, 0);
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
  const line = lineScore(g.plays, g.score);
  assert.deepEqual(line.rows, [{period: '1st', pts: [5, 1]}, {period: '2nd', pts: [0, 4]}]);
  assert.deepEqual(madeByKind(g.plays), [{ft: 0, two: 1, three: 1}, {ft: 1, two: 2, three: 0}]);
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
