import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getDailySignals, getUtcDateKey } from "../shared/dailyGenerator";
import { createDefaultPatch, invertPatchForJam } from "../shared/dsp";
import type { RoomStateSnapshot, ServerRoomMessage, StageSubmission } from "../shared/types";

describe("Worker API, D1 & Durable Objects", () => {
  it("serves /api/health with active UTC dateKey and dayNumber", async () => {
    const res = await SELF.fetch("http://example.com/api/health");
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; dateKey: string; dayNumber: number };
    expect(data.ok).toBe(true);
    expect(data.dateKey).toBe(getUtcDateKey());
    expect(data.dayNumber).toBeGreaterThanOrEqual(1);
  });

  it("returns daily signals without leaking target knob recipes", async () => {
    const res = await SELF.fetch("http://example.com/api/daily");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      dateKey: string;
      signals: Array<Record<string, unknown>>;
    };
    expect(data.signals).toHaveLength(3);
    for (const s of data.signals) {
      expect(Array.isArray(s.samples)).toBe(true);
      expect(Array.isArray(s.spectrum)).toBe(true);
      expect(s.patch).toBeUndefined();
      expect(s.targetPatch).toBeUndefined();
    }
  });

  it("creates a session, verifies daily submissions server-side, blocks duplicates, and updates leaderboard", async () => {
    const sesRes = await SELF.fetch("http://example.com/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callsign: "TESLA-01" }),
    });
    expect(sesRes.status).toBe(200);
    const sesData = (await sesRes.json()) as {
      player: { id: string; callsign: string };
      recoveryKey: string;
    };
    expect(sesData.player.callsign).toBe("TESLA-01");
    expect(sesData.recoveryKey).toContain(".");

    const dateKey = getUtcDateKey();
    const targets = getDailySignals(dateKey);
    // Perfect submission on all 3 stages
    const stages: StageSubmission[] = targets.map((t, idx) => ({
      stageIndex: idx,
      patch: t.patch,
      capturesUsed: idx + 1,
      usedFft: idx === 2,
      elapsedMs: 10000,
    }));

    const subRes = await SELF.fetch("http://example.com/api/daily/submit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Phaselock-Session": sesData.recoveryKey,
      },
      body: JSON.stringify({ dateKey, stages }),
    });
    expect(subRes.status).toBe(201);
    const subData = (await subRes.json()) as {
      alreadySubmitted: boolean;
      run: { totalScore: number; locksCount: number; rankTier: string };
      shareCard: string;
    };
    expect(subData.alreadySubmitted).toBe(false);
    expect(subData.run.locksCount).toBe(3);
    expect(subData.run.totalScore).toBeGreaterThan(2500);
    expect(subData.shareCard).toContain("PHASELOCK #");

    // Duplicate official run must return 409
    const dupRes = await SELF.fetch("http://example.com/api/daily/submit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Phaselock-Session": sesData.recoveryKey,
      },
      body: JSON.stringify({ dateKey, stages }),
    });
    expect(dupRes.status).toBe(409);

    // Leaderboard reflects verified score
    const lbRes = await SELF.fetch(`http://example.com/api/leaderboard?date=${dateKey}`, {
      headers: { "X-Phaselock-Session": sesData.recoveryKey },
    });
    expect(lbRes.status).toBe(200);
    const lbData = (await lbRes.json()) as {
      entries: Array<{ callsign: string; totalScore: number }>;
    };
    expect(lbData.entries.some((e) => e.callsign === "TESLA-01" && e.totalScore === subData.run.totalScore)).toBe(true);
  });

  it("ignores client spoofed fields by recomputing daily scores strictly from patches", async () => {
    const sesRes = await SELF.fetch("http://example.com/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callsign: "SPOOF-CHECK" }),
    });
    const { recoveryKey } = (await sesRes.json()) as { recoveryKey: string };
    const dateKey = getUtcDateKey();

    const stages = [0, 1, 2].map((stageIndex) => ({
      stageIndex,
      patch: createDefaultPatch(),
      capturesUsed: 1,
      usedFft: false,
      elapsedMs: 100,
      matchPct: 100, // Attempted spoof
      score: 1000,   // Attempted spoof
    }));

    const res = await SELF.fetch("http://example.com/api/daily/submit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Phaselock-Session": recoveryKey,
      },
      body: JSON.stringify({ dateKey, stages }),
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as { run: { totalScore: number } };
    expect(data.run.totalScore).toBeLessThan(2800);
  });

  it("creates public room, lists in LobbyDirectory, runs 1v1 TX vs Jammer with Bot via WebSocket", async () => {
    const createRes = await SELF.fetch("http://example.com/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "jammer", isPublic: true, callsign: "HOST-EE" }),
    });
    expect(createRes.status).toBe(201);
    const { roomCode, recoveryKey } = (await createRes.json()) as {
      roomCode: string;
      recoveryKey: string;
    };
    expect(roomCode).toMatch(/^[A-Z0-9]{4}$/);

    // Connect WebSocket to GameRoom
    const wsRes = await SELF.fetch(`http://example.com/ws/room/${roomCode}`, {
      headers: {
        Upgrade: "websocket",
        "X-Phaselock-Session": recoveryKey,
      },
    });
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket;
    expect(ws).toBeTruthy();
    ws!.accept();

    const messages: ServerRoomMessage[] = [];
    const waitFor = (pred: (m: ServerRoomMessage) => boolean) =>
      new Promise<ServerRoomMessage>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS message timeout")), 4000);
        const check = () => {
          const hit = messages.find(pred);
          if (hit) {
            clearTimeout(timer);
            resolve(hit);
          }
        };
        ws!.addEventListener("message", (ev) => {
          const parsed = JSON.parse(String(ev.data)) as ServerRoomMessage;
          messages.push(parsed);
          check();
        });
        check();
      });

    // Wait initial state
    const initMsg = (await waitFor((m) => m.type === "state")) as {
      type: "state";
      state: RoomStateSnapshot;
    };
    expect(initMsg.state.roomCode).toBe(roomCode);

    // Check LobbyDirectory lists this room
    const lobbiesRes = await SELF.fetch("http://example.com/api/lobbies");
    const lobbiesData = (await lobbiesRes.json()) as { lobbies: Array<{ roomCode: string }> };
    expect(lobbiesData.lobbies.some((l) => l.roomCode === roomCode)).toBe(true);

    // Add bot and start match
    ws!.send(JSON.stringify({ type: "add_bot" }));
    await waitFor((m) => m.type === "state" && m.state.players.some((p) => p.isBot));

    ws!.send(JSON.stringify({ type: "start_match" }));
    const txState = (await waitFor((m) => m.type === "state" && m.state.phase === "tx_build")) as {
      type: "state";
      state: RoomStateSnapshot;
    };
    expect(txState.state.phase).toBe("tx_build");

    // Host locks TX signal
    const txPatch = {
      ...createDefaultPatch(),
      oscA: { shape: "saw" as const, freq: 2, amp: 1.5, phase: 45 },
      stage: "half_rect" as const,
      dcOffset: 0.25,
    };
    ws!.send(JSON.stringify({ type: "tx_lock", patch: txPatch }));
    const jamState = (await waitFor((m) => m.type === "state" && m.state.phase === "jam_phase")) as {
      type: "state";
      state: RoomStateSnapshot;
    };
    expect(jamState.state.targetPublic?.samples).toHaveLength(256);

    // Verify helper produces exact cancelling patch
    expect(invertPatchForJam(txPatch).invert).toBe(true);
    ws!.close(1000, "done");
  });
});
