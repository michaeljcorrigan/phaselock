import { useEffect, useState } from "react";
import type { PlayerProfile, PublicLobbyEntry, RoomMode } from "../../shared/types";
import { buildWsUrl, checkRoomExists, createRoom, fetchLobbies } from "../lib/api";

interface MultiplayerHubProps {
  player: PlayerProfile | null;
  onPlayerUpdate: (profile: PlayerProfile) => void;
  onEnterRoom: (roomCode: string) => void;
}

export function MultiplayerHub({ player, onPlayerUpdate, onEnterRoom }: MultiplayerHubProps) {
  const [mode, setMode] = useState<RoomMode>("jammer");
  const [isPublic, setIsPublic] = useState(true);
  const [callsign, setCallsign] = useState(player?.callsign ?? "");
  const [joinCode, setJoinCode] = useState("");
  const [lobbies, setLobbies] = useState<PublicLobbyEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (player?.callsign && !callsign) setCallsign(player.callsign);
  }, [player, callsign]);

  // Initial load + live WebSocket updates from LobbyDirectory
  useEffect(() => {
    let active = true;
    void fetchLobbies()
      .then((list) => {
        if (active) setLobbies(list);
      })
      .catch(() => {});

    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(buildWsUrl("/ws/lobbies"));
      ws.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; lobbies?: PublicLobbyEntry[] };
          if (msg.type === "lobbies" && Array.isArray(msg.lobbies) && active) {
            setLobbies(msg.lobbies);
          }
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }

    const pingId = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 25000);

    return () => {
      active = false;
      clearInterval(pingId);
      ws?.close(1000, "unmount");
    };
  }, []);

  const handleCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await createRoom({
        mode,
        isPublic,
        callsign: callsign.trim() || undefined,
      });
      onPlayerUpdate(res.player);
      onEnterRoom(res.roomCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create room");
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async (rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      setError("Enter a valid 4-character room code.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await checkRoomExists(code);
      onEnterRoom(code);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Room not found");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel-grid">
      <section className="panel-card">
        <h2>Host Live Bench Room</h2>
        <p>Spin up an isolated real-time arena for private friend links or the public directory.</p>

        <div className="mode-choice-row" role="group" aria-label="Multiplayer mode">
          <button
            type="button"
            className="mode-choice"
            aria-pressed={mode === "jammer"}
            onClick={() => setMode("jammer")}
          >
            <strong style={{ color: "var(--ch1-amber)" }}>1v1 TX vs. JAMMER</strong>
            <span>Transmit tricky signals, then cancel rival waves to 0V in dB. Includes Test Bench Bot!</span>
          </button>
          <button
            type="button"
            className="mode-choice"
            aria-pressed={mode === "race"}
            onClick={() => setMode("race")}
          >
            <strong style={{ color: "var(--ch2-green)" }}>SIGNAL LOCK RACE</strong>
            <span>2–12 engineers race 3 mystery signals with live Match-% telemetry &amp; 15s scramble.</span>
          </button>
        </div>

        <div className="form-row">
          <button
            type="button"
            className={`instrument-btn ${isPublic ? "active-cyan" : ""}`}
            aria-pressed={isPublic}
            onClick={() => setIsPublic(true)}
          >
            PUBLIC LOBBY
          </button>
          <button
            type="button"
            className={`instrument-btn ${!isPublic ? "active-amber" : ""}`}
            aria-pressed={!isPublic}
            onClick={() => setIsPublic(false)}
          >
            PRIVATE CODE
          </button>
        </div>

        {!player && (
          <div className="form-row">
            <label htmlFor="host-callsign" className="mono" style={{ fontSize: "0.75rem", color: "var(--text-engraved)" }}>
              CALLSIGN
            </label>
            <input
              id="host-callsign"
              type="text"
              className="text-input"
              maxLength={20}
              placeholder="e.g. FOURIER-7"
              value={callsign}
              onChange={(e) => setCallsign(e.target.value)}
            />
          </div>
        )}

        <button
          type="button"
          className="instrument-btn primary-action"
          disabled={busy}
          onClick={() => void handleCreate()}
        >
          {busy ? "ALLOCATING BENCH…" : "CREATE ROOM"}
        </button>
      </section>

      <section className="panel-card">
        <h2>Join With Room Code</h2>
        <p>Paste a friend’s 4-letter bench code or open their invite link directly.</p>
        <form
          className="form-row"
          onSubmit={(e) => {
            e.preventDefault();
            void handleJoin(joinCode);
          }}
        >
          <label htmlFor="join-code-input" className="visually-hidden">
            4-character room code
          </label>
          <input
            id="join-code-input"
            type="text"
            className="text-input code-input"
            maxLength={4}
            placeholder="WXYZ"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
          />
          <button type="submit" className="instrument-btn active-amber" disabled={busy || joinCode.length !== 4}>
            JOIN ROOM
          </button>
        </form>

        {error && (
          <div className="inline-notice err" role="alert">
            {error}
          </div>
        )}

        <div className="inline-notice">
          <strong>Solo test?</strong> Create a <strong>1v1 TX vs. Jammer</strong> room and click{" "}
          <strong>Add Test Bench Bot</strong> inside the lobby to play against an automated opponent immediately.
        </div>
      </section>

      <section className="panel-card full">
        <h2>Public Bench Lobbies ({lobbies.length})</h2>
        {lobbies.length === 0 ? (
          <p>No open public lobbies right now — host one above to show up here live.</p>
        ) : (
          <div className="table-wrap">
            <table className="bench-table">
              <caption>Live public rooms</caption>
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Mode</th>
                  <th scope="col">Host</th>
                  <th scope="col">Players</th>
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {lobbies.map((room) => (
                  <tr key={room.roomCode}>
                    <td className="mono" style={{ color: "var(--ch1-amber)", fontWeight: 700 }}>
                      {room.roomCode}
                    </td>
                    <td>
                      <span className={`badge ${room.mode === "jammer" ? "amber" : "green"}`}>
                        {room.mode === "jammer" ? "TX vs JAM" : "RACE"}
                      </span>
                    </td>
                    <td className="mono">{room.hostCallsign}</td>
                    <td className="mono">
                      {room.playerCount}/{room.maxPlayers}
                    </td>
                    <td>
                      <span className="badge">{room.status}</span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="instrument-btn"
                        disabled={room.status !== "lobby" || room.playerCount >= room.maxPlayers}
                        onClick={() => void handleJoin(room.roomCode)}
                      >
                        JOIN
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
