import type {
  DailyRunSummary,
  LeaderboardEntry,
  MatchSummary,
  PlayerProfile,
  RankTier,
  RoomMode,
  VerifiedStageResult,
} from "../shared/types";
import { getUtcDateKey } from "../shared/dailyGenerator";

export interface PlayerRow {
  id: string;
  token_hash: string;
  callsign: string;
  audio_enabled: number;
  show_hints: number;
  current_streak: number;
  best_streak: number;
  last_daily_date: string | null;
  total_locks: number;
  mp_played: number;
  mp_wins: number;
  created_at: number;
  updated_at: number;
}

interface DailyRunRow {
  id: string;
  date_key: string;
  day_number: number;
  player_id: string;
  callsign: string;
  total_score: number;
  rank_tier: string;
  locks_count: number;
  stages_json: string;
  elapsed_ms: number;
  created_at: number;
}

interface MatchRow {
  id: string;
  room_code: string;
  mode: string;
  is_public: number;
  player_count: number;
  winner_id: string | null;
  winner_callsign: string | null;
  participants_json: string;
  standings_json: string;
  created_at: number;
}

export function rowToProfile(row: PlayerRow): PlayerProfile {
  return {
    id: row.id,
    callsign: row.callsign,
    audioEnabled: row.audio_enabled === 1,
    showHints: row.show_hints === 1,
    currentStreak: row.current_streak,
    bestStreak: row.best_streak,
    lastDailyDate: row.last_daily_date,
    totalLocks: row.total_locks,
    mpPlayed: row.mp_played,
    mpWins: row.mp_wins,
  };
}

function rowToDailySummary(row: DailyRunRow): DailyRunSummary {
  return {
    id: row.id,
    dateKey: row.date_key,
    dayNumber: row.day_number,
    playerId: row.player_id,
    callsign: row.callsign,
    totalScore: row.total_score,
    rankTier: row.rank_tier as RankTier,
    locksCount: row.locks_count,
    stages: JSON.parse(row.stages_json) as VerifiedStageResult[],
    elapsedMs: row.elapsed_ms,
    createdAt: row.created_at,
  };
}

export async function ensureSchema(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        callsign TEXT NOT NULL,
        audio_enabled INTEGER NOT NULL DEFAULT 0,
        show_hints INTEGER NOT NULL DEFAULT 1,
        current_streak INTEGER NOT NULL DEFAULT 0,
        best_streak INTEGER NOT NULL DEFAULT 0,
        last_daily_date TEXT,
        total_locks INTEGER NOT NULL DEFAULT 0,
        mp_played INTEGER NOT NULL DEFAULT 0,
        mp_wins INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS daily_runs (
        id TEXT PRIMARY KEY,
        date_key TEXT NOT NULL,
        day_number INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        callsign TEXT NOT NULL,
        total_score INTEGER NOT NULL,
        rank_tier TEXT NOT NULL,
        locks_count INTEGER NOT NULL,
        stages_json TEXT NOT NULL,
        elapsed_ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(date_key, player_id),
        FOREIGN KEY (player_id) REFERENCES players(id)
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_daily_runs_board
        ON daily_runs(date_key, total_score DESC, elapsed_ms ASC)
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_daily_runs_player
        ON daily_runs(player_id, date_key DESC)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        room_code TEXT NOT NULL,
        mode TEXT NOT NULL,
        is_public INTEGER NOT NULL DEFAULT 0,
        player_count INTEGER NOT NULL,
        winner_id TEXT,
        winner_callsign TEXT,
        participants_json TEXT NOT NULL,
        standings_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_matches_created
        ON matches(created_at DESC)
    `),
  ]);
}

export async function getPlayerById(db: D1Database, playerId: string): Promise<PlayerRow | null> {
  return db.prepare("SELECT * FROM players WHERE id = ?").bind(playerId).first<PlayerRow>();
}

export async function createPlayer(
  db: D1Database,
  id: string,
  tokenHash: string,
  callsign: string
): Promise<PlayerProfile> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO players (id, token_hash, callsign, audio_enabled, show_hints, created_at, updated_at)
       VALUES (?, ?, ?, 0, 1, ?, ?)`
    )
    .bind(id, tokenHash, callsign, now, now)
    .run();

  return {
    id,
    callsign,
    audioEnabled: false,
    showHints: true,
    currentStreak: 0,
    bestStreak: 0,
    lastDailyDate: null,
    totalLocks: 0,
    mpPlayed: 0,
    mpWins: 0,
  };
}

