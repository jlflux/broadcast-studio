// Images live outside the studio documents. Every data: URL in a saved doc
// (team logos, the brand logo, a player photo on a graphic) is stored once as
// its own row, keyed by a hash of its bytes, and the doc keeps a short
// /api/img/<hash> link instead. Docs that are polled all game long stay a few
// KB, and the image itself is served with a year-long cache, so the CDN — not
// the database — answers for it after the first request.
import {createHash} from 'node:crypto';

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=]+)$/;
export const IMAGE_PATH = /^\/api\/img\/([A-Za-z0-9_-]{20,64})$/;

export const imageKey = hash => 'img:' + hash;
const hashOf = text => createHash('sha256').update(text).digest('base64url').slice(0, 32);

// Replace data URLs in `doc` (in place) with image links, saving each new image.
// Returns true when something was replaced.
export async function extractImages(doc, store) {
  const found = new Map();
  const walk = value => {
    if (Array.isArray(value)) { value.forEach((item, i) => { value[i] = walk(item); }); return value; }
    if (value && typeof value === 'object') { for (const k of Object.keys(value)) value[k] = walk(value[k]); return value; }
    if (typeof value === 'string' && value.startsWith('data:image/')) {
      const match = DATA_URL.exec(value);
      if (!match) return value;
      const hash = hashOf(value);
      found.set(hash, {type: match[1], data: match[2]});
      return '/api/img/' + hash;
    }
    return value;
  };
  walk(doc);
  for (const [hash, image] of found) {
    // INSERT … ON CONFLICT DO NOTHING: an image already saved is left alone.
    await store.write(imageKey(hash), 0, image);
  }
  return found.size > 0;
}

export const hasInlineImages = doc => JSON.stringify(doc).includes('"data:image/');
