export const SAMPLE_COUNT = 256;
export const MAX_CAPTURES = 5;
export const LOCK_THRESHOLD_PCT = 97.5;
export const LAUNCH_DATE = "2026-12-30";

export const SHAPES = ["sine", "square", "triangle", "saw"] as const;
export type WaveShape = (typeof SHAPES)[number];

export const FREQS = [1, 2, 3, 4, 5, 6] as const;
export type HarmonicFreq = (typeof FREQS)[number];

export const OSC_A_AMPS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as const;
export const OSC_B_AMPS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5] as const;

export const PHASES = [0, 45, 90, 135, 180, 225, 270, 315] as const;
export type PhaseDeg = (typeof PHASES)[number];

export const MIX_MODES = ["add", "am"] as const;
export type MixMode = (typeof MIX_MODES)[number];

export const STAGES = [
  "bypass",
  "half_rect",
  "full_rect",
  "clip",
  "rc_lpf",
  "rc_hpf",
] as const;
export type AnalogStage = (typeof STAGES)[number];

export const CLIP_LEVELS = [0.5, 0.75, 1.0, 1.25] as const;
export const RC_CUTOFFS = [1, 2, 3, 4] as const;
export const DC_OFFSETS = [-1.0, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1.0] as const;

export type EvalMode = "match" | "jam";
export type DifficultyTier = "warmup" | "harmonic" | "blackbox";
export type RoomMode = "race" | "jammer";

export interface OscConfig {
  shape: WaveShape;
  freq: number;
  amp: number;
  phase: number;
}

export interface OscBConfig extends OscConfig {
  enabled: boolean;
  mixMode: MixMode;
}

export interface SynthPatch {
  oscA: OscConfig;
  oscB: OscBConfig;
  stage: AnalogStage;
  stageParam: number;
  invert: boolean;
  dcOffset: number;
}

export interface SynthResult {
  samples: number[];
  /** Harmonics DC (0), 1f..8f amplitudes (single-sided scaled) */
  spectrum: number[];
  /** First 32 real cosine FFT coefficients normalized for Web Audio PeriodicWave */
  fftRe: number[];
  /** First 32 imag sine FFT coefficients normalized for Web Audio PeriodicWave */
  fftIm: number[];
  rms: number;
  vpp: number;
  dcMean: number;
  peakAbs: number;
}

export interface CaptureEval {
  mode: EvalMode;
  matchPct: number;
  rmsError: number;
  attenuationDb: number;
  dcDelta: number;
  vppTarget: number;
  vppPlayer: number;
  residual: number[];
  isLocked: boolean;
}

export interface StageMeta {
  index: number;
  id: string;
  title: string;
  difficulty: DifficultyTier;
  subtitle: string;
  hintTags: string[];
}

export interface DailySignalTarget {
  meta: StageMeta;
  patch: SynthPatch;
  synth: SynthResult;
}

export interface DailySignalPublic {
  meta: StageMeta;
  samples: number[];
  spectrum: number[];
  fftRe: number[];
  fftIm: number[];
  rms: number;
  vpp: number;
  dcMean: number;
}

export interface StageSubmission {
  stageIndex: number;
  patch: SynthPatch;
  capturesUsed: number;
  usedFft: boolean;
  elapsedMs: number;
}

export interface VerifiedStageResult {
  stageIndex: number;
  title: string;
  difficulty: DifficultyTier;
  matchPct: number;
  isLocked: boolean;
  capturesUsed: number;
  usedFft: boolean;
  elapsedMs: number;
  score: number;
  playerPatch: SynthPatch;
  targetPatch: SynthPatch;
}

export type RankTier =
  | "Noise Floor"
  | "Open Loop"
  | "Stable"
  | "Critically Damped"
  | "Phase Locked"
  | "Golden Silicon";

