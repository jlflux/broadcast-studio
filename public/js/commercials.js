// Commercials: switch OBS to a scene, play the video in it from the top, and
// go back to the scene that was live when the video ends (or on Back).
// Commercials can be lined up: tap others while one plays (or Play all) and
// each one follows the last straight from scene to scene, then back to the game.
//
// The scene switch itself is passed in (goTo), so the control panel can do it
// under a wipe, with OBS's Fade, or as a cut. This module only talks to OBS
// for the video: finding it in the scene, restarting it, and watching it play.

export const MEDIA_KINDS = ['ffmpeg_source', 'vlc_source'];
const PLAYING = 'OBS_MEDIA_STATE_PLAYING';
const DONE = ['OBS_MEDIA_STATE_ENDED', 'OBS_MEDIA_STATE_STOPPED'];
const ACTION = name => `OBS_WEBSOCKET_MEDIA_INPUT_ACTION_${name}`;

export function defaultBreaks() {
  return {how: 'cut', auto: true, slots: []};
}

export function cleanBreaks(saved) {
  const base = defaultBreaks();
  const value = saved && typeof saved === 'object' ? saved : {};
  return {
    how: ['wipe', 'fade', 'cut'].includes(value.how) ? value.how : base.how,
    auto: value.auto !== false,
    slots: (Array.isArray(value.slots) ? value.slots : []).slice(0, 8).map(slot => ({
      label: String(slot?.label || '').slice(0, 24),
      scene: String(slot?.scene || '').slice(0, 200),
    })),
  };
}

// The first video (Media Source or VLC source) in a scene, looking one level
// into groups and nested scenes. Returns its input name, or '' if none.
export async function findMedia(obs, sceneName, depth = 0) {
  const {sceneItems = []} = await obs.request('GetSceneItemList', {sceneName});
  // Top of the OBS list first, like the Sources dock.
  const items = sceneItems.slice().sort((a, b) => (b.sceneItemIndex ?? 0) - (a.sceneItemIndex ?? 0));
  const direct = items.find(item => MEDIA_KINDS.includes(item.inputKind));
  if (direct) return direct.sourceName;
  if (depth > 0) return '';
  for (const item of items) {
    try {
      if (item.isGroup) {
        const group = await obs.request('GetGroupSceneItemList', {sceneName: item.sourceName});
        const found = (group.sceneItems || []).find(x => MEDIA_KINDS.includes(x.inputKind));
        if (found) return found.sourceName;
      } else if (item.sourceType === 'OBS_SOURCE_TYPE_SCENE') {
        const found = await findMedia(obs, item.sourceName, depth + 1);
        if (found) return found;
      }
    } catch {}
  }
  return '';
}

