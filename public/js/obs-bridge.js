// OBS mode's link between the control panel (an OBS dock) and the graphics
// (an OBS browser source). They run in separate browsers inside OBS, so the
// dock sends the scorebug and ticker to the graphics as obs-websocket custom
// events (BroadcastCustomEvent), all on this computer.
//
// Images (logos, photos) are sent once each, by a short hash, instead of with
// every change; the graphics keep them until OBS restarts the source.
import {GENERAL_EVENTS, ObsLink} from './obs.js';

const TAG = 'broadcast-studio';
const PREFIX = 'local-img:';

// A quick, stable name for an image's text.
function imageId(text) {
  let a = 5381, b = 52711;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = (a * 33) ^ c;
    b = (b * 33) ^ c;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36) + text.length.toString(36);
}

// Copy of `value` with data: URLs swapped for ids; new images land in `out`.
function pack(value, out) {
  if (Array.isArray(value)) return value.map(item => pack(item, out));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pack(v, out)]));
  if (typeof value === 'string' && value.startsWith('data:image/')) {
    const id = imageId(value);
    out.set(id, value);
    return PREFIX + id;
  }
  return value;
}

function unpack(value, images) {
  if (Array.isArray(value)) return value.map(item => unpack(item, images));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpack(v, images)]));
  if (typeof value === 'string' && value.startsWith(PREFIX)) return images.get(value.slice(PREFIX.length)) || '';
  return value;
}

// Dock side. `obs` is the control panel's ObsLink (subscribed to custom
// events); `state()` returns {live, ticker, revision} or null.
export function createSender(obs, state) {
  let sent = new Set();
  let queued = 0;
  async function send() {
    queued = 0;
    const current = state();
    if (!current || obs.state !== 'on') return;
    const found = new Map();
    const live = pack(current.live, found);
    const ticker = pack(current.ticker, found);
    const images = {};
    for (const [id, data] of found) if (!sent.has(id)) { images[id] = data; sent.add(id); }
    try {
      await obs.request('BroadcastCustomEvent', {eventData: {app: TAG, type: 'state', revision: current.revision, now: Date.now(), live, ticker, images}});
    } catch {
      for (const id of Object.keys(images)) sent.delete(id);
    }
  }
  const publish = () => { if (!queued) queued = setTimeout(send, 30); };
  // The graphics say hello when they (re)load: send everything again.
  const hear = (type, data) => {
    if (type === 'CustomEvent' && data?.app === TAG && data.type === 'hello') { sent = new Set(); publish(); }
  };
  // Every few seconds, in case a message was missed.
  setInterval(publish, 5000);
  return {publish, hear, reset() { sent = new Set(); }};
}

// Graphics side: connect to OBS and call onState(live, ticker, revision) for
// every update from the dock. Keeps retrying while OBS or the dock is away.
export function connectReceiver(url, password, onState, onStatus = () => {}) {
  const images = new Map();
  let lastRevision = '';
  const link = new ObsLink(() => onStatus(link.state, link.error), {
    events: GENERAL_EVENTS,
    scenes: false,
    onEvent(type, data) {
      if (type !== 'CustomEvent' || data?.app !== TAG || data.type !== 'state') return;
      for (const [id, image] of Object.entries(data.images || {})) images.set(id, image);
      const revision = `${data.revision}`;
      if (revision === lastRevision && !Object.keys(data.images || {}).length) return;
      lastRevision = revision;
      onState(unpack(data.live, images), unpack(data.ticker, images), revision);
    },
  });
  async function attempt() {
    if (link.state === 'on' || link.state === 'connecting') return;
    try {
      await link.connect(url, password);
      await link.request('BroadcastCustomEvent', {eventData: {app: TAG, type: 'hello'}});
    } catch {}
  }
  attempt();
  setInterval(attempt, 3000);
  return link;
}
