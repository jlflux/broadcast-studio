// Saved teams can share a school name: Homewood boys basketball, Homewood
// girls basketball, Homewood football, Homewood flag football. A team's
// sport, gender and level tell them apart; the scorebug still just says
// "Homewood". Rosters belong to a team by its id (teamId). Older rosters were
// matched by name, and still are when only one team has that name.

export const TEAM_SPORTS = [['', 'All sports'], ['basketball', 'Basketball'], ['football', 'Football'], ['flag', 'Flag football']];
export const GENDERS = [['', 'Boys / girls: —'], ['boys', 'Boys'], ['girls', 'Girls']];
export const LEVELS = [['varsity', 'Varsity'], ['jv', 'JV'], ['freshman', 'Freshman'], ['ms', 'Middle school']];

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const LEVEL_TAG = {jv: 'JV', freshman: 'Freshman', ms: 'Middle school'};
const SPORT_TAG = {basketball: 'basketball', football: 'football', flag: 'flag football'};

// The scorebug/stat engine sport a team plays: flag football runs as football.
export const engineSport = sport => (sport === 'flag' ? 'football' : sport);
// Roster sports a team keeps: one for a sport team, both for an "all sports" team.
export const rosterSports = team => (team?.sport ? [engineSport(team.sport)] : ['basketball', 'football']);
// Whether a team belongs in a game of this engine sport.
export const playsSport = (team, sport) => !team?.sport || engineSport(team.sport) === sport;

// "Girls basketball · JV", "Flag football", "Boys basketball", "" for an all-sports team.
export function teamTag(team) {
  if (!team) return '';
  const gender = team.gender === 'boys' ? 'Boys' : team.gender === 'girls' ? 'Girls' : '';
  const sport = SPORT_TAG[team.sport] || '';
  let main = [gender, sport].filter(Boolean).join(' ');
  if (main) main = main[0].toUpperCase() + main.slice(1);
  else if (gender) main = gender;
  const level = LEVEL_TAG[team.level] || '';
  return [main, level].filter(Boolean).join(' · ');
}
export const teamLabel = team => [team?.name || 'Team', teamTag(team)].filter(Boolean).join(' · ');

// Two saved teams can't be the same school, sport, gender and level.
export const sameSquad = (a, b) => sameName(a.name, b.name) && (a.sport || '') === (b.sport || '') &&
  (a.gender || '') === (b.gender || '') && (a.level || 'varsity') === (b.level || 'varsity');

// The saved roster for a team and sport: linked by id, or (older data) the
// roster with the team's name when no other team has that name.
export function rosterFor(library, team, sport) {
  if (!team) return null;
  const rosters = library?.rosters || [];
  const linked = team.id && rosters.find(r => r.teamId === team.id && r.sport === sport);
  if (linked) return linked;
  const namesake = (library?.teams || []).filter(t => sameName(t.name, team.name));
  if (namesake.length > 1) return null;
  return rosters.find(r => !r.teamId && r.sport === sport && sameName(r.name, team.name)) || null;
}

// The saved team behind a scorebug side: by the id it was loaded with, else
// by name (preferring a team that plays this sport).
export function savedTeamFor(library, liveTeam, sport) {
  const teams = library?.teams || [];
  if (liveTeam?.libId) {
    const byId = teams.find(t => t.id === liveTeam.libId);
    if (byId) return byId;
  }
  const named = teams.filter(t => sameName(t.name, liveTeam?.name));
  return named.find(t => t.sport && engineSport(t.sport) === sport) || named.find(t => !t.sport) || named[0] || null;
}

// One-time upgrade: give rosters saved by name the id of their team (when
// exactly one team has that name). Returns true if anything changed.
export function linkRosters(library) {
  let changed = false;
  for (const roster of library?.rosters || []) {
    if (roster.teamId) continue;
    const named = (library.teams || []).filter(t => sameName(t.name, roster.name));
    if (named.length === 1) { roster.teamId = named[0].id; changed = true; }
  }
  return changed;
}

// Teams sorted by school name, then sport, gender and level.
const ORDER = {'': 0, basketball: 1, football: 2, flag: 3, boys: 1, girls: 2, varsity: 0, jv: 1, freshman: 2, ms: 3};
export function sortTeams(teams) {
  return teams.sort((a, b) => a.name.localeCompare(b.name) || (ORDER[a.sport || ''] - ORDER[b.sport || '']) ||
    (ORDER[a.gender || ''] - ORDER[b.gender || '']) || (ORDER[a.level || 'varsity'] - ORDER[b.level || 'varsity']));
}
