// OBS text sources, both ways, through the control panel's OBS connection.
//
// Out: keeps plain OBS text sources (HomeScore, Clock, …) filled in from the
// scorebug, so a scoreboard built in Canva (text sources over an image) still
// works as a backup to the HTML graphics.
//
// In: reads ScoreSight's own text sources (ScoreSight writes each box it reads
// into an OBS text source) and hands the readings to the scoreboard feed, the
// same way the online version takes ScoreSight's POSTs.
import {clockText, remaining} from './common.js';

export const TEXT_FIELDS = [
  ['homeTeam', 'Home team', 'HomeTeam'], ['awayTeam', 'Away team', 'AwayTeam'],
  ['homeScore', 'Home score', 'HomeScore'], ['awayScore', 'Away score', 'AwayScore'],
  ['homeRecord', 'Home record', 'HomeRecord'], ['awayRecord', 'Away record', 'AwayRecord'],
  ['clock', 'Game clock', 'Clock'], ['period', 'Quarter / period', 'Quarter'], ['aux', 'Shot / play clock', 'ShotClock'],
  ['homeFouls', 'Home fouls', 'HomeFouls'], ['awayFouls', 'Away fouls', 'AwayFouls'],
  ['homeBonus', 'Home bonus', 'HomeBonus'], ['awayBonus', 'Away bonus', 'AwayBonus'],
  ['homeTimeouts', 'Home timeouts', 'HomeTimeouts'], ['awayTimeouts', 'Away timeouts', 'AwayTimeouts'],
  ['possession', 'Possession', 'Possession'], ['downDistance', 'Down & distance', 'DownDistance'],
];

export function defaultTextSettings() {
  return {enabled: false, leftIs: 'home', timeoutMark: '●', names: Object.fromEntries(TEXT_FIELDS.map(([id, , name]) => [id, name]))};
}

const ORD = ['', '1st', '2nd', '3rd', '4th'];

// The text each source should show right now.
export function textValues(live, now, settings) {
  const g = live.games[live.sport];
  const home = settings.leftIs === 'home' ? 0 : 1;
  const away = 1 - home;
  const t = live.teams;
  const basketball = live.sport === 'basketball';
  const bonusAt = live.settings?.basketball?.bonusAt ?? 5;
  const timeouts = n => (settings.timeoutMark || '●').repeat(Math.max(0, Math.min(9, n || 0)));
  const ball = basketball ? g.arrow : g.possession;
  return {
    homeTeam: t[home].name, awayTeam: t[away].name,
    homeScore: String(g.score[home]), awayScore: String(g.score[away]),
    homeRecord: t[home].record || '', awayRecord: t[away].record || '',
    clock: g.showClock === false ? '' : clockText(remaining(g.game, now), basketball),
    period: g.period,
    aux: g.showAux && !g.auxOff ? String(Math.ceil(remaining(g.aux, now) / 1000)) : '',
    homeFouls: basketball ? String(g.fouls?.[home] ?? 0) : '', awayFouls: basketball ? String(g.fouls?.[away] ?? 0) : '',
    // A team is in the bonus when the other team has reached the foul limit.
    homeBonus: basketball && (g.fouls?.[away] ?? 0) >= bonusAt ? 'BONUS' : '',
    awayBonus: basketball && (g.fouls?.[home] ?? 0) >= bonusAt ? 'BONUS' : '',
    homeTimeouts: timeouts(g.timeouts?.[home]), awayTimeouts: timeouts(g.timeouts?.[away]),
    possession: ball === 0 || ball === 1 ? (t[ball].short || t[ball].name) : '',
    downDistance: !basketball && g.distance ? `${ORD[g.down] || g.down} & ${g.distance}` : '',
  };
}

// Sends only what changed. `obs` is an ObsLink.
export function createTextOut(obs, getSettings) {
  const shown = new Map();
  let missing = new Set();
  return {
    reset() { shown.clear(); },
    get missing() { return missing; },
    async update(live, now) {
      const settings = getSettings();
      if (!settings.enabled || obs.state !== 'on' || !live) return;
      const values = textValues(live, now, settings);
      for (const [id, text] of Object.entries(values)) {
        const name = (settings.names[id] || '').trim();
        if (!name || missing.has(name) || shown.get(name) === text) continue;
        shown.set(name, text);
        obs.request('SetInputSettings', {inputName: name, inputSettings: {text}}).catch(error => {
          shown.delete(name);
          // A source that isn't in OBS: stop asking until the next Check sources.
          if (/no source|not found|does not exist/i.test(error.message)) missing.add(name);
        });
      }
    },
    // Which named sources OBS doesn't have.
    async check() {
      const settings = getSettings();
      const list = await obs.request('GetInputList');
      const have = new Set((list.inputs || []).map(input => input.inputName));
      missing = new Set(Object.values(settings.names).map(n => (n || '').trim()).filter(n => n && !have.has(n)));
      shown.clear();
      return {missing: [...missing], found: Object.values(settings.names).filter(n => n && have.has(n.trim())).length};
    },
  };
}

// ── ScoreSight in ───────────────────────────────────────────────────────────
// ScoreSight names each OBS text source after its box ("Home Score", "Time"…).
// With a prefix (like "SS ") only those sources are read, and the prefix is
// dropped before matching the box name.
export function createScoreSightIn(obs, getSettings, onReadings) {
  const values = {};
  // A prefix is required, so the panel never reads back its own text sources.
  const wanted = name => {
    const {prefix = ''} = getSettings();
    return Boolean(prefix) && name.startsWith(prefix);
  };
  const strip = name => name.slice((getSettings().prefix || '').length).trim();
  let timer = 0;
  let heardAt = 0;
  const flush = () => { timer = 0; onReadings({...values}); };
  // ScoreSight only rewrites a source when its reading changes, but the feed
  // tells a stopped clock from a running one by readings arriving steadily.
  // While ScoreSight is active, repeat the latest readings twice a second.
  setInterval(() => {
    if (getSettings().enabled && obs.state === 'on' && Date.now() - heardAt < 3000 && Object.keys(values).length) flush();
  }, 500);
  return {
    hear(type, data) {
      if (!getSettings().enabled || type !== 'InputSettingsChanged' || !data?.inputName || !wanted(data.inputName)) return;
      const text = data.inputSettings?.text;
      if (typeof text !== 'string') return;
      values[strip(data.inputName)] = text.slice(0, 40);
      heardAt = Date.now();
      if (!timer) timer = setTimeout(flush, 120);
    },
    // Read every matching source once (on connect), so the feed starts full.
    async prime() {
      if (!getSettings().enabled || obs.state !== 'on') return;
      const list = await obs.request('GetInputList');
      for (const input of list.inputs || []) {
        if (!wanted(input.inputName) || !/text/.test(input.inputKind || input.unversionedInputKind || '')) continue;
        try {
          const settings = await obs.request('GetInputSettings', {inputName: input.inputName});
          if (typeof settings.inputSettings?.text === 'string') values[strip(input.inputName)] = settings.inputSettings.text.slice(0, 40);
        } catch {}
      }
      flush();
    },
  };
}
