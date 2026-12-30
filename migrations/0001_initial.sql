-- PHASELOCK initial D1 schema (Cloudflare Workers + D1 SQLite)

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
);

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
);

CREATE INDEX IF NOT EXISTS idx_daily_runs_board
  ON daily_runs(date_key, total_score DESC, elapsed_ms ASC);

CREATE INDEX IF NOT EXISTS idx_daily_runs_player
  ON daily_runs(player_id, date_key DESC);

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
);

CREATE INDEX IF NOT EXISTS idx_matches_created
  ON matches(created_at DESC);