export async function updatePlayerProfile(
  db: D1Database,
  playerId: string,
  patch: { callsign?: string; audioEnabled?: boolean; showHints?: boolean }
): Promise<PlayerProfile | null> {
  const existing = await getPlayerById(db, playerId);
  if (!existing) return null;

  const callsign = patch.callsign ?? existing.callsign;
  const audioEnabled = patch.audioEnabled !== undefined ? (patch.audioEnabled ? 1 : 0) : existing.audio_enabled;
  const showHints = patch.showHints !== undefined ? (patch.showHints ? 1 : 0) : existing.show_hints;
  const now = Date.now();

  await db.batch([
    db
      .prepare("UPDATE players SET callsign = ?, audio_enabled = ?, show_hints = ?, updated_at = ? WHERE id = ?")
      .bind(callsign, audioEnabled, showHints, now, playerId),
    db
      .prepare("UPDATE daily_runs SET callsign = ? WHERE player_id = ?")
      .bind(callsign, playerId),
  ]);

  const updated = await getPlayerById(db, playerId);
  return updated ? rowToProfile(updated) : null;
}

export async function getDailyRunForPlayer(
  db: D1Database,
  dateKey: string,
  playerId: string
): Promise<DailyRunSummary | null> {
  const row = await db
    .prepare("SELECT * FROM daily_runs WHERE date_key = ? AND player_id = ?")
    .bind(dateKey, playerId)
    .first<DailyRunRow>();
  return row ? rowToDailySummary(row) : null;
}