export interface PlayerProfile {
  id: string;
  callsign: string;
  audioEnabled: boolean;
  showHints: boolean;
  currentStreak: number;
  bestStreak: number;
  lastDailyDate: string | null;
  totalLocks: number;
  mpPlayed: number;
  mpWins: number;
}

export interface DailyRunSummary {
  id: string;
  dateKey: string;
  dayNumber: number;
  playerId: string;
  callsign: string;
  totalScore: number;
  rankTier: RankTier;
  locksCount: number;
  stages: VerifiedStageResult[];
  elapsedMs: number;
  createdAt: number;
}

export interface LeaderboardEntry {
  rank: number;
  playerId: string;
  callsign: string;
  totalScore: number;
  rankTier: RankTier;
  locksCount: number;
  elapsedMs: number;
  createdAt: number;
}

export interface MatchSummary {
  id: string;
  roomCode: string;
  mode: RoomMode;
  playerCount: number;
  winnerId: string | null;
  winnerCallsign: string | null;
  standings: Array<{
    playerId: string;
    callsign: string;
    score: number;
    locks: number;
    isBot: boolean;
  }>;
  createdAt: number;
}

export interface PublicLobbyEntry {
  roomCode: string;
  mode: RoomMode;
  hostCallsign: string;
  playerCount: number;
  maxPlayers: number;
  status: "lobby" | "playing" | "finished";
  updatedAt: number;
}

export interface RoomPlayerState {
  id: string;
  callsign: string;
  isHost: boolean;
  isBot: boolean;
  connected: boolean;
  ready: boolean;
  totalScore: number;
  roundScore: number;
  locks: number;
  /** Current round progress */
  capturesUsed: number;
  bestPct: number;
  lastPct: number;
  lastDb: number;
  locked: boolean;
}

export type RoomPhase =
  | "lobby"
  | "race_active"
  | "tx_build"
  | "jam_phase"
  | "intermission"
  | "finished";

export interface RoundReveal {
  roundIndex: number;
  mode: RoomMode;
  targetPatch: SynthPatch;
  optimalJamPatch?: SynthPatch;
  txPlayerId?: string;
  jammerPlayerId?: string;
  bestAttenuationPct?: number;
  bestAttenuationDb?: number;
  jammerPoints?: number;
  txPoints?: number;
  note: string;
}

export interface RoomStateSnapshot {
  roomCode: string;
  mode: RoomMode;
  isPublic: boolean;
  phase: RoomPhase;
  roundIndex: number;
  totalRounds: number;
  difficulty: DifficultyTier;
  roundTitle: string;
  deadlineMs: number | null;
  scrambleTriggered: boolean;
  txPlayerId: string | null;
  jammerPlayerId: string | null;
  targetPublic: DailySignalPublic | null;
  /** Only populated for the active TX player or spectator post-lock/reveal */
  lastJamCaptureSamples: number[] | null;
  lastJamResidual: number[] | null;
  lastJamStats: {
    matchPct: number;
    attenuationDb: number;
    dcDelta: number;
    capturesUsed: number;
    vppPlayer: number;
  } | null;
  players: RoomPlayerState[];
  lastReveal: RoundReveal | null;
  winnerCallsign: string | null;
}

export type ClientRoomMessage =
  | { type: "toggle_ready"; ready?: boolean }
  | { type: "add_bot" }
  | { type: "remove_bot" }
  | { type: "start_match" }
  | { type: "submit_capture"; patch: SynthPatch; usedFft?: boolean }
  | { type: "tx_lock"; patch: SynthPatch }
  | { type: "use_fft_peek" }
  | { type: "rematch" }
  | { type: "leave_room" };

export type ServerRoomMessage =
  | { type: "state"; state: RoomStateSnapshot; youId: string }
  | {
      type: "capture_result";
      patch: SynthPatch;
      playerSynth: SynthResult;
      eval: CaptureEval;
      capturesUsed: number;
      roundScore: number;
    }
  | { type: "tx_accepted"; patch: SynthPatch; synth: SynthResult }
  | { type: "error"; message: string };
