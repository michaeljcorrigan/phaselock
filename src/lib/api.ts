import type {
  DailyRunSummary,
  DailySignalPublic,
  LeaderboardEntry,
  MatchSummary,
  PlayerProfile,
  PublicLobbyEntry,
  RoomMode,
  RoomStateSnapshot,
  StageSubmission,
} from "../../shared/types";

const RECOVERY_STORAGE_KEY = "phaselock_recovery_key";

export function getSavedRecoveryKey(): string | null {
  try {
    return localStorage.getItem(RECOVERY_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveRecoveryKey(key: string | null): void {
  try {
    if (key) localStorage.setItem(RECOVERY_STORAGE_KEY, key);
    else localStorage.removeItem(RECOVERY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`) as Error & {
      status?: number;
      payload?: T;
    };
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export interface DailyResponse {
  dateKey: string;
  dayNumber: number;
  archiveKeys: string[];
  signals: DailySignalPublic[];
  existingRun: DailyRunSummary | null;
  shareCard: string | null;
}

export interface DailySubmitResponse {
  alreadySubmitted: boolean;
  run: DailyRunSummary;
  profile: PlayerProfile;
  recoveryKey: string | null;
  shareCard: string;
}

export interface LeaderboardResponse {
  dateKey: string;
  dayNumber: number;
  entries: LeaderboardEntry[];
  myEntry: LeaderboardEntry | null;
  playerHistory: DailyRunSummary[];
  recentMatches: MatchSummary[];
}

export async function fetchSession(): Promise<PlayerProfile | null> {
  const data = await requestJson<{ player: PlayerProfile | null }>("/api/session");
  return data.player;
}

export async function createOrRestoreSession(opts: {
  callsign?: string;
  recoveryKey?: string;
}): Promise<{ player: PlayerProfile; recoveryKey?: string }> {
  const data = await requestJson<{ player: PlayerProfile; recoveryKey?: string }>("/api/session", {
    method: "POST",
    body: JSON.stringify(opts),
  });
  if (data.recoveryKey) saveRecoveryKey(data.recoveryKey);
  return data;
}

export async function updateProfile(patch: {
  callsign?: string;
  audioEnabled?: boolean;
  showHints?: boolean;
}): Promise<PlayerProfile> {
  const data = await requestJson<{ player: PlayerProfile }>("/api/profile", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.player;
}

export async function fetchDaily(dateKey?: string): Promise<DailyResponse> {
  const qs = dateKey ? `?date=${encodeURIComponent(dateKey)}` : "";
  return requestJson<DailyResponse>(`/api/daily${qs}`);
}

export async function submitDailyRun(params: {
  dateKey: string;
  stages: StageSubmission[];
  callsign?: string;
}): Promise<DailySubmitResponse> {
  const res = await fetch("/api/daily/submit", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as DailySubmitResponse & { error?: string };
  if (!res.ok && res.status !== 409) {
    throw new Error(data.error || "Failed to submit daily run");
  }
  if (data.recoveryKey) saveRecoveryKey(data.recoveryKey);
  return data;
}

export async function fetchLeaderboard(dateKey?: string): Promise<LeaderboardResponse> {
  const qs = dateKey ? `?date=${encodeURIComponent(dateKey)}` : "";
  return requestJson<LeaderboardResponse>(`/api/leaderboard${qs}`);
}

export async function fetchLobbies(): Promise<PublicLobbyEntry[]> {
  const data = await requestJson<{ lobbies: PublicLobbyEntry[] }>("/api/lobbies");
  return data.lobbies;
}

export async function createRoom(params: {
  mode: RoomMode;
  isPublic: boolean;
  callsign?: string;
}): Promise<{
  roomCode: string;
  state: RoomStateSnapshot;
  player: PlayerProfile;
  recoveryKey: string | null;
}> {
  const data = await requestJson<{
    roomCode: string;
    state: RoomStateSnapshot;
    player: PlayerProfile;
    recoveryKey: string | null;
  }>("/api/rooms", {
    method: "POST",
    body: JSON.stringify(params),
  });
  if (data.recoveryKey) saveRecoveryKey(data.recoveryKey);
  return data;
}

export async function checkRoomExists(roomCode: string): Promise<RoomStateSnapshot> {
  const data = await requestJson<{ state: RoomStateSnapshot }>(
    `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}`
  );
  return data.state;
}

export function buildWsUrl(path: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${path}`;
}
