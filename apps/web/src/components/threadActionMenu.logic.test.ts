import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionMenuItems, type ThreadActionMenuState } from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
  });

  it.each([
    ["while the thread is running", { isRunning: true }],
    ["before any run has completed", { hasCompletedRun: false }],
  ])("omits mark unread %s", (_, overrides) => {
    const items = buildThreadActionMenuItems({ ...baseState, ...overrides });
    expect(items.map((item) => item.id)).not.toContain("mark-unread");
  });

  it("disables only rename where no inline title editor exists", () => {
    const items = buildThreadActionMenuItems({ ...baseState, canRename: false });
    expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(["rename"]);
  });

  it("offers Attach to Orchestrator for standalone threads and disables it when read-only", () => {
    const writable = buildThreadActionMenuItems({
      ...baseState,
      orchestrator: {
        isOrchestrator: false,
        isManagedWorker: false,
        isMuted: false,
        canAttach: true,
      },
    });
    expect(writable.find((item) => item.id === "attach-to-orchestrator")?.disabled).toBeUndefined();
    expect(writable.map((item) => item.id)).not.toContain("detach-from-orchestrator");

    const readOnly = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      orchestrator: {
        isOrchestrator: false,
        isManagedWorker: false,
        isMuted: false,
        canAttach: true,
      },
    });
    expect(readOnly.find((item) => item.id === "attach-to-orchestrator")?.disabled).toBe(true);
  });

  it("offers Detach and Mute/Unmute for managed workers and omits all for orchestrators", () => {
    const unmutedWorker = buildThreadActionMenuItems({
      ...baseState,
      orchestrator: {
        isOrchestrator: false,
        isManagedWorker: true,
        isMuted: false,
        canAttach: true,
      },
    });
    expect(unmutedWorker.map((item) => item.id)).toContain("detach-from-orchestrator");
    expect(unmutedWorker.map((item) => item.id)).toContain("mute-orchestrator");
    expect(unmutedWorker.map((item) => item.id)).not.toContain("unmute-orchestrator");

    const mutedWorker = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      orchestrator: {
        isOrchestrator: false,
        isManagedWorker: true,
        isMuted: true,
        canAttach: true,
      },
    });
    expect(mutedWorker.find((item) => item.id === "detach-from-orchestrator")?.disabled).toBe(true);
    expect(mutedWorker.find((item) => item.id === "unmute-orchestrator")?.disabled).toBe(true);

    const orchestrator = buildThreadActionMenuItems({
      ...baseState,
      orchestrator: {
        isOrchestrator: true,
        isManagedWorker: false,
        isMuted: false,
        canAttach: true,
      },
    });
    expect(orchestrator.map((item) => item.id)).not.toContain("attach-to-orchestrator");
    expect(orchestrator.map((item) => item.id)).not.toContain("detach-from-orchestrator");
    expect(orchestrator.map((item) => item.id)).not.toContain("mute-orchestrator");
  });
});
