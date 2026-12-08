import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanBreaks, createBreaks, findMedia, timeLeft} from '../public/js/commercials.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A pretend OBS: scenes with items, one program scene, media that plays for a while.
function fakeObs({items, stale = false}) {
  const obs = {state: 'on', current: 'Game', log: [], media: {}};
  obs.request = async (type, data = {}) => {
    obs.log.push([type, data]);
    switch (type) {
      case 'GetSceneItemList': return {sceneItems: items[data.sceneName] || []};
      case 'GetGroupSceneItemList': return {sceneItems: items[data.sceneName] || []};
      case 'GetCurrentProgramScene': return {currentProgramSceneName: obs.current};
      case 'TriggerMediaInputAction': {
        const m = obs.media[data.inputName] ||= {state: stale ? 'OBS_MEDIA_STATE_ENDED' : 'OBS_MEDIA_STATE_NONE', polls: 0};
        if (data.mediaAction.endsWith('RESTART')) { m.restarted = true; m.polls = 0; }
        if (data.mediaAction.endsWith('STOP')) m.state = 'OBS_MEDIA_STATE_STOPPED';
        return {};
      }
      case 'GetMediaInputStatus': {
        const m = obs.media[data.inputName];
        m.polls += 1;
        // Before the restart lands it still says ENDED (the stale state), then plays 3 polls, then ends.
        if (m.polls === 1 && stale) m.state = 'OBS_MEDIA_STATE_ENDED';
        else if (m.polls <= 4) m.state = 'OBS_MEDIA_STATE_PLAYING';
        else m.state = 'OBS_MEDIA_STATE_ENDED';
        return {mediaState: m.state, mediaCursor: m.polls * 1000, mediaDuration: 4000};
      }
      default: return {};
    }
  };
  return obs;
}

test('finds the video in a scene, a group or a nested scene', async () => {
  const obs = fakeObs({items: {
    Ad1: [{sourceName: 'Logo', inputKind: 'image_source', sceneItemIndex: 1}, {sourceName: 'Spot', inputKind: 'ffmpeg_source', sceneItemIndex: 0}],
    Ad2: [{sourceName: 'Box', isGroup: true, sceneItemIndex: 0}], Box: [{sourceName: 'GroupClip', inputKind: 'vlc_source'}],
    Ad3: [{sourceName: 'Inner', sourceType: 'OBS_SOURCE_TYPE_SCENE', sceneItemIndex: 0}], Inner: [{sourceName: 'NestedClip', inputKind: 'ffmpeg_source'}],
    Empty: [{sourceName: 'Text', inputKind: 'text_ft2_source_v2'}],
  }});
  assert.equal(await findMedia(obs, 'Ad1'), 'Spot');
  assert.equal(await findMedia(obs, 'Ad2'), 'GroupClip');
  assert.equal(await findMedia(obs, 'Ad3'), 'NestedClip');
  assert.equal(await findMedia(obs, 'Empty'), '');
});

test('plays a commercial and goes back to the live scene when it ends, ignoring a stale end', async () => {
  const obs = fakeObs({items: {Ad1: [{sourceName: 'Spot', inputKind: 'ffmpeg_source'}]}, stale: true});
  const moves = [];
  const states = [];
  const breaks = createBreaks(obs, {
    getSettings: () => ({how: 'wipe', auto: true, slots: [{label: 'Spot 1', scene: 'Ad1'}]}),
    goTo: async (scene, how, after) => { moves.push([scene, how]); obs.current = scene; await after?.(); },
    onChange: s => states.push(s?.phase || 'idle'), pollMs: 5,
  });
  await breaks.play(0);
  assert.deepEqual(moves, [['Ad1', 'wipe']]);
  assert.ok(obs.media.Spot.restarted);
  await wait(120);
  assert.deepEqual(moves, [['Ad1', 'wipe'], ['Game', 'wipe']]);
  assert.equal(breaks.state, null);
  assert.ok(states.includes('playing') && states.includes('ended') && states.at(-1) === 'idle');
});

