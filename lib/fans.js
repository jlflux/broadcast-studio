// The public fan page (/fans/<key>): what a fan's phone is allowed to see.
// Only tonight's score, clock, teams and the stat keeper's plays go out. No
// overlay or feed keys, no saved library, no graphics queue, no settings.
import {createHash} from 'node:crypto';

export const FAN_IMAGES = ['team0', 'team1', 'brand'];

const imageHash = value => createHash('sha256').update(value).digest('base64url').slice(0, 12);

// Data-URL logos are served from their own cacheable URL so the score packet
// a phone polls every few seconds stays small.
function imageRef(value, key, name) {
  if (!value) return '';
  if (/^https:\/\//.test(value) || /^\/api\/img\/[A-Za-z0-9_-]{20,64}$/.test(value)) return value;
  if (!/^data:image\//.test(value)) return '';
  return `/api/fans?k=${encodeURIComponent(key)}&img=${name}&v=${imageHash(value)}`;
}

export function fanImage(live, name) {
  const value = name === 'brand' ? live.style?.brandLogo : live.teams?.[Number(name.slice(4))]?.logo;
  const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,(.+)$/.exec(value || '');
  return match ? {type: match[1], bytes: Buffer.from(match[2], 'base64')} : null;
}

export function fanPacket(live, stats, key, now = Date.now()) {
  const fans = live.fans || {};
  const base = {on: Boolean(fans.on), now, brand: imageRef(live.style?.brandLogo, key, 'brand')};
  if (!fans.on) return base;
  const sport = live.sport;
  const g = live.games[sport];
  const game = {score: g.score, period: g.period, clock: g.game, showClock: g.showClock, timeouts: g.timeouts,
    possession: g.possession, status: g.status};
  if (sport === 'basketball') Object.assign(game, {fouls: g.fouls, arrow: g.arrow, bonusAt: live.settings.basketball.bonusAt});
  else Object.assign(game, {down: g.down, distance: g.distance, ballOn: g.ballOn});
  const teams = live.teams.map((t, i) => ({name: t.name, short: t.short, rank: t.rank, record: t.record || '',
    color: t.color, accent: t.accent, logo: imageRef(t.logo, key, 'team' + i)}));
  // The stat keeper's game, when it's the same sport as the scorebug.
  const play = stats?.sport === sport ? {
    sport,
    teams: stats.teams.map(t => ({name: t.name, short: t.short, players: (t.players || []).map(p => ({id: p.id, num: p.num, name: p.name, pos: p.pos || ''}))})),
    events: stats.events,
  } : null;
  return {...base, sport, title: fans.title || '', watchUrl: fans.watchUrl || '', teams, game, stats: play};
}
