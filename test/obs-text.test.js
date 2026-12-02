import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultTextSettings, textValues} from '../public/js/obs-text.js';
import {defaultLive} from '../lib/defaults.js';

test('text sources: home/away follow the chosen side, bonus and timeouts read right', () => {
  const live = defaultLive();
  live.sport = 'basketball';
  live.teams[0].name = 'Homewood'; live.teams[0].short = 'HW';
  live.teams[1].name = 'Mountain Brook'; live.teams[1].short = 'MB';
  const g = live.games.basketball;
  g.score = [41, 37]; g.fouls = [2, 6]; g.timeouts = [3, 1]; g.arrow = 1; g.period = '3rd';
  g.game = {ms: 312000, end: 0};
  const settings = defaultTextSettings();
  let v = textValues(live, 0, settings);
  assert.equal(v.homeTeam, 'Homewood');
  assert.equal(v.homeScore, '41');
  assert.equal(v.clock, '5:12');
  assert.equal(v.homeBonus, 'BONUS');   // Mountain Brook has 6 fouls
  assert.equal(v.awayBonus, '');
  assert.equal(v.homeTimeouts, '●●●');
  assert.equal(v.possession, 'MB');
  v = textValues(live, 0, {...settings, leftIs: 'away'});
  assert.equal(v.homeTeam, 'Mountain Brook');
  assert.equal(v.awayScore, '41');
});