test('Back returns early; a second commercial keeps the original scene to return to', async () => {
  const obs = fakeObs({items: {Ad1: [{sourceName: 'A', inputKind: 'ffmpeg_source'}], Ad2: [{sourceName: 'B', inputKind: 'ffmpeg_source'}]}});
  const moves = [];
  const breaks = createBreaks(obs, {
    getSettings: () => ({how: 'fade', auto: false, slots: [{label: '', scene: 'Ad1'}, {label: 'Two', scene: 'Ad2'}]}),
    goTo: async (scene, how, after) => { moves.push(scene); obs.current = scene; await after?.(); }, pollMs: 5,
  });
  await breaks.play(0);
  await breaks.play(1);
  assert.equal(breaks.state.returnTo, 'Game');
  assert.equal(breaks.state.label, 'Two');
  await wait(60);
  assert.equal(breaks.state.phase, 'ended', 'auto-return off: holds on the commercial');
  await breaks.back();
  assert.deepEqual(moves, ['Ad1', 'Ad2', 'Game']);
  assert.equal(breaks.state, null);
});

test('settings are cleaned and time left reads M:SS', () => {
  assert.deepEqual(cleanBreaks({how: 'zoom', slots: [{label: 'x'.repeat(40), scene: 'S'}]}), {how: 'cut', auto: true, slots: [{label: 'x'.repeat(24), scene: 'S'}]});
  assert.equal(timeLeft({cursor: 1000, duration: 75500}), '1:15');
  assert.equal(timeLeft(null), '');
});

test('lined-up commercials play one after another, scene to scene, then back to the game', async () => {
  const obs = fakeObs({items: {Ad1: [{sourceName: 'A', inputKind: 'ffmpeg_source'}], Ad2: [{sourceName: 'B', inputKind: 'ffmpeg_source'}], Ad3: [{sourceName: 'C', inputKind: 'ffmpeg_source'}]}});
  const moves = [];
  const breaks = createBreaks(obs, {
    getSettings: () => ({how: 'cut', auto: true, slots: [{label: 'One', scene: 'Ad1'}, {label: 'Two', scene: 'Ad2'}, {label: 'Three', scene: 'Ad3'}]}),
    goTo: async (scene, how, after) => { moves.push(scene); obs.current = scene; await after?.(); }, pollMs: 5,
  });
  await breaks.tap(0);
  await breaks.tap(2);
  await breaks.tap(1);
  await breaks.tap(2); // taken back out
  await breaks.tap(2);
  assert.deepEqual(breaks.state.queue, [1, 2]);
  await wait(250);
  assert.deepEqual(moves, ['Ad1', 'Ad2', 'Ad3', 'Game']);
  assert.equal(breaks.state, null);
});

test('Play all lines up every commercial; Skip jumps to the next', async () => {
  const obs = fakeObs({items: {Ad1: [{sourceName: 'A', inputKind: 'ffmpeg_source'}], Ad2: [{sourceName: 'B', inputKind: 'ffmpeg_source'}]}});
  const moves = [];
  const breaks = createBreaks(obs, {
    getSettings: () => ({how: 'cut', auto: false, slots: [{label: '', scene: 'Ad1'}, {label: '', scene: ''}, {label: '', scene: 'Ad2'}]}),
    goTo: async (scene, how, after) => { moves.push(scene); obs.current = scene; await after?.(); }, pollMs: 1000,
  });
  await breaks.playAll();
  assert.deepEqual(breaks.state.queue, [2]);
  await breaks.skip();
  assert.equal(breaks.state.index, 2);
  await breaks.skip(); // nothing left: back to the game
  assert.deepEqual(moves, ['Ad1', 'Ad2', 'Game']);
  assert.equal(breaks.state, null);
});