// goTo(scene, how) switches OBS and resolves once the switch has happened.
// onChange(state) hears every change; state is null when nothing is playing.
export function createBreaks(obs, {getSettings, goTo, onChange = () => {}, onError = () => {}, pollMs = 500, startTimeoutMs = 10000}) {
  let state = null;
  let timer = null;
  let run = 0;

  const emit = () => onChange(state && {...state});
  const stopPolling = () => { clearTimeout(timer); timer = null; };

  async function poll(id) {
    if (!state || id !== run) return;
    try {
      const status = await obs.request('GetMediaInputStatus', {inputName: state.media});
      if (!state || id !== run) return;
      state.cursor = Number(status.mediaCursor) || 0;
      state.duration = Number(status.mediaDuration) || 0;
      // Only trust "ended" after the video has been seen playing: a video that
      // hasn't started yet can still report the end of its last run.
      if (status.mediaState === PLAYING) state.seenPlaying = true;
      if (state.seenPlaying && DONE.includes(status.mediaState)) {
        state.phase = 'ended';
        emit();
        const next = state.queue.shift();
        if (next !== undefined) { play(next).catch(error => { onError(error); back(); }); return; }
        if (getSettings().auto) { back(); return; }
      } else if (!state.seenPlaying && Date.now() - state.startedAt > startTimeoutMs && !state.stuck) {
        state.stuck = true;
        onError(new Error(`The video in "${state.scene}" didn't start. Press Back to return.`));
      }
      emit();
    } catch {}
    if (state && id === run) timer = setTimeout(() => poll(id), pollMs);
  }

  async function play(index) {
    const settings = getSettings();
    const slot = settings.slots[index];
    if (!slot?.scene) throw new Error('Pick an OBS scene for this commercial in Setup.');
    if (obs.state !== 'on') throw new Error('Connect OBS first (Setup → Style → OBS connection).');
    if (state && (state.phase === 'starting' || state.phase === 'returning')) return;
    const media = await findMedia(obs, slot.scene);
    if (!media) throw new Error(`No video in the "${slot.scene}" scene. Add a Media Source to it.`);
    let returnTo = state?.returnTo;
    if (!returnTo) {
      const current = await obs.request('GetCurrentProgramScene');
      returnTo = current.currentProgramSceneName || current.sceneName || obs.current;
    }
    if (state && state.media !== media) obs.request('TriggerMediaInputAction', {inputName: state.media, mediaAction: ACTION('STOP')}).catch(() => {});
    stopPolling();
    const id = ++run;
    const queue = (state?.queue || []).filter(k => k !== index);
    state = {index, queue, label: slot.label || slot.scene, scene: slot.scene, media, returnTo, phase: 'starting', seenPlaying: false, cursor: 0, duration: 0, startedAt: Date.now(), stuck: false};
    emit();
    try {
      if (returnTo === slot.scene) {
        await obs.request('TriggerMediaInputAction', {inputName: media, mediaAction: ACTION('RESTART')});
      } else {
        await goTo(slot.scene, settings.how, () => obs.request('TriggerMediaInputAction', {inputName: media, mediaAction: ACTION('RESTART')}));
      }
    } catch (error) {
      if (id === run) { state = null; emit(); }
      throw error;
    }
    if (id !== run) return;
    state.phase = 'playing';
    state.startedAt = Date.now();
    emit();
    timer = setTimeout(() => poll(id), pollMs);
  }

  async function back() {
    if (!state || state.phase === 'returning' || state.phase === 'starting') return;
    const {media, returnTo, scene} = state;
    const id = ++run;
    stopPolling();
    state.phase = 'returning';
    emit();
    try {
      if (returnTo && returnTo !== scene) await goTo(returnTo, getSettings().how);
    } catch (error) {
      onError(error);
    } finally {
      obs.request('TriggerMediaInputAction', {inputName: media, mediaAction: ACTION('STOP')}).catch(() => {});
      if (id === run) { state = null; emit(); }
    }
  }

  // A tap on a commercial: plays it if nothing is on; while a break is on,
  // lines it up to follow (or takes it back out of the line).
  async function tap(index) {
    if (!state) return play(index);
    if (state.phase === 'returning' || index === state.index) return;
    const at = state.queue.indexOf(index);
    if (at >= 0) state.queue.splice(at, 1);
    else if (getSettings().slots[index]?.scene) state.queue.push(index);
    emit();
  }

  // Every commercial with a scene, in order.
  async function playAll() {
    const ready = getSettings().slots.map((slot, k) => (slot.scene ? k : -1)).filter(k => k >= 0);
    if (!ready.length) throw new Error('Pick an OBS scene for a commercial in Setup.');
    if (state) { ready.forEach(k => { if (k !== state.index && !state.queue.includes(k)) state.queue.push(k); }); emit(); return; }
    await play(ready[0]);
    if (state) { state.queue = ready.slice(1); emit(); }
  }

  // Cut the one playing short and go to the next in line.
  async function skip() {
    if (!state || state.phase !== 'playing' && state.phase !== 'ended') return;
    const next = state.queue.shift();
    if (next === undefined) return back();
    return play(next);
  }

  // OBS dropped: forget the break (the scenes stay where they are).
  function reset() { run++; stopPolling(); if (state) { state = null; emit(); } }

  return {play, tap, playAll, skip, back, reset, get state() { return state && {...state, queue: [...state.queue]}; }};
}

export function timeLeft(state) {
  if (!state || !state.duration) return '';
  const s = Math.max(0, Math.ceil((state.duration - state.cursor) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
