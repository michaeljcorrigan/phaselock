import { DurableObject } from "cloudflare:workers";
import type { PublicLobbyEntry, RoomMode } from "../shared/types";

const STALE_LOBBY_MS = 20 * 60 * 1000;

type LobbyRow = {
  room_code: string;
  mode: string;
  host_callsign: string;
  player_count: number;
  max_players: number;
  status: string;
  updated_at: number;
};

export class LobbyDirectory extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS public_lobbies (
          room_code TEXT PRIMARY KEY,
          mode TEXT NOT NULL,
          host_callsign TEXT NOT NULL,
          player_count INTEGER NOT NULL,
          max_players INTEGER NOT NULL,
          status TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    });
  }

  private queryLobbies(): PublicLobbyEntry[] {
    const cutoff = Date.now() - STALE_LOBBY_MS;
    this.ctx.storage.sql.exec("DELETE FROM public_lobbies WHERE updated_at < ?", cutoff);
    const rows = this.ctx.storage.sql
      .exec<LobbyRow>("SELECT * FROM public_lobbies WHERE status != 'finished' ORDER BY updated_at DESC LIMIT 30")
      .toArray();
    return rows.map((r) => ({
      roomCode: r.room_code,
      mode: r.mode as RoomMode,
      hostCallsign: r.host_callsign,
      playerCount: r.player_count,
      maxPlayers: r.max_players,
      status: r.status as PublicLobbyEntry["status"],
      updatedAt: r.updated_at,
    }));
  }

  private broadcastLobbies(): void {
    const payload = JSON.stringify({ type: "lobbies", lobbies: this.queryLobbies() });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        // Ignore dead socket; runtime will fire close/error
      }
    }
  }

  async upsertLobby(entry: Omit<PublicLobbyEntry, "updatedAt">): Promise<void> {
    const now = Date.now();
    if (entry.status === "finished" || entry.playerCount <= 0) {
      this.ctx.storage.sql.exec("DELETE FROM public_lobbies WHERE room_code = ?", entry.roomCode);
    } else {
      this.ctx.storage.sql.exec(
        `INSERT INTO public_lobbies (room_code, mode, host_callsign, player_count, max_players, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_code) DO UPDATE SET
           mode = excluded.mode,
           host_callsign = excluded.host_callsign,
           player_count = excluded.player_count,
           max_players = excluded.max_players,
           status = excluded.status,
           updated_at = excluded.updated_at`,
        entry.roomCode,
        entry.mode,
        entry.hostCallsign,
        entry.playerCount,
        entry.maxPlayers,
        entry.status,
        now
      );
      await this.ctx.storage.setAlarm(now + STALE_LOBBY_MS);
    }
    this.broadcastLobbies();
  }

  async removeLobby(roomCode: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM public_lobbies WHERE room_code = ?", roomCode);
    this.broadcastLobbies();
  }

  async listLobbies(): Promise<PublicLobbyEntry[]> {
    return this.queryLobbies();
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (upgradeHeader !== "websocket") {
      return Response.json({ lobbies: this.queryLobbies() });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ type: "lobbies", lobbies: this.queryLobbies() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string" && message === "refresh") {
      ws.send(JSON.stringify({ type: "lobbies", lobbies: this.queryLobbies() }));
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code, "closed");
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error(JSON.stringify({ component: "LobbyDirectory", event: "ws_error", error: String(error) }));
    try {
      ws.close(1011, "ws_error");
    } catch {
      // already closed
    }
  }

  async alarm(): Promise<void> {
    this.broadcastLobbies();
    const remaining = this.queryLobbies();
    if (remaining.length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + 5 * 60 * 1000);
    }
  }
}
