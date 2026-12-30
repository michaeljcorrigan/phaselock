import type { PlayerProfile } from "../../shared/types";

export type AppView = "daily" | "practice" | "multiplayer" | "leaderboard";

interface BenchHeaderProps {
  view: AppView;
  onSelectView: (view: AppView) => void;
  audioEnabled: boolean;
  onToggleAudio: () => void;
  onOpenHelp: () => void;
  onOpenProfile: () => void;
  player: PlayerProfile | null;
  dayNumber: number | null;
}

export function BenchHeader({
  view,
  onSelectView,
  audioEnabled,
  onToggleAudio,
  onOpenHelp,
  onOpenProfile,
  player,
  dayNumber,
}: BenchHeaderProps) {
  const navItems: Array<{ id: AppView; label: string }> = [
    { id: "daily", label: "Daily" },
    { id: "practice", label: "Practice" },
    { id: "multiplayer", label: "Multiplayer" },
    { id: "leaderboard", label: "Board" },
  ];

  return (
    <header className="bench-header">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
            <path
              d="M2 12H5.5C7 6 9 6 10.5 12C12 18 14 18 15.5 12C16.5 9 18 9 19 12H22"
              stroke="#F5A623"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M2 12H5.5C7 17 9 17 10.5 12C12 7 14 7 15.5 12C16.5 15 18 15 19 12H22"
              stroke="#3DF59F"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeDasharray="2 2"
            />
          </svg>
        </div>
        <div>
          <h1 className="brand-title">PHASELOCK</h1>
          <div className="brand-sub">
            {dayNumber ? `DAY #${dayNumber} · DUAL-TRACE BENCH` : "DUAL-TRACE SIGNAL BENCH"}
          </div>
        </div>
      </div>

      <nav className="mode-nav" aria-label="Primary modes">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className="nav-tab"
            aria-current={view === item.id ? "page" : undefined}
            onClick={() => onSelectView(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="header-controls">
        <button
          type="button"
          className={`instrument-btn ${audioEnabled ? "active-cyan" : ""}`}
          aria-pressed={audioEnabled}
          onClick={onToggleAudio}
        >
          <span aria-hidden="true">{audioEnabled ? "◉" : "◎"}</span>
          <span>{audioEnabled ? "AUDIO ON" : "AUDIO"}</span>
        </button>

        <button
          type="button"
          className="instrument-btn mono"
          onClick={onOpenProfile}
          aria-label="Open operator callsign and profile"
        >
          <span>{player ? player.callsign : "SET CALLSIGN"}</span>
        </button>

        <button
          type="button"
          className="instrument-btn icon-btn"
          onClick={onOpenHelp}
          aria-label="How to play and signal guide"
        >
          ?
        </button>
      </div>
    </header>
  );
}
