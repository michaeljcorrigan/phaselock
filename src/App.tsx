import { useEffect, useRef, useState } from "react";
import type { PlayerProfile } from "../shared/types";
import { BenchHeader, type AppView } from "./components/BenchHeader";
import { DailyMode } from "./components/DailyMode";
import { HowToPlayDialog } from "./components/HowToPlayDialog";
import { LeaderboardView } from "./components/LeaderboardView";
import { LiveRoom } from "./components/LiveRoom";
import { MultiplayerHub } from "./components/MultiplayerHub";
import { PracticeMode } from "./components/PracticeMode";
import { benchAudio } from "./engine/audioSynth";
import {
  createOrRestoreSession,
  fetchSession,
  getSavedRecoveryKey,
  updateProfile,
} from "./lib/api";

export function App() {
  const [view, setView] = useState<AppView>("daily");
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [player, setPlayer] = useState<PlayerProfile | null>(null);
  const [dayNumber, setDayNumber] = useState<number | null>(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const profileDialogRef = useRef<HTMLDialogElement | null>(null);
  const [callsignInput, setCallsignInput] = useState("");
  const [recoveryInput, setRecoveryInput] = useState("");
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  // Restore session + check ?room=XXXX invite link
  useEffect(() => {
    void fetchSession()
      .then((p) => {
        if (p) {
          setPlayer(p);
          setCallsignInput(p.callsign);
        }
      })
      .catch(() => {});

    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get("room")?.toUpperCase();
    if (roomParam && /^[A-Z0-9]{4}$/.test(roomParam)) {
      setView("multiplayer");
      setActiveRoomCode(roomParam);
    }
  }, []);

  useEffect(() => {
    const dialog = profileDialogRef.current;
    if (!dialog) return;
    if (profileOpen && !dialog.open) {
      setCallsignInput(player?.callsign ?? "");
      setProfileMsg(null);
      setProfileErr(null);
      dialog.showModal();
    } else if (!profileOpen && dialog.open) {
      dialog.close();
    }
  }, [profileOpen, player]);

  const handleToggleAudio = () => {
    const next = !audioEnabled;
    setAudioEnabled(next);
    benchAudio.setEnabled(next);
    if (player) {
      void updateProfile({ audioEnabled: next }).then(setPlayer).catch(() => {});
    }
  };

  const handleSaveCallsign = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);
    const trimmed = callsignInput.trim();
    if (trimmed.length < 2) {
      setProfileErr("Callsign must be 2–20 characters.");
      return;
    }
    try {
      if (player) {
        const updated = await updateProfile({ callsign: trimmed });
        setPlayer(updated);
      } else {
        const created = await createOrRestoreSession({ callsign: trimmed });
        setPlayer(created.player);
      }
      setProfileMsg("Callsign saved.");
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : "Save failed");
    }
  };

  const handleRestoreKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);
    try {
      const res = await createOrRestoreSession({ recoveryKey: recoveryInput.trim() });
      setPlayer(res.player);
      setCallsignInput(res.player.callsign);
      setRecoveryInput("");
      setProfileMsg(`Restored profile ${res.player.callsign}.`);
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : "Invalid recovery key");
    }
  };

  const handleEnterRoom = (code: string) => {
    setActiveRoomCode(code);
    setView("multiplayer");
    const url = new URL(window.location.href);
    url.searchParams.set("room", code);
    window.history.replaceState({}, "", url.toString());
  };

  const handleLeaveRoom = () => {
    setActiveRoomCode(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    window.history.replaceState({}, "", url.toString());
  };

  const savedRecoveryKey = getSavedRecoveryKey();

  return (
    <div className="app-shell">
      <a href="#main-bench" className="skip-link visually-hidden">
        Skip to bench
      </a>

      <BenchHeader
        view={view}
        onSelectView={(next) => {
          setView(next);
          if (next !== "multiplayer") handleLeaveRoom();
        }}
        audioEnabled={audioEnabled}
        onToggleAudio={handleToggleAudio}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenProfile={() => setProfileOpen(true)}
        player={player}
        dayNumber={dayNumber}
      />

      <main id="main-bench" tabIndex={-1}>
        {view === "daily" && (
          <DailyMode
            player={player}
            onPlayerUpdate={setPlayer}
            onOpenLeaderboard={() => setView("leaderboard")}
            onDayNumberChange={setDayNumber}
          />
        )}
        {view === "practice" && <PracticeMode showHints={player?.showHints ?? true} />}
        {view === "multiplayer" &&
          (activeRoomCode ? (
            <LiveRoom
              roomCode={activeRoomCode}
              player={player}
              onPlayerUpdate={setPlayer}
              onLeave={handleLeaveRoom}
            />
          ) : (
            <MultiplayerHub
              player={player}
              onPlayerUpdate={setPlayer}
              onEnterRoom={handleEnterRoom}
            />
          ))}
        {view === "leaderboard" && <LeaderboardView player={player} />}
      </main>

      <HowToPlayDialog open={helpOpen} onClose={() => setHelpOpen(false)} />

      {/* Operator Profile & Recovery Dialog */}
      <dialog
        ref={profileDialogRef}
        id="profile-dialog"
        aria-labelledby="profile-dialog-title"
        onClose={() => {
          if (profileDialogRef.current) profileDialogRef.current.returnValue = "";
          setProfileOpen(false);
        }}
        {...({ closedby: "any" } as React.DialogHTMLAttributes<HTMLDialogElement>)}
      >
        <div className="dialog-header">
          <h1 id="profile-dialog-title">Operator Profile</h1>
          <form method="dialog">
            <button type="submit" className="instrument-btn">
              Close
            </button>
          </form>
        </div>

        <div className="dialog-body">
          {profileMsg && <div className="inline-notice good">{profileMsg}</div>}
          {profileErr && (
            <div className="inline-notice err" role="alert">
              {profileErr}
            </div>
          )}

          <form onSubmit={(e) => void handleSaveCallsign(e)} className="form-row">
            <label htmlFor="profile-callsign" className="knob-label">
              CALLSIGN
            </label>
            <input
              id="profile-callsign"
              type="text"
              className="text-input"
              maxLength={20}
              value={callsignInput}
              onChange={(e) => setCallsignInput(e.target.value)}
              placeholder="e.g. NYQUIST-88"
            />
            <button type="submit" className="instrument-btn primary-action">
              SAVE
            </button>
          </form>

          {player && (
            <div className="telemetry-bar">
              <div className="telemetry-cell">
                <span className="telemetry-label">STREAK</span>
                <span className="telemetry-value good">{player.currentStreak}d</span>
              </div>
              <div className="telemetry-cell">
                <span className="telemetry-label">BEST STREAK</span>
                <span className="telemetry-value warn">{player.bestStreak}d</span>
              </div>
              <div className="telemetry-cell">
                <span className="telemetry-label">LOCKS</span>
                <span className="telemetry-value cyan">{player.totalLocks}</span>
              </div>
              <div className="telemetry-cell">
                <span className="telemetry-label">MP WINS</span>
                <span className="telemetry-value">
                  {player.mpWins}/{player.mpPlayed}
                </span>
              </div>
            </div>
          )}

          {player && (
            <div className="form-row">
              <button
                type="button"
                className={`instrument-btn ${player.showHints ? "active-cyan" : ""}`}
                aria-pressed={player.showHints}
                onClick={() => {
                  void updateProfile({ showHints: !player.showHints }).then(setPlayer);
                }}
              >
                {player.showHints ? "STAGE HINTS (?): ON" : "STAGE HINTS (?): OFF"}
              </button>
            </div>
          )}

          {savedRecoveryKey && (
            <div>
              <div className="knob-label">DEVICE RECOVERY KEY (KEEP PRIVATE)</div>
              <pre className="share-pre" style={{ fontSize: "0.7rem", wordBreak: "break-all" }}>
                {savedRecoveryKey}
              </pre>
            </div>
          )}

          <form onSubmit={(e) => void handleRestoreKey(e)} className="form-row">
            <label htmlFor="restore-key" className="knob-label">
              RESTORE KEY
            </label>
            <input
              id="restore-key"
              type="text"
              className="text-input"
              style={{ flex: 1 }}
              value={recoveryInput}
              onChange={(e) => setRecoveryInput(e.target.value)}
              placeholder="Paste recovery key from another device"
            />
            <button type="submit" className="instrument-btn">
              RESTORE
            </button>
          </form>
        </div>
      </dialog>
    </div>
  );
}
export default App;
