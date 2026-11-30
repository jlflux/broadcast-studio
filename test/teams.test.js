import test from 'node:test';
import assert from 'node:assert/strict';
import {engineSport, linkRosters, playsSport, rosterFor, rosterSports, sameSquad, savedTeamFor, sortTeams, teamLabel, teamTag} from '../public/js/teams.js';

// An older library: one Homewood, rosters matched by name.
function oldLibrary() {
  return {
    teams: [{id: 'hw', name: 'Homewood'}, {id: 'mb', name: 'Mountain Brook'}],
    rosters: [
      {id: 'r1', name: 'Homewood', sport: 'basketball', players: [{id: 'p1', num: '1', name: 'Boy One'}]},
      {id: 'r2', name: 'Homewood', sport: 'football', players: [{id: 'p2', num: '7', name: 'QB'}]},
      {id: 'r3', name: 'Mountain Brook', sport: 'basketball', players: []},
    ],
  };
}

test('labels say which team it is; the scorebug name stays the school', () => {
  assert.equal(teamLabel({name: 'Homewood', sport: 'basketball', gender: 'girls'}), 'Homewood · Girls basketball');
  assert.equal(teamLabel({name: 'Homewood', sport: 'basketball', gender: 'boys', level: 'jv'}), 'Homewood · Boys basketball · JV');
  assert.equal(teamLabel({name: 'Homewood', sport: 'flag'}), 'Homewood · Flag football');
  assert.equal(teamLabel({name: 'Homewood', sport: 'football', level: 'varsity'}), 'Homewood · Football');
  assert.equal(teamLabel({name: 'Homewood'}), 'Homewood');
  assert.equal(teamTag({gender: 'girls'}), 'Girls');
  assert.equal(engineSport('flag'), 'football');
  assert.deepEqual(rosterSports({sport: 'flag'}), ['football']);
  assert.deepEqual(rosterSports({}), ['basketball', 'football']);
  assert.ok(playsSport({sport: 'flag'}, 'football'));
  assert.ok(!playsSport({sport: 'basketball', gender: 'girls'}, 'football'));
  assert.ok(playsSport({}, 'basketball'));
});

test('two Homewoods are different teams unless sport, gender and level all match', () => {
  const boys = {name: 'Homewood', sport: 'basketball', gender: 'boys'};
  assert.ok(!sameSquad(boys, {name: 'Homewood', sport: 'basketball', gender: 'girls'}));
  assert.ok(!sameSquad(boys, {name: 'Homewood', sport: 'basketball', gender: 'boys', level: 'jv'}));
  assert.ok(sameSquad(boys, {name: 'homewood ', sport: 'basketball', gender: 'boys', level: 'varsity'}));
  const sorted = sortTeams([{name: 'Homewood', sport: 'flag'}, {name: 'Homewood', sport: 'basketball', gender: 'girls'}, {name: 'Homewood', sport: 'basketball', gender: 'boys'}, {name: 'Briarwood'}]);
  assert.deepEqual(sorted.map(teamLabel), ['Briarwood', 'Homewood · Boys basketball', 'Homewood · Girls basketball', 'Homewood · Flag football']);
});

test('older rosters keep working, get linked once, and then a second Homewood has its own roster', () => {
  const lib = oldLibrary();
  // Before linking: found by name (only one Homewood).
  assert.equal(rosterFor(lib, lib.teams[0], 'basketball').id, 'r1');
  assert.ok(linkRosters(lib));
  assert.deepEqual(lib.rosters.map(r => r.teamId), ['hw', 'hw', 'mb']);
  assert.equal(linkRosters(lib), false); // already linked
  // Add Homewood girls basketball with its own roster.
  lib.teams.push({id: 'hwg', name: 'Homewood', sport: 'basketball', gender: 'girls'});
  lib.rosters.push({id: 'r4', teamId: 'hwg', name: 'Homewood', sport: 'basketball', players: [{id: 'g1', num: '3', name: 'Girl One'}]});
  assert.equal(rosterFor(lib, lib.teams[0], 'basketball').id, 'r1');
  assert.equal(rosterFor(lib, lib.teams[2], 'basketball').id, 'r4');
  // A scorebug side remembers which one it was loaded from.
  assert.equal(savedTeamFor(lib, {name: 'Homewood', libId: 'hwg'}, 'basketball').id, 'hwg');
  assert.equal(savedTeamFor(lib, {name: 'Homewood', libId: 'hw'}, 'basketball').id, 'hw');
  // No id (an older game): prefer the team that plays this sport.
  assert.equal(savedTeamFor(lib, {name: 'Homewood'}, 'basketball').id, 'hwg');
  assert.equal(savedTeamFor(lib, {name: 'Homewood'}, 'football').id, 'hw');
});

test('an unlinked roster is never handed to the wrong team when two share a name', () => {
  const lib = oldLibrary();
  lib.teams.push({id: 'hwg', name: 'Homewood', sport: 'basketball', gender: 'girls'});
  assert.equal(rosterFor(lib, lib.teams[2], 'basketball'), null);
  assert.equal(linkRosters(lib), true); // Mountain Brook still links
  assert.equal(lib.rosters[0].teamId, undefined); // Homewood's is ambiguous, left alone
});
