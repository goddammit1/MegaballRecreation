import { DEFAULT_TIER, normalizeBotTag } from './bot_tiers.js';
import { normalizeSkin } from './skin-art.js';

const STORAGE_KEY = 'megaball_profile_v1';
export const SAVED_SKIN_LIMIT = 3;

const emptyBucket = () => ({
  matches: 0,
  wins: 0,
  losses: 0,
  draws: 0,
  goals: 0,
  assists: 0,
  saves: 0,
  interceptions: 0,
  ownGoals: 0,
  mvps: 0
});

const MATCH_THEME = 'jungle';

const DEFAULT_ROOMS = [
  {
    id: 'room_evening_3v3',
    name: '3 на 3 · Вечерняя',
    format: '3v3',
    duration: 300,
    playersLabel: '5/6',
    locked: false,
    clubMatch: false,
    human: true
  },
  {
    id: 'room_duel_1v1',
    name: 'Дуэль 1×1 · Арена',
    format: '1v1',
    duration: 120,
    playersLabel: '1/2',
    locked: false,
    clubMatch: false,
    human: true
  },
  {
    id: 'room_tropics_2v2',
    name: 'Тропики 2×2',
    format: '2v2',
    duration: 300,
    playersLabel: '3/4',
    locked: false,
    clubMatch: false,
    human: true
  },
  {
    id: 'room_club_scrim',
    name: 'Клубная тренировка',
    format: '3v3',
    duration: 300,
    playersLabel: '4/6',
    locked: true,
    clubMatch: true,
    human: true
  }
];

export function createDefaultProfile() {
  return {
    name: 'Игрок',
    clubTag: '',
    presetId: 'kerzhakov',
    skin: null,
    savedSkins: [],
    avatarMode: 'skin',
    avatarDataUrl: null,
    theme: MATCH_THEME,
    pts: 1000,
    calibrationPlayed: 0,
    calibrationTarget: 3,
    stats: {
      '3v3_ranked': emptyBucket(),
      '3v3': emptyBucket(),
      '2v2': emptyBucket(),
      '1v1': emptyBucket(),
      custom: emptyBucket()
    },
    settings: {
      playTab: 'ranked',
      unrankedFormat: '3v3',
      botsFormat: '3v3',
      modeTab: 'ranked_3v3',
      format: '3v3',
      ranked: true,
      participation: 'human',
      duration: 300,
      defenderSelect: true,
      h1Blue: DEFAULT_TIER,
      h1Red: DEFAULT_TIER,
      recordReplayLocal: false
    },
    customRooms: DEFAULT_ROOMS.map(r => ({ ...r, theme: MATCH_THEME }))
  };
}

