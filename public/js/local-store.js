// OBS mode: Broadcast Studio running inside OBS on this computer, with no
// server or database. Documents live in this browser's IndexedDB (the OBS
// dock's own storage), and every window in the same browser (the dock, its
// preview monitors, a stat keeper window opened from it) hears about changes
// on a BroadcastChannel. The OBS browser source is a separate browser, so the
// dock forwards the scorebug to it through OBS's WebSocket (see obs-bridge.js).
//
// Turn it on by opening any page once with ?mode=obs (the OBS dock URL does);
// ?mode=cloud turns it back off.
import {DEFAULT_DOCS} from './defaults.js';

const FLAG = 'studioMode';

export function studioMode() {
  const asked = new URLSearchParams(location.search).get('mode');
  try {
    if (asked === 'obs') localStorage.setItem(FLAG, 'obs');
    if (asked === 'cloud') localStorage.removeItem(FLAG);
    return localStorage.getItem(FLAG) === 'obs' ? 'obs' : 'cloud';
  } catch {
    return asked === 'obs' ? 'obs' : 'cloud';
  }
}
export const LOCAL = typeof location !== 'undefined' && studioMode() === 'obs';

const DB_NAME = 'broadcast-studio-obs';
let opening = null;
function db() {
  opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('docs', {keyPath: 'key'});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}
const done = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

export function defaultDoc(key) {
  const make = DEFAULT_DOCS[key];
  return make ? make() : null;
}

// {revision, doc} or null.
export async function localGet(key) {
  const store = (await db()).transaction('docs').objectStore('docs');
  const row = await done(store.get(key));
  return row ? {revision: row.revision, doc: row.doc} : null;
}

// Saves only if `revision` is still the stored one. Resolves the new revision,
// or null when someone else saved first.
export async function localPut(key, revision, doc) {
  const tx = (await db()).transaction('docs', 'readwrite');
  const store = tx.objectStore('docs');
  const row = await done(store.get(key));
  const current = row?.revision ?? 0;
  if (current !== revision) return null;
  store.put({key, revision: current + 1, doc});
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
  announce(key, current + 1);
  return current + 1;
}

export async function localKeys() {
  const store = (await db()).transaction('docs').objectStore('docs');
  return done(store.getAllKeys());
}

export async function localRemove(key) {
  const tx = (await db()).transaction('docs', 'readwrite');
  tx.objectStore('docs').delete(key);
  await new Promise(resolve => { tx.oncomplete = resolve; });
  announce(key, 0);
}

// Change notices between windows of this browser (and within this window).
const channel = typeof window !== 'undefined' && typeof BroadcastChannel === 'function' ? new BroadcastChannel(DB_NAME) : null;
const listeners = new Set();
function announce(key, revision) {
  channel?.postMessage({key, revision});
  for (const listener of listeners) listener({key, revision});
}
channel?.addEventListener('message', event => { for (const listener of listeners) listener(event.data); });
export function onLocalChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ── Backup ──────────────────────────────────────────────────────────────────
// Everything in one JSON file: teams, rosters, photos, games, the scorebug.
export async function exportAll() {
  const docs = {};
  for (const key of await localKeys()) docs[key] = (await localGet(key)).doc;
  return {app: 'broadcast-studio', version: 1, exportedAt: new Date().toISOString(), docs};
}

export async function importAll(backup, {replace = false} = {}) {
  if (backup?.app !== 'broadcast-studio' || !backup.docs || typeof backup.docs !== 'object') throw new Error("That isn't a Broadcast Studio backup.");
  let count = 0;
  for (const [key, doc] of Object.entries(backup.docs)) {
    if (!doc || typeof doc !== 'object') continue;
    if (!replace && key === 'live' && (await localGet('live'))) continue;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await localGet(key);
      if (await localPut(key, current?.revision ?? 0, doc)) { count += 1; break; }
    }
  }
  return count;
}
