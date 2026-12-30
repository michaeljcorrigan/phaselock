import { useEffect, useState } from "react";
import type { PlayerProfile } from "../../shared/types";
import { fetchLeaderboard, type LeaderboardResponse } from "../lib/api";

interface LeaderboardViewProps {
  player: PlayerProfile | null;
}

export function LeaderboardView({ player }: LeaderboardViewProps) {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchLeaderboard()
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to load leaderboard");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="panel-card">
        <h2>Loading Daily Board…</h2>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="panel-card">
        <h2>Daily Board Unavailable</h2>
        <div className="inline-notice err">{error ?? "Unknown error"}</div>
      </div>
    );
  }

  return (
    <div className="panel-grid">
      <section className="panel-card full">
        <div className="form-row" style={{ justifyContent: "space-between" }}>
          <h2>
            Day #{data.dayNumber} Global Leaderboard ({data.dateKey})
          </h2>
          {data.myEntry && (
            <span className="badge green">
              YOUR RANK: #{data.myEntry.rank} · {data.myEntry.totalScore} PTS
            </span>
          )}
        </div>

        {data.entries.length === 0 ? (
          <p>No verified runs submitted yet today. Complete the Daily Calibration to claim #1!</p>
        ) : (
          <div className="table-wrap">
            <table className="bench-table">
              <caption>Top daily scores verified against the signal engine</caption>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Callsign</th>
                  <th scope="col">Score</th>
                  <th scope="col">Locks</th>
                  <th scope="col">Tier</th>
                  <th scope="col">Time</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((entry) => (
                  <tr key={entry.playerId} className={player?.id === entry.playerId ? "is-me" : ""}>
                    <td className="mono">#{entry.rank}</td>
                    <td className="mono" style={{ fontWeight: 700 }}>
                      {entry.callsign}
                    </td>
                    <td className="mono" style={{ color: "var(--ch2-green)", fontWeight: 700 }}>
                      {entry.totalScore}
                    </td>
                    <td className="mono">{entry.locksCount}/3</td>
                    <td>
                      <span className="badge amber">{entry.rankTier}</span>
                    </td>
                    <td className="mono">{Math.round(entry.elapsedMs / 1000)}s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel-card">
        <h2>Your Daily History</h2>
        {data.playerHistory.length === 0 ? (
          <p>Submit a Daily Calibration run to build your streak history.</p>
        ) : (
          <div className="table-wrap">
            <table className="bench-table">
              <caption>Recent verified daily runs</caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Score</th>
                  <th scope="col">Locks</th>
                </tr>
              </thead>
              <tbody>
                {data.playerHistory.map((h) => (
                  <tr key={h.id}>
                    <td className="mono">{h.dateKey}</td>
                    <td className="mono">{h.totalScore}</td>
                    <td className="mono">{h.locksCount}/3</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel-card">
        <h2>Recent Multiplayer Matches</h2>
        {data.recentMatches.length === 0 ? (
          <p>No completed multiplayer matches logged yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="bench-table">
              <caption>Completed rooms</caption>
              <thead>
                <tr>
                  <th scope="col">Mode</th>
                  <th scope="col">Winner</th>
                  <th scope="col">Players</th>
                </tr>
              </thead>
              <tbody>
                {data.recentMatches.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <span className={`badge ${m.mode === "jammer" ? "amber" : "green"}`}>
                        {m.mode === "jammer" ? "TX vs JAM" : "RACE"}
                      </span>
                    </td>
                    <td className="mono">{m.winnerCallsign ?? "—"}</td>
                    <td className="mono">{m.playerCount}</td>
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