function mergeProfile(raw) {
  const base = createDefaultProfile();
  if (!raw || typeof raw !== 'object') return base;
  const avatarDataUrl = typeof raw.avatarDataUrl === 'string' &&
    raw.avatarDataUrl.startsWith('data:image/') &&
    raw.avatarDataUrl.length < 300_000
    ? raw.avatarDataUrl
    : null;
  const avatarMode = raw.avatarMode === 'custom' && avatarDataUrl ? 'custom' : 'skin';
  const { movementPreset: _mp, contactPreset: _cp, preventDoubleKick: _dk, ...rawSettings } = raw.settings || {};
  const merged = {
    ...base,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 18) : base.name,
    clubTag: typeof raw.clubTag === 'string' ? raw.clubTag.trim().toUpperCase().slice(0, 5) : base.clubTag,
    presetId: ['kerzhakov', 'buffon', 'dida', 'custom'].includes(raw.presetId) ? raw.presetId : base.presetId,
    skin: normalizeSkin(raw.skin),
    savedSkins: Array.isArray(raw.savedSkins)
      ? raw.savedSkins.slice(0, SAVED_SKIN_LIMIT).map(normalizeSkin).filter(Boolean)
      : [],
    avatarMode,
    avatarDataUrl,
    pts: Number.isFinite(raw.pts) ? Math.max(0, Math.round(raw.pts)) : base.pts,
    calibrationPlayed: Number.isFinite(raw.calibrationPlayed)
      ? Math.max(0, Math.min(base.calibrationTarget, Math.round(raw.calibrationPlayed)))
      : base.calibrationPlayed,
    calibrationTarget: base.calibrationTarget,
    stats: {
      '3v3_ranked': { ...emptyBucket(), ...(raw.stats?.['3v3_ranked'] || {}) },
      '3v3': { ...emptyBucket(), ...(raw.stats?.['3v3'] || {}) },
      '2v2': { ...emptyBucket(), ...(raw.stats?.['2v2'] || {}) },
      '1v1': { ...emptyBucket(), ...(raw.stats?.['1v1'] || {}) },
      custom: { ...emptyBucket(), ...(raw.stats?.custom || {}) }
    },
    settings: {
      ...base.settings,
      ...rawSettings,
      playTab: ['ranked', 'unranked', 'bots', 'rooms'].includes(rawSettings.playTab)
        ? rawSettings.playTab
        : base.settings.playTab,
      unrankedFormat: ['3v3', '2v2', '1v1'].includes(rawSettings.unrankedFormat)
        ? rawSettings.unrankedFormat
        : base.settings.unrankedFormat,
      botsFormat: ['3v3', '2v2', '1v1', 'solo'].includes(rawSettings.botsFormat)
        ? rawSettings.botsFormat
        : base.settings.botsFormat,
      h1Blue: normalizeBotTag(rawSettings.h1Blue),
      h1Red: normalizeBotTag(rawSettings.h1Red),
      recordReplayLocal: rawSettings.recordReplayLocal === true
    },
    customRooms: Array.isArray(raw.customRooms) && raw.customRooms.length
      ? raw.customRooms.slice(0, 16).map(r => ({ ...r, theme: MATCH_THEME }))
      : base.customRooms
  };
  return merged;
}

export function loadProfile() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return createDefaultProfile();
    const stored = JSON.parse(raw);
    const profile = mergeProfile(stored);
    // Replace retired difficulty values once, keeping the other team's choice.
    let migrated = false;
    for (const key of ['h1Blue', 'h1Red']) {
      if (stored?.settings?.[key] !== undefined && stored.settings[key] !== profile.settings[key]) {
        stored.settings[key] = profile.settings[key];
        migrated = true;
      }
    }
    if (migrated) saveProfile(stored);
    return profile;
  } catch {
    return createDefaultProfile();
  }
}