export async function recordDailyRun(
  db: D1Database,
  params: {
    dateKey: string;
    dayNumber: number;
    player: PlayerRow;
    totalScore: number;
    rankTier: RankTier;
    locksCount: number;
    stages: VerifiedStageResult[];
    elapsedMs: number;
  }
): Promise<{ alreadySubmitted: boolean; run: DailyRunSummary; profile: PlayerProfile }> {
  const existing = await getDailyRunForPlayer(db, params.dateKey, params.player.id);
  if (existing) {
    return { alreadySubmitted: true, run: existing, profile: rowToProfile(params.player) };
  }

  const now = Date.now();
  const id = `${params.dateKey}_${params.player.id}`;
  const today = getUtcDateKey(0, now);
  const yesterday = getUtcDateKey(-1, now);

  let currentStreak = params.player.current_streak;
  let lastDailyDate = params.player.last_daily_date;

  if (params.dateKey === today) {
    if (lastDailyDate === yesterday) {
      currentStreak += 1;
    } else if (lastDailyDate !== today) {
      currentStreak = 1;
    }
    lastDailyDate = today;
  } else if (!lastDailyDate) {
    lastDailyDate = params.dateKey;
  }

  const bestStreak = Math.max(params.player.best_streak, currentStreak);
  const totalLocks = params.player.total_locks + params.locksCount;

  await db.batch([
    db
      .prepare(
        `INSERT INTO daily_runs
         (id, date_key, day_number, player_id, callsign, total_score, rank_tier, locks_count, stages_json, elapsed_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        params.dateKey,
        params.dayNumber,
        params.player.id,
        params.player.callsign,
        params.totalScore,
        params.rankTier,
        params.locksCount,
        JSON.stringify(params.stages),
        params.elapsedMs,
        now
      ),
    db
      .prepare(
        `UPDATE players
         SET current_streak = ?, best_streak = ?, last_daily_date = ?, total_locks = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(currentStreak, bestStreak, lastDailyDate, totalLocks, now, params.player.id),
  ]);

  const saved = await getDailyRunForPlayer(db, params.dateKey, params.player.id);
  const updatedPlayer = await getPlayerById(db, params.player.id);

  return {
    alreadySubmitted: false,
    run: saved!,
    profile: updatedPlayer ? rowToProfile(updatedPlayer) : rowToProfile(params.player),
  };
}

export async function getDailyLeaderboard(
  db: D1Database,
  dateKey: string,
  limit = 50
): Promise<LeaderboardEntry[]> {
  const res = await db
    .prepare(
      `SELECT player_id, callsign, total_score, rank_tier, locks_count, elapsed_ms, created_at
       FROM daily_runs
       WHERE date_key = ?
       ORDER BY total_score DESC, elapsed_ms ASC, created_at ASC
       LIMIT ?`
    )
    .bind(dateKey, limit)
    .all<{
      player_id: string;
      callsign: string;
      total_score: number;
      rank_tier: string;
      locks_count: number;
      elapsed_ms: number;
      created_at: number;
    }>();

  return (res.results ?? []).map((row, idx) => ({
    rank: idx + 1,
    playerId: row.player_id,
    callsign: row.callsign,
    totalScore: row.total_score,
    rankTier: row.rank_tier as RankTier,
    locksCount: row.locks_count,
    elapsedMs: row.elapsed_ms,
    createdAt: row.created_at,
  }));
}

export async function getPlayerDailyHistory(
  db: D1Database,
  playerId: string,
  limit = 14
): Promise<DailyRunSummary[]> {
  const res = await db
    .prepare(
      `SELECT * FROM daily_runs
       WHERE player_id = ?
       ORDER BY date_key DESC
       LIMIT ?`
    )
    .bind(playerId, limit)
    .all<DailyRunRow>();
  return (res.results ?? []).map(rowToDailySummary);
}

export async function recordMatchResult(
  db: D1Database,
  match: {
    roomCode: string;
    mode: RoomMode;
    isPublic: boolean;
    standings: Array<{
      playerId: string;
      callsign: string;
      score: number;
      locks: number;
      isBot: boolean;
    }>;
  }
): Promise<void> {
  const now = Date.now();
  const id = crypto.randomUUID();
  const sorted = [...match.standings].sort((a, b) => b.score - a.score || b.locks - a.locks);
  const winner = sorted[0] ?? null;
  const participants = sorted.map((s) => s.playerId);

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO matches
         (id, room_code, mode, is_public, player_count, winner_id, winner_callsign, participants_json, standings_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        match.roomCode,
        match.mode,
        match.isPublic ? 1 : 0,
        sorted.length,
        winner?.playerId ?? null,
        winner?.callsign ?? null,
        JSON.stringify(participants),
        JSON.stringify(sorted),
        now
      ),
  ];

  for (const p of sorted) {
    if (p.isBot) continue;
    const isWin = winner && winner.playerId === p.playerId ? 1 : 0;
    stmts.push(
      db
        .prepare(
          `UPDATE players
           SET mp_played = mp_played + 1, mp_wins = mp_wins + ?, updated_at = ?
           WHERE id = ?`
        )
        .bind(isWin, now, p.playerId)
    );
  }

  await db.batch(stmts);
}

export async function getRecentMatches(
  db: D1Database,
  playerId?: string | null,
  limit = 15
): Promise<MatchSummary[]> {
  const res = playerId
    ? await db
        .prepare(
          `SELECT * FROM matches
           WHERE participants_json LIKE ?
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .bind(`%"${playerId}"%`, limit)
        .all<MatchRow>()
    : await db
        .prepare(
          `SELECT * FROM matches
           WHERE is_public = 1
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .bind(limit)
        .all<MatchRow>();

  return (res.results ?? []).map((row) => ({
    id: row.id,
    roomCode: row.room_code,
    mode: row.mode as RoomMode,
    playerCount: row.player_count,
    winnerId: row.winner_id,
    winnerCallsign: row.winner_callsign,
    standings: JSON.parse(row.standings_json) as MatchSummary["standings"],
    createdAt: row.created_at,
  }));
}
