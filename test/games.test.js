import test from 'node:test';
import assert from 'node:assert/strict';
import {validDoc, docKind} from '../lib/validate.js';
import {defaultGames} from '../lib/defaults.js';

test('games doc: lineup and past games', () => {
  assert.equal(docKind('games'), 'games');
  const doc = defaultGames();
  assert.ok(validDoc('games', doc));
  doc.lineup.push({id: 'g1', sport: 'basketball', left: 't3', right: 't4', title: 'Girls varsity'});
  doc.current = 'g1';
  doc.past.push({id: 'p1', at: Date.now(), sport: 'basketball', title: 'Boys varsity', period: '4th', score: [61, 58],
    teams: [{name: 'Homewood', short: 'HW', color: '#c8102e'}, {name: 'Mountain Brook', short: 'MB', color: '#0b2d6b'}],
    stats: {teams: [{players: []}, {players: []}], events: []}});
  assert.ok(validDoc('games', doc));
  assert.ok(!validDoc('games', {...doc, lineup: [{...doc.lineup[0], sport: 'curling'}]}));
  assert.ok(!validDoc('games', {...doc, past: [{...doc.past[0], score: [61]}]}));
});