function writeProfile(profile) {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

export function saveProfile(profile) {
  writeProfile(profile);
  return profile;
}

// Commit the design and the three most recent distinct looks in one write.
// Keep the draft open and the current look intact on storage errors.
export function saveSkin(profile, draft) {
  const skin = normalizeSkin(draft);
  let savedSkins = profile.savedSkins;
  if (skin) {
    const key = JSON.stringify(skin);
    savedSkins = [skin, ...savedSkins.filter(s => JSON.stringify(s) !== key)]
      .slice(0, SAVED_SKIN_LIMIT);
  }
  if (!writeProfile({ ...profile, skin, savedSkins })) return false;
  profile.skin = skin;
  profile.savedSkins = savedSkins;
  return true;
}

export function resetProfileStats(profile) {
  const fresh = createDefaultProfile();
  profile.pts = fresh.pts;
  profile.calibrationPlayed = 0;
  profile.stats = fresh.stats;
  return saveProfile(profile);
}

export function addCustomRoom(profile, room) {
  const entry = {
    id: 'room_' + Date.now().toString(36),
    name: (room.name || 'Новая комната').trim().slice(0, 32),
    format: ['1v1', '2v2', '3v3'].includes(room.format) ? room.format : '3v3',
    duration: Number(room.duration) === 120 ? 120 : 300,
    theme: MATCH_THEME,
    playersLabel: room.format === '1v1' ? '1/2' : room.format === '2v2' ? '1/4' : '1/6',
    locked: Boolean(room.locked),
    clubMatch: Boolean(room.clubMatch),
    human: room.human !== false
  };
  profile.customRooms = [entry, ...(profile.customRooms || [])].slice(0, 16);
  saveProfile(profile);
  return entry;
}

const RANKS = [
  { name: 'Бронза', tier: 1, minPts: 0, nextPts: 900, color: '#cd7f32', badge: 'БР' },
  { name: 'Серебро', tier: 2, minPts: 900, nextPts: 1100, color: '#cbd5e1', badge: 'СР' },
  { name: 'Золото', tier: 3, minPts: 1100, nextPts: 1300, color: '#facc15', badge: 'ЗЛ' },
  { name: 'Платина', tier: 4, minPts: 1300, nextPts: 1500, color: '#38bdf8', badge: 'ПЛ' },
  { name: 'Алмаз', tier: 5, minPts: 1500, nextPts: 1700, color: '#818cf8', badge: 'АЛ' },
  { name: 'Мастер', tier: 6, minPts: 1700, nextPts: 2000, color: '#f472b6', badge: 'МС' },
  { name: 'Легенда', tier: 7, minPts: 2000, nextPts: 2500, color: '#fbbf24', badge: 'ЛГ' }
];

export function getRankInfo(pts) {
  const val = Math.max(0, Math.round(pts || 0));
  let current = RANKS[0];
  for (const r of RANKS) {
    if (val >= r.minPts) current = r;
  }
  const span = Math.max(1, current.nextPts - current.minPts);
  const progress = current.tier === 7
    ? 1
    : Math.max(0, Math.min(1, (val - current.minPts) / span));
  return { ...current, pts: val, progress };
}

export function resolveStatsBucketKey(match, isCustom = false) {
  if (isCustom) return 'custom';
  if (match.format === '3v3' && match.ranked) return '3v3_ranked';
  if (match.format === '3v3' || match.format === '2v2' || match.format === '1v1') return match.format;
  return null;
}

export function recordMatchResult(profile, match, summary, isCustom = false) {
  const prevPts = profile.pts;
  const rankBefore = getRankInfo(prevPts);
  const bucketKey = resolveStatsBucketKey(match, isCustom);

  if (!match.human || match.format === 'solo' || !bucketKey) {
    return {
      ptsDelta: 0,
      prevPts,
      newPts: prevPts,
      rankBefore,
      rankAfter: rankBefore,
      bucket: bucketKey
    };
  }

  const bucket = profile.stats[bucketKey] ?? (profile.stats[bucketKey] = emptyBucket());
  const won = match.score.blue > match.score.red;
  const lost = match.score.red > match.score.blue;
  const draw = match.score.blue === match.score.red;

  bucket.matches++;
  if (won) bucket.wins++;
  else if (lost) bucket.losses++;
  else if (draw) bucket.draws++;

  const humanRow = summary?.blue?.find(p => p.id === 'blue0') || summary?.blue?.[0];
  if (humanRow) {
    bucket.goals += humanRow.goals || 0;
    bucket.assists += humanRow.assists || 0;
    bucket.saves += humanRow.saves || 0;
    bucket.interceptions += humanRow.interceptions || 0;
    bucket.ownGoals += humanRow.ownGoals || 0;
    if (summary?.mvpId && humanRow.id === summary.mvpId) bucket.mvps++;
  }

  let ptsDelta = 0;
  if (match.ranked && match.format === '3v3' && !isCustom) {
    ptsDelta = won ? 25 : lost ? -25 : 0;
    profile.pts = Math.max(0, prevPts + ptsDelta);
  }

  if (profile.calibrationPlayed < profile.calibrationTarget) {
    profile.calibrationPlayed++;
  }

  saveProfile(profile);
  const rankAfter = getRankInfo(profile.pts);
  return {
    ptsDelta,
    prevPts,
    newPts: profile.pts,
    rankBefore,
    rankAfter,
    bucket: bucketKey
  };
}
