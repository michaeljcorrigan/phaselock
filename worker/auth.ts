import { createPlayer, getPlayerById, rowToProfile, type PlayerRow } from "./db";
import type { PlayerProfile } from "../shared/types";

export const COOKIE_NAME = "phaselock_sid";
const ONE_YEAR_SEC = 60 * 60 * 24 * 365;

export function sanitizeCallsign(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 20)
    .trim();
  return cleaned;
}

export function randomCallsign(): string {
  const prefixes = ["OPAMP", "NYQUIST", "FOURIER", "THEVENIN", "KIRCHHOFF", "BODE", "ZENER", "LAPLACE", "MOSFET", "PHASE"];
  const bytes = new Uint8Array(2);
  crypto.getRandomValues(bytes);
  const word = prefixes[bytes[0] % prefixes.length];
  const num = 10 + (bytes[1] % 89);
  return `${word}-${num}`;
}

export function generateTokenHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

function parseSessionTokenFromRequest(request: Request): string | null {
  const headerToken = request.headers.get("X-Phaselock-Session");
  if (headerToken && headerToken.includes(".")) return headerToken.trim();

  const cookieHeader = request.headers.get("Cookie");
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const part of pairs) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === COOKIE_NAME) {
      const val = decodeURIComponent(part.slice(idx + 1).trim());
      return val || null;
    }
  }
  return null;
}

export function buildSessionCookie(rawValue: string, isHttps: boolean): string {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(rawValue)}`,
    "Path=/",
    `Max-Age=${ONE_YEAR_SEC}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

export async function resolveSessionRow(request: Request, db: D1Database): Promise<PlayerRow | null> {
  const raw = parseSessionTokenFromRequest(request);
  if (!raw) return null;
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0) return null;
  const playerId = raw.slice(0, dotIdx);
  const token = raw.slice(dotIdx + 1);
  if (!playerId || !token) return null;

  const row = await getPlayerById(db, playerId);
  if (!row) return null;

  const candidateHash = await sha256Hex(token);
  const valid = await constantTimeEqual(candidateHash, row.token_hash);
  return valid ? row : null;
}

export async function createSession(
  db: D1Database,
  requestedCallsign: unknown,
  isHttps: boolean
): Promise<{ player: PlayerProfile; setCookieHeader: string; recoveryKey: string }> {
  const cleaned = sanitizeCallsign(requestedCallsign);
  const callsign = cleaned.length >= 2 ? cleaned : randomCallsign();
  const id = crypto.randomUUID();
  const token = generateTokenHex(24);
  const tokenHash = await sha256Hex(token);
  const player = await createPlayer(db, id, tokenHash, callsign);
  const recoveryKey = `${id}.${token}`;
  return {
    player,
    setCookieHeader: buildSessionCookie(recoveryKey, isHttps),
    recoveryKey,
  };
}

export async function restoreSession(
  db: D1Database,
  recoveryKey: string,
  isHttps: boolean
): Promise<{ player: PlayerProfile; setCookieHeader: string } | null> {
  const trimmed = recoveryKey.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0) return null;
  const playerId = trimmed.slice(0, dotIdx);
  const token = trimmed.slice(dotIdx + 1);
  const row = await getPlayerById(db, playerId);
  if (!row) return null;

  const candidateHash = await sha256Hex(token);
  const valid = await constantTimeEqual(candidateHash, row.token_hash);
  if (!valid) return null;

  return {
    player: rowToProfile(row),
    setCookieHeader: buildSessionCookie(`${playerId}.${token}`, isHttps),
  };
}
