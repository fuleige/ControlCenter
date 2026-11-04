import { describe, expect, it } from "vitest";
import { contextLevel, quotaAlert } from "./status-levels";
import type { NodeQuotaReport } from "./types";

describe("context level", () => {
  it("turns yellow at 60% and red at 80% of the model window, whatever the runtime", () => {
    expect(contextLevel(599_999, 1_000_000)).toMatchObject({ level: "normal", percent: 60 });
    expect(contextLevel(600_000, 1_000_000)).toMatchObject({ level: "warning", percent: 60 });
    expect(contextLevel(799_000, 1_000_000).level).toBe("warning");
    expect(contextLevel(800_000, 1_000_000)).toMatchObject({ level: "critical", percent: 80 });
    expect(contextLevel(240_000, 400_000).level).toBe("warning");
    expect(contextLevel(330_000, 400_000)).toMatchObject({ level: "critical", percent: 83 });
  });
});

describe("quota alert", () => {
  const now = Date.parse("2026-11-04T10:00:00.000Z");
  const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const report = (primary: number, secondary: number, secondaryResetsAt = "2026-11-04T12:00:00.000Z"): NodeQuotaReport => ({
    runtime: "codex",
    account: { type: "chatgpt", planType: "pro" },
    rateLimits: {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: primary, windowDurationMins: 10080, resetsAt: seconds("2026-11-08T00:00:00.000Z") },
        secondary: { usedPercent: secondary, windowDurationMins: 300, resetsAt: seconds(secondaryResetsAt) },
      },
    },
  } as NodeQuotaReport);
  const succeededAt = "2026-11-04T09:00:00.000Z";

  it("reports the fullest window from 75% and nothing below", () => {
    expect(quotaAlert(null, now)).toBeNull();
    expect(quotaAlert({ report: report(40, 60), succeededAt }, now)).toBeNull();
    expect(quotaAlert({ report: report(80, 60), succeededAt }, now)).toMatchObject({ level: "warning", meter: { label: "每周", percent: 80 } });
    expect(quotaAlert({ report: report(80, 95), succeededAt }, now)).toMatchObject({ level: "critical", meter: { label: "5 小时", percent: 95 } });
  });

  it("ignores windows that have reset since the stored read", () => {
    expect(quotaAlert({ report: report(40, 95, "2026-11-04T09:30:00.000Z"), succeededAt }, now)).toBeNull();
  });
});

describe("agent upgrade", async () => {
  const { agentUpgradeTarget, compareVersions } = await import("./status-levels");
  it("compares numerically and offers only newer versions", () => {
    expect(compareVersions("0.3.9", "0.3.10")).toBeLessThan(0);
    expect(compareVersions("v0.3.27", "0.3.27")).toBe(0);
    expect(agentUpgradeTarget("0.3.26", "0.3.27")).toBe("0.3.27");
    expect(agentUpgradeTarget("0.3.27", "0.3.27")).toBeNull();
    expect(agentUpgradeTarget("0.4.0", "0.3.27")).toBeNull();
  });
});

describe("connection stability", async () => {
  const { recordConnections, unstableReconnects } = await import("./status-levels");
  const start = Date.parse("2026-11-04T10:00:00.000Z");
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  it("counts the connection starts the page saw and flags three within ten minutes", () => {
    let history: ReadonlyMap<string, readonly number[]> = new Map();
    history = recordConnections(history, [{ id: "a", connectedAt: at(0) }], start);
    expect(unstableReconnects(history.get("a"), start)).toBeNull();
    // The same connection seen again changes nothing.
    expect(recordConnections(history, [{ id: "a", connectedAt: at(0) }], start + 1000)).toBe(history);
    history = recordConnections(history, [{ id: "a", connectedAt: null }], start + 60_000);
    history = recordConnections(history, [{ id: "a", connectedAt: at(2) }], start + 120_000);
    expect(unstableReconnects(history.get("a"), start + 120_000)).toBeNull();
    history = recordConnections(history, [{ id: "a", connectedAt: at(5) }], start + 300_000);
    expect(unstableReconnects(history.get("a"), start + 300_000)).toBe(2);
    // Once the early starts age out, the node is stable again.
    expect(unstableReconnects(history.get("a"), start + 11 * 60_000)).toBeNull();
    history = recordConnections(history, [{ id: "a", connectedAt: at(5) }], start + 11 * 60_000);
    expect(history.get("a")).toEqual([Date.parse(at(2)), Date.parse(at(5))]);
  });
  it("ignores a connection that started before the window, as on a fresh page", () => {
    const history = recordConnections(new Map(), [{ id: "a", connectedAt: at(-30) }], start);
    expect(history.size).toBe(0);
  });
});
