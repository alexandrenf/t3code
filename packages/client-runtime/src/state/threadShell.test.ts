import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget } from "../connection/model.ts";
import { v2Now, v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { applyShellStreamEvent } from "./shellReducer.ts";
import { isThreadWorking } from "./threadInbox.ts";
import {
  childThreadInputsTitle,
  createEnvironmentThreadShellAtoms,
  resolveListedAncestorThreadRef,
} from "./threadShell.ts";

const environmentId = EnvironmentId.make("environment-v2");
const remoteEnvironmentId = EnvironmentId.make("remote-environment-v2");
const otherProjectId = ProjectId.make("other-project");

function makeHarness(environmentIds: ReadonlyArray<EnvironmentId> = [environmentId]) {
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>(v2ShellSnapshot),
  );
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map(
      environmentIds.map((id) => [
        id,
        {
          target: new PrimaryConnectionTarget({
            environmentId: id,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  });
  return {
    registry: AtomRegistry.make(),
    snapshotAtom,
    catalogValueAtom,
    threads: createEnvironmentThreadShellAtoms({
      catalogValueAtom,
      snapshotAtom,
      hiddenThreadTagsAtom: () => Atom.make(null),
    }),
  };
}

describe("v2 thread shell lists", () => {
  it("builds no child index while no child asks for input", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    let parentIdReads = 0;
    const child = {
      ...v2ThreadShell,
      id: ThreadId.make("child"),
      creationSource: "mcp" as const,
      lineage: {
        rootThreadId: v2ThreadShell.id,
        relationshipToParent: "subagent" as const,
        // Nothing is pending, so only the child index would read parent ids.
        get parentThreadId() {
          parentIdReads++;
          return v2ThreadShell.id;
        },
      },
    };
    const inputs = threads.childThreadInputsAtom({ environmentId, threadId: v2ThreadShell.id });
    const dispose = registry.mount(inputs);
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [v2ThreadShell, child],
    });
    expect(registry.get(inputs)).toEqual([]);
    expect(parentIdReads).toBe(0);
    dispose();
    registry.dispose();
  });

  it("preserves ordered reference arrays when a middle thread changes", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const snapshot = {
      ...v2ShellSnapshot,
      threads: ["a", "b", "c"].map((id) => ({ ...v2ThreadShell, id: ThreadId.make(id) })),
    };
    registry.set(snapshotAtom(environmentId), snapshot);
    const dispose = registry.mount(threads.threadRefsAtom);
    const before = registry.get(threads.threadRefsAtom);
    registry.set(
      snapshotAtom(environmentId),
      applyShellStreamEvent(snapshot, {
        kind: "thread.updated",
        location: "active",
        sequence: 1,
        thread: { ...snapshot.threads[1]!, title: "Updated" },
      }),
    );
    expect(registry.get(threads.threadRefsAtom)).toBe(before);
    dispose();
    registry.dispose();
  });

  it("keeps navigation stable on hidden subagent updates and retains user forks", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const root = v2ThreadShell;
    const child = {
      ...root,
      id: ThreadId.make("child"),
      lineage: {
        ...root.lineage,
        parentThreadId: root.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const fork = {
      ...child,
      id: ThreadId.make("fork"),
      lineage: { ...child.lineage, relationshipToParent: "fork" as const },
    };
    const snapshot = { ...v2ShellSnapshot, threads: [root, child, fork] };
    registry.set(snapshotAtom(environmentId), snapshot);
    const dispose = registry.mount(threads.navigationThreadShellsAtom);
    const before = registry.get(threads.navigationThreadShellsAtom);
    expect(before.map((thread) => thread.id)).toEqual([root.id, fork.id]);
    registry.set(snapshotAtom(environmentId), {
      ...snapshot,
      threads: [root, { ...child, title: "Child streaming" }, fork],
    });
    expect(registry.get(threads.navigationThreadShellsAtom)).toBe(before);
    expect(registry.get(threads.threadShellsAtom)).toHaveLength(3);
    dispose();
    registry.dispose();
  });

  it("keeps a live subagent question inside the parent without flagging its thread", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const root = v2ThreadShell;
    const child = {
      ...root,
      id: ThreadId.make("child"),
      creationSource: "mcp" as const,
      status: "running" as const,
      activityRunStatus: "running" as const,
      lineage: {
        ...root.lineage,
        parentThreadId: root.id,
        relationshipToParent: "subagent" as const,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("question"),
        kind: "user_input" as const,
        createdAt: v2Now,
      },
    };
    const inputs = threads.childThreadInputsAtom({ environmentId, threadId: root.id });
    const dispose = registry.mount(inputs);
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [root, child] });
    expect(registry.get(inputs).map((thread) => thread.id)).toEqual([child.id]);
    expect(
      registry.get(threads.threadShellAtom({ environmentId, threadId: root.id }))
        ?.pendingSubagentRequest,
    ).toBeNull();
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, { ...child, status: "queued" as const }],
    });
    expect(registry.get(inputs).map((thread) => thread.id)).toEqual([child.id]);
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, { ...child, status: "completed" as const, activityRunStatus: null }],
    });
    expect(registry.get(inputs)).toEqual([]);
    const { activityRunStatus: _omitted, ...legacyChild } = child;
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, { ...legacyChild, status: "completed" as const }],
    });
    expect(registry.get(inputs)).toEqual([]);
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [root, child] });
    expect(registry.get(inputs).map((thread) => thread.id)).toEqual([child.id]);
    dispose();
    registry.dispose();
  });

  it("flags the parent while a live subagent waits on a secret card", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const root = v2ThreadShell;
    const child = {
      ...root,
      id: ThreadId.make("child"),
      creationSource: "mcp" as const,
      status: "running" as const,
      activityRunStatus: "running" as const,
      lineage: {
        ...root.lineage,
        parentThreadId: root.id,
        relationshipToParent: "subagent" as const,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("secret-card"),
        kind: "user_input" as const,
        createdAt: v2Now,
        blocking: true,
        userOnly: true,
      },
    };
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [root, child] });
    expect(
      registry.get(threads.threadShellAtom({ environmentId, threadId: root.id }))
        ?.pendingSubagentRequest,
    ).toBe("user_input");
    registry.dispose();
  });

  it("rolls a side chat's questions and approvals up to its parent row", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const root = v2ThreadShell;
    const sideChat = {
      ...root,
      id: ThreadId.make("side-chat"),
      status: "running" as const,
      activityRunStatus: "running" as const,
      latestRunId: RunId.make("side-chat-run"),
      lineage: {
        ...root.lineage,
        parentThreadId: root.id,
        relationshipToParent: "fork" as const,
        sideChat: true,
      },
    };
    const request = { id: RuntimeRequestId.make("ask"), createdAt: v2Now };
    const parentRef = { environmentId, threadId: root.id };
    const parent = threads.threadShellAtom(parentRef);
    const inputs = threads.childThreadInputsAtom(parentRef);
    const disposeParent = registry.mount(parent);
    const disposeInputs = registry.mount(inputs);
    const disposeNavigation = registry.mount(threads.navigationThreadShellsAtom);
    const withRequest = (
      kind: "user_input" | "command",
      options: { readonly blocking?: boolean } = {},
    ) =>
      registry.set(snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        threads: [
          root,
          {
            ...sideChat,
            pendingRuntimeRequest: {
              ...request,
              kind,
              ...(options.blocking === undefined ? {} : { blocking: options.blocking }),
            },
          },
        ],
      });

    withRequest("user_input");
    expect(registry.get(parent)?.pendingSubagentRequest).toBe("user_input");
    expect(childThreadInputsTitle(registry.get(inputs))).toBe("Side chat needs input");
    expect(registry.get(threads.navigationThreadShellsAtom).map((thread) => thread.id)).toEqual([
      root.id,
    ]);

    withRequest("user_input", { blocking: false });
    expect(registry.get(parent)?.pendingSubagentRequest).toBe("user_input");

    withRequest("command");
    expect(registry.get(parent)?.pendingSubagentRequest).toBe("approval");
    expect(childThreadInputsTitle(registry.get(inputs))).toBe("Side chat needs approval");

    const helper = {
      ...sideChat,
      id: ThreadId.make("side-chat-helper"),
      creationSource: "mcp" as const,
      lineage: {
        ...sideChat.lineage,
        parentThreadId: sideChat.id,
        relationshipToParent: "subagent" as const,
        sideChat: false,
      },
      pendingRuntimeRequest: { ...request, kind: "command" as const },
    };
    const sideChats = threads.sideChatsAtom(parentRef);
    const disposeSideChats = registry.mount(sideChats);
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, sideChat, helper],
    });
    expect(registry.get(parent)?.pendingSubagentRequest).toBe("approval");
    expect(
      registry.get(sideChats).map((thread) => [thread.id, thread.pendingSubagentRequest]),
    ).toEqual([[sideChat.id, "approval"]]);

    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [root, sideChat] });
    expect(registry.get(parent)?.pendingSubagentRequest).toBeNull();
    expect(registry.get(sideChats).map((thread) => thread.pendingSubagentRequest)).toEqual([null]);
    expect(registry.get(inputs)).toEqual([]);
    disposeSideChats();
    disposeNavigation();
    disposeInputs();
    disposeParent();
    registry.dispose();
  });

  it("brings a parent back from Working while a nested subagent waits for approval", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const child = {
      ...v2ThreadShell,
      id: ThreadId.make("review"),
      creationSource: "mcp" as const,
      status: "running" as const,
      activityRunStatus: "running" as const,
      lineage: {
        ...v2ThreadShell.lineage,
        parentThreadId: v2ThreadShell.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const grandchild = {
      ...child,
      id: ThreadId.make("review-helper"),
      lineage: { ...child.lineage, parentThreadId: child.id },
    };
    const root = {
      ...v2ThreadShell,
      latestRunId: RunId.make("root-run"),
      status: "completed" as const,
      pendingBackgroundTasks: [
        { taskId: "review", kind: "subagent" as const, childThreadId: child.id },
      ],
    };
    const approval = {
      id: RuntimeRequestId.make("cat-file"),
      kind: "command" as const,
      createdAt: v2Now,
    };
    const parent = threads.threadShellAtom({ environmentId, threadId: root.id });
    const inputs = threads.childThreadInputsAtom({ environmentId, threadId: root.id });
    const disposeParent = registry.mount(parent);
    const disposeInputs = registry.mount(inputs);
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, child, grandchild],
    });
    expect(isThreadWorking(registry.get(parent)!)).toBe(true);

    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, child, { ...grandchild, pendingRuntimeRequest: approval }],
    });
    expect(registry.get(parent)?.pendingSubagentRequest).toBe("approval");
    expect(isThreadWorking(registry.get(parent)!)).toBe(false);
    const asking = registry.get(inputs);
    expect(asking.map((thread) => thread.id)).toEqual([grandchild.id]);
    expect(childThreadInputsTitle(asking)).toBe("Subagent needs approval");

    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, child, grandchild],
    });
    expect(registry.get(parent)?.pendingSubagentRequest).toBeNull();
    expect(isThreadWorking(registry.get(parent)!)).toBe(true);
    disposeInputs();
    disposeParent();
    registry.dispose();
  });

  it("lists a task a linked environment runs for a listed thread under that thread", () => {
    const { registry, threads, snapshotAtom, catalogValueAtom } = makeHarness([
      environmentId,
      remoteEnvironmentId,
    ]);
    const parent = v2ThreadShell;
    const task = {
      ...v2ThreadShell,
      id: ThreadId.make("remote-task"),
      creationSource: "mcp" as const,
      status: "running" as const,
      activityRunStatus: "running" as const,
      delegatedFrom: { environmentId, threadId: parent.id, title: parent.title },
    };
    const helper = {
      ...task,
      id: ThreadId.make("remote-helper"),
      delegatedFrom: undefined,
      lineage: {
        ...task.lineage,
        parentThreadId: task.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const approval = {
      id: RuntimeRequestId.make("cat-file"),
      kind: "command" as const,
      createdAt: v2Now,
    };
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [parent] });
    registry.set(snapshotAtom(remoteEnvironmentId), {
      ...v2ShellSnapshot,
      threads: [task, helper],
    });
    const parentRef = { environmentId, threadId: parent.id };
    const inputs = threads.childThreadInputsAtom(parentRef);
    const disposeNavigation = registry.mount(threads.navigationThreadShellsAtom);
    const disposeParent = registry.mount(threads.threadShellAtom(parentRef));
    const disposeInputs = registry.mount(inputs);
    const listed = () =>
      registry
        .get(threads.navigationThreadShellsAtom)
        .map((thread) => `${thread.environmentId}/${thread.id}`);
    expect(listed()).toEqual([`${environmentId}/${parent.id}`]);

    // The helper the task started there asks for approval: the parent here hears of it.
    registry.set(snapshotAtom(remoteEnvironmentId), {
      ...v2ShellSnapshot,
      threads: [task, { ...helper, pendingRuntimeRequest: approval }],
    });
    expect(registry.get(threads.threadShellAtom(parentRef))?.pendingSubagentRequest).toBe(
      "approval",
    );
    expect(registry.get(inputs).map((thread) => `${thread.environmentId}/${thread.id}`)).toEqual([
      `${remoteEnvironmentId}/${helper.id}`,
    ]);

    registry.set(snapshotAtom(remoteEnvironmentId), {
      ...v2ShellSnapshot,
      threads: [
        task,
        { ...helper, pendingRuntimeRequest: { ...approval, kind: "user_input" as const } },
      ],
    });
    expect(registry.get(threads.threadShellAtom(parentRef))?.pendingSubagentRequest).toBeNull();
    expect(registry.get(inputs).map((thread) => thread.id)).toEqual([helper.id]);

    // A secret card needs the user, so it still reaches the parent here.
    registry.set(snapshotAtom(remoteEnvironmentId), {
      ...v2ShellSnapshot,
      threads: [
        task,
        {
          ...helper,
          pendingRuntimeRequest: { ...approval, kind: "user_input" as const, userOnly: true },
        },
      ],
    });
    expect(registry.get(threads.threadShellAtom(parentRef))?.pendingSubagentRequest).toBe(
      "user_input",
    );

    // A task whose parent is gone there is listed on its own, as is one whose
    // parent's environment is switched off.
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [] });
    expect(listed()).toEqual([`${remoteEnvironmentId}/${task.id}`]);
    // Archiving the parent here leaves the task there unarchived, so it is listed on its own.
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [{ ...parent, archivedAt: v2Now }],
    });
    expect(listed()).toEqual([`${remoteEnvironmentId}/${task.id}`]);
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [parent] });
    expect(listed()).toEqual([`${environmentId}/${parent.id}`]);
    const catalog = registry.get(catalogValueAtom);
    const entries = new Map(catalog.entries);
    entries.set(environmentId, { ...entries.get(environmentId)!, enabled: false });
    registry.set(catalogValueAtom, { ...catalog, entries });
    expect(listed()).toEqual([`${remoteEnvironmentId}/${task.id}`]);
    disposeInputs();
    disposeParent();
    disposeNavigation();
    registry.dispose();
  });

  it("brings an approval up a chain of tasks across three environments to its root", () => {
    const thirdEnvironmentId = EnvironmentId.make("third-environment-v2");
    const { registry, threads, snapshotAtom } = makeHarness([
      environmentId,
      remoteEnvironmentId,
      thirdEnvironmentId,
    ]);
    const root = v2ThreadShell;
    const running = {
      creationSource: "mcp" as const,
      status: "running" as const,
      activityRunStatus: "running" as const,
    };
    const task = {
      ...v2ThreadShell,
      ...running,
      id: ThreadId.make("remote-task"),
      delegatedFrom: { environmentId, threadId: root.id, title: root.title },
    };
    const nestedTask = {
      ...v2ThreadShell,
      ...running,
      id: ThreadId.make("third-task"),
      delegatedFrom: { environmentId: remoteEnvironmentId, threadId: task.id, title: task.title },
    };
    // A task the middle one delegates back to the root's own environment.
    const returningTask = {
      ...nestedTask,
      id: ThreadId.make("returning-task"),
    };
    const approval = {
      id: RuntimeRequestId.make("cat-file"),
      kind: "command" as const,
      createdAt: v2Now,
    };
    registry.set(snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: [root] });
    registry.set(snapshotAtom(remoteEnvironmentId), { ...v2ShellSnapshot, threads: [task] });
    registry.set(snapshotAtom(thirdEnvironmentId), {
      ...v2ShellSnapshot,
      threads: [{ ...nestedTask, pendingRuntimeRequest: approval }],
    });
    const rootRef = { environmentId, threadId: root.id };
    const taskRef = { environmentId: remoteEnvironmentId, threadId: task.id };
    const disposeRoot = registry.mount(threads.threadShellAtom(rootRef));
    const disposeTask = registry.mount(threads.threadShellAtom(taskRef));
    expect(registry.get(threads.threadShellAtom(taskRef))?.pendingSubagentRequest).toBe("approval");
    expect(registry.get(threads.threadShellAtom(rootRef))?.pendingSubagentRequest).toBe("approval");

    // Once it is answered, neither stays flagged.
    registry.set(snapshotAtom(thirdEnvironmentId), {
      ...v2ShellSnapshot,
      threads: [nestedTask],
    });
    expect(registry.get(threads.threadShellAtom(rootRef))?.pendingSubagentRequest).toBeNull();

    // Environments that delegate to each other still settle on the root's flag.
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, { ...returningTask, pendingRuntimeRequest: approval }],
    });
    expect(registry.get(threads.threadShellAtom(rootRef))?.pendingSubagentRequest).toBe("approval");
    disposeTask();
    disposeRoot();
    registry.dispose();
  });

  it.each([
    { reason: "switched-off", state: { enabled: false } },
    {
      reason: "unsupported",
      state: { enabled: true, unsupportedReason: "Use a compatible client." },
    },
  ])("leaves $reason environments out of navigation until restored", ({ state }) => {
    const { registry, threads, catalogValueAtom } = makeHarness([
      environmentId,
      remoteEnvironmentId,
    ]);
    const dispose = registry.mount(threads.navigationThreadShellsAtom);
    const environmentsOf = () =>
      new Set(registry.get(threads.navigationThreadShellsAtom).map((t) => t.environmentId));
    expect(environmentsOf()).toEqual(new Set([environmentId, remoteEnvironmentId]));

    const setRemotePaused = (paused: boolean) => {
      const catalog = registry.get(catalogValueAtom);
      const entries = new Map(catalog.entries);
      entries.set(remoteEnvironmentId, {
        ...entries.get(remoteEnvironmentId)!,
        ...(paused ? state : { enabled: true, unsupportedReason: undefined }),
      });
      registry.set(catalogValueAtom, { ...catalog, entries });
    };
    setRemotePaused(true);
    expect(environmentsOf()).toEqual(new Set([environmentId]));
    setRemotePaused(false);
    expect(environmentsOf()).toEqual(new Set([environmentId, remoteEnvironmentId]));
    dispose();
    registry.dispose();
  });

  it("preserves project memberships on updates and keeps the same thread separate per environment", () => {
    const harness = makeHarness([environmentId, remoteEnvironmentId]);
    const otherThread = {
      ...v2ThreadShell,
      id: ThreadId.make("other-thread"),
      projectId: otherProjectId,
    };
    const snapshot = { ...v2ShellSnapshot, threads: [v2ThreadShell, otherThread] };
    harness.registry.set(harness.snapshotAtom(environmentId), snapshot);
    const membershipAtom = harness.threads.environmentThreadRefsByProjectAtom(environmentId);
    const listAtom = harness.threads.threadShellsForProjectRefsAtom([
      { environmentId: remoteEnvironmentId, projectId: v2ThreadShell.projectId },
      { environmentId, projectId: v2ThreadShell.projectId },
    ]);
    const disposeList = harness.registry.mount(listAtom);
    try {
      const membership = harness.registry.get(membershipAtom);
      const before = harness.registry.get(listAtom);
      expect(before).toHaveLength(2);
      expect(before[0]).not.toBe(before[1]);
      expect(before.map((thread) => thread.environmentId)).toEqual([
        remoteEnvironmentId,
        environmentId,
      ]);

      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...snapshot,
        threads: [v2ThreadShell, { ...otherThread, title: "Changed elsewhere" }],
      });
      expect(harness.registry.get(membershipAtom)).toBe(membership);
      expect(harness.registry.get(listAtom)).toBe(before);

      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...snapshot,
        threads: [{ ...v2ThreadShell, projectId: otherProjectId }, otherThread],
      });
      expect(harness.registry.get(listAtom)).toEqual([before[0]]);
      harness.registry.set(harness.snapshotAtom(remoteEnvironmentId), {
        ...v2ShellSnapshot,
        threads: [],
      });
      expect(harness.registry.get(listAtom)).toEqual([]);
    } finally {
      disposeList();
      harness.registry.dispose();
    }
  });

  it("keeps the quiet shell through streaming ticks and follows every change once the run stops", () => {
    const harness = makeHarness();
    const runId = RunId.make("streaming-run");
    const running: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      itemCount: 1,
      visibleItemCount: 1,
    };
    const setThread = (thread: OrchestrationV2ThreadShell, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads: [thread],
      });
    const at = (seconds: number) => DateTime.add(v2Now, { seconds });
    setThread(running, 1);
    const ref = { environmentId, threadId: v2ThreadShell.id };
    const quietAtom = harness.threads.quietThreadShellAtom(ref);
    const dispose = harness.registry.mount(quietAtom);
    try {
      const first = harness.registry.get(quietAtom);
      setThread({ ...running, updatedAt: at(1), itemCount: 4, visibleItemCount: 3 }, 2);
      expect(harness.registry.get(quietAtom)).toBe(first);
      expect(harness.registry.get(harness.threads.threadShellAtom(ref))?.itemCount).toBe(4);

      setThread({ ...running, updatedAt: at(2), itemCount: 5, title: "Renamed" }, 3);
      const renamed = harness.registry.get(quietAtom);
      expect(renamed?.title).toBe("Renamed");

      const stopped: OrchestrationV2ThreadShell = {
        ...running,
        activeRunId: null,
        status: "completed",
      };
      setThread({ ...stopped, title: "Renamed", updatedAt: at(3) }, 4);
      const completed = harness.registry.get(quietAtom);
      expect(completed).not.toBe(renamed);
      setThread({ ...stopped, title: "Renamed", updatedAt: at(4) }, 5);
      expect(harness.registry.get(quietAtom)?.updatedAt).toBe(DateTime.formatIso(at(4)));
      expect(harness.registry.get(quietAtom)).not.toBe(completed);
    } finally {
      dispose();
      harness.registry.dispose();
    }
  });

  it("keeps the quiet shell list through streaming ticks", () => {
    const harness = makeHarness();
    const runId = RunId.make("streaming-list-run");
    const running: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      itemCount: 1,
      visibleItemCount: 1,
    };
    const setThread = (thread: OrchestrationV2ThreadShell, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads: [thread],
      });
    setThread(running, 1);
    const listAtom = harness.threads.quietThreadShellsAtom;
    const dispose = harness.registry.mount(listAtom);
    try {
      const first = harness.registry.get(listAtom);
      expect(first).toHaveLength(1);
      setThread({ ...running, updatedAt: DateTime.add(v2Now, { seconds: 1 }), itemCount: 4 }, 2);
      expect(harness.registry.get(listAtom)).toBe(first);

      setThread({ ...running, title: "Renamed" }, 3);
      expect(harness.registry.get(listAtom)).not.toBe(first);
      expect(harness.registry.get(listAtom)[0]?.title).toBe("Renamed");
    } finally {
      dispose();
      harness.registry.dispose();
    }
  });

  it("escalates unmuted active managed worker approvals and questions to the orchestrator", () => {
    const harness = makeHarness();
    const orchId = ThreadId.make("thread-orch");
    const workerApprovalId = ThreadId.make("thread-worker-approval");
    const workerInputId = ThreadId.make("thread-worker-input");
    const workerMutedId = ThreadId.make("thread-worker-muted");
    const workerArchivedId = ThreadId.make("thread-worker-archived");
    const orch: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: orchId,
      role: "orchestrator",
      lineage: { rootThreadId: orchId, parentThreadId: null, relationshipToParent: null },
    };
    const makeWorker = (
      id: ThreadId,
      overrides: Partial<OrchestrationV2ThreadShell>,
    ): OrchestrationV2ThreadShell => ({
      ...v2ThreadShell,
      id,
      role: "worker",
      managedByThreadId: orchId,
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
      ...overrides,
    });
    harness.registry.set(harness.snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      snapshotSequence: 1,
      threads: [
        orch,
        makeWorker(workerApprovalId, {
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("req-approval"),
            kind: "command",
            createdAt: v2Now,
          },
        }),
        makeWorker(workerInputId, {
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("req-input"),
            kind: "user_input",
            createdAt: v2Now,
          },
        }),
        makeWorker(workerMutedId, {
          orchestratorMuted: true,
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("req-muted"),
            kind: "user_input",
            createdAt: v2Now,
          },
        }),
        makeWorker(workerArchivedId, {
          archivedAt: v2Now,
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("req-archived"),
            kind: "command",
            createdAt: v2Now,
          },
        }),
      ],
    });

    const inputsAtom = harness.threads.childThreadInputsAtom({ environmentId, threadId: orchId });
    const dispose = harness.registry.mount(inputsAtom);
    try {
      const children = harness.registry.get(inputsAtom);
      expect(children.map((thread) => thread.id)).toEqual([workerApprovalId, workerInputId]);
      expect(childThreadInputsTitle([children[0]!])).toBe("Worker needs approval");
      expect(childThreadInputsTitle([children[1]!])).toBe("Worker needs input");
      expect(childThreadInputsTitle(children)).toBe("2 workers need you");
    } finally {
      dispose();
      harness.registry.dispose();
    }
  });

  it("preserves managedWorkersAtom identity across streaming-only ticks and updates on visible worker changes", () => {
    const harness = makeHarness();
    const orchId = ThreadId.make("thread-orch");
    const otherOrchId = ThreadId.make("thread-orch-2");
    const workerId = ThreadId.make("thread-worker-1");
    const archivedWorkerId = ThreadId.make("thread-worker-archived");
    const deletedWorkerId = ThreadId.make("thread-worker-deleted");
    const unrelatedId = ThreadId.make("thread-unrelated");
    const runId = RunId.make("worker-run");
    const at = (seconds: number) => DateTime.add(v2Now, { seconds });

    const orch: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: orchId,
      role: "orchestrator",
      lineage: { rootThreadId: orchId, parentThreadId: null, relationshipToParent: null },
    };
    const worker: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: workerId,
      title: "Worker 1",
      role: "worker",
      managedByThreadId: orchId,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      branch: "feat/worker-1",
      itemCount: 1,
      visibleItemCount: 1,
      lineage: { rootThreadId: workerId, parentThreadId: null, relationshipToParent: null },
    };
    const archivedWorker: OrchestrationV2ThreadShell = {
      ...worker,
      id: archivedWorkerId,
      archivedAt: v2Now,
    };
    const deletedWorker: OrchestrationV2ThreadShell = {
      ...worker,
      id: deletedWorkerId,
      deletedAt: v2Now,
    };
    const unrelated: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: unrelatedId,
      latestRunId: RunId.make("unrelated-run"),
      activeRunId: RunId.make("unrelated-run"),
      status: "running",
      lineage: { rootThreadId: unrelatedId, parentThreadId: null, relationshipToParent: null },
    };

    const setThreads = (threads: ReadonlyArray<OrchestrationV2ThreadShell>, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads,
      });

    setThreads([orch, worker, archivedWorker, deletedWorker, unrelated], 1);
    const workersAtom = harness.threads.managedWorkersAtom({ environmentId, threadId: orchId });
    const otherWorkersAtom = harness.threads.managedWorkersAtom({
      environmentId,
      threadId: otherOrchId,
    });
    const emptyNullAtom = harness.threads.managedWorkersAtom(null);
    const emptyUndefinedAtom = harness.threads.managedWorkersAtom(undefined);
    const disposeWorkers = harness.registry.mount(workersAtom);
    const disposeOther = harness.registry.mount(otherWorkersAtom);
    let notifications = 0;
    const unsubscribe = harness.registry.subscribe(workersAtom, () => {
      notifications += 1;
    });
    try {
      expect(harness.registry.get(emptyNullAtom)).toEqual([]);
      expect(harness.registry.get(emptyUndefinedAtom)).toBe(harness.registry.get(emptyNullAtom));
      expect(harness.registry.get(otherWorkersAtom)).toEqual([]);

      const initial = harness.registry.get(workersAtom);
      expect(initial.map((thread) => thread.id)).toEqual([workerId]);
      notifications = 0;

      // Streaming-only tick on an unrelated running thread keeps exact array reference.
      setThreads(
        [
          orch,
          worker,
          archivedWorker,
          deletedWorker,
          { ...unrelated, updatedAt: at(1), itemCount: 5, visibleItemCount: 4 },
        ],
        2,
      );
      expect(harness.registry.get(workersAtom)).toBe(initial);
      expect(notifications).toBe(0);

      // Streaming-only tick on the running worker itself keeps exact array reference.
      const streamedWorker: OrchestrationV2ThreadShell = {
        ...worker,
        updatedAt: at(2),
        itemCount: 8,
        visibleItemCount: 6,
      };
      setThreads([orch, streamedWorker, archivedWorker, deletedWorker, unrelated], 3);
      expect(harness.registry.get(workersAtom)).toBe(initial);
      expect(notifications).toBe(0);

      // Worker title change emits a new array.
      const renamedWorker: OrchestrationV2ThreadShell = { ...streamedWorker, title: "Worker 1A" };
      setThreads([orch, renamedWorker, unrelated], 4);
      const afterRename = harness.registry.get(workersAtom);
      expect(afterRename).not.toBe(initial);
      expect(afterRename[0]?.title).toBe("Worker 1A");

      // Worker branch change emits a new array.
      const rebranchedWorker: OrchestrationV2ThreadShell = {
        ...renamedWorker,
        branch: "feat/worker-1-v2",
      };
      setThreads([orch, rebranchedWorker, unrelated], 5);
      const afterBranch = harness.registry.get(workersAtom);
      expect(afterBranch).not.toBe(afterRename);
      expect(afterBranch[0]?.branch).toBe("feat/worker-1-v2");

      // Worker mute change emits a new array.
      const mutedWorker: OrchestrationV2ThreadShell = {
        ...rebranchedWorker,
        orchestratorMuted: true,
      };
      setThreads([orch, mutedWorker, unrelated], 6);
      const afterMute = harness.registry.get(workersAtom);
      expect(afterMute).not.toBe(afterBranch);
      expect(afterMute[0]?.orchestratorMuted).toBe(true);

      // Worker status change emits a new array.
      const failedWorker: OrchestrationV2ThreadShell = {
        ...mutedWorker,
        activeRunId: null,
        status: "failed",
      };
      setThreads([orch, failedWorker, unrelated], 7);
      const afterFailed = harness.registry.get(workersAtom);
      expect(afterFailed).not.toBe(afterMute);
      expect(afterFailed[0]?.latestRun?.status).toBe("failed");
      expect(afterFailed[0]?.source.status).toBe("failed");
    } finally {
      unsubscribe();
      disposeOther();
      disposeWorkers();
      harness.registry.dispose();
    }
  });

  it("performs zero childThreadInputsAtomFamily rebuilds on streaming-only ticks while a worker awaits user_input", () => {
    const harness = makeHarness();
    const orchId = ThreadId.make("thread-orch");
    const waitingWorkerId = ThreadId.make("thread-worker-waiting");
    const runningThreadId = ThreadId.make("thread-streaming");
    const paneTwoId = ThreadId.make("thread-pane-2");
    const paneThreeId = ThreadId.make("thread-pane-3");
    const runId = RunId.make("streaming-run");
    const at = (seconds: number) => DateTime.add(v2Now, { seconds });

    const orch: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: orchId,
      role: "orchestrator",
      lineage: { rootThreadId: orchId, parentThreadId: null, relationshipToParent: null },
    };
    const waitingWorker: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: waitingWorkerId,
      title: "Waiting worker",
      role: "worker",
      managedByThreadId: orchId,
      latestRunId: runId,
      activeRunId: runId,
      status: "waiting",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-worker-input"),
        kind: "user_input",
        createdAt: v2Now,
      },
      lineage: { rootThreadId: waitingWorkerId, parentThreadId: null, relationshipToParent: null },
    };
    const runningThread: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: runningThreadId,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      itemCount: 1,
      visibleItemCount: 1,
      lineage: { rootThreadId: runningThreadId, parentThreadId: null, relationshipToParent: null },
    };
    let parentIdReads = 0;
    const instrumentedSubagent: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: ThreadId.make("thread-subagent-idle"),
      creationSource: "mcp",
      lineage: {
        rootThreadId: runningThreadId,
        relationshipToParent: "subagent",
        get parentThreadId() {
          parentIdReads += 1;
          return runningThreadId;
        },
      },
    };

    const setThreads = (threads: ReadonlyArray<OrchestrationV2ThreadShell>, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads,
      });

    setThreads([orch, waitingWorker, runningThread, instrumentedSubagent], 1);

    const orchInputs = harness.threads.childThreadInputsAtom({ environmentId, threadId: orchId });
    const paneTwoInputs = harness.threads.childThreadInputsAtom({
      environmentId,
      threadId: paneTwoId,
    });
    const paneThreeInputs = harness.threads.childThreadInputsAtom({
      environmentId,
      threadId: paneThreeId,
    });

    const disposeOrch = harness.registry.mount(orchInputs);
    const disposeTwo = harness.registry.mount(paneTwoInputs);
    const disposeThree = harness.registry.mount(paneThreeInputs);

    let orchRebuilds = 0;
    let paneTwoRebuilds = 0;
    let paneThreeRebuilds = 0;
    const unsubOrch = harness.registry.subscribe(orchInputs, () => {
      orchRebuilds += 1;
    });
    const unsubTwo = harness.registry.subscribe(paneTwoInputs, () => {
      paneTwoRebuilds += 1;
    });
    const unsubThree = harness.registry.subscribe(paneThreeInputs, () => {
      paneThreeRebuilds += 1;
    });

    try {
      const initialOrch = harness.registry.get(orchInputs);
      const initialTwo = harness.registry.get(paneTwoInputs);
      const initialThree = harness.registry.get(paneThreeInputs);
      expect(initialOrch.map((thread) => thread.id)).toEqual([waitingWorkerId]);
      expect(initialTwo).toEqual([]);
      expect(initialThree).toEqual([]);

      orchRebuilds = 0;
      paneTwoRebuilds = 0;
      paneThreeRebuilds = 0;
      parentIdReads = 0;

      // Streaming-only ticks on an unrelated running thread and on the waiting worker itself.
      setThreads(
        [
          orch,
          waitingWorker,
          { ...runningThread, updatedAt: at(1), itemCount: 5, visibleItemCount: 3 },
          instrumentedSubagent,
        ],
        2,
      );
      setThreads(
        [
          orch,
          { ...waitingWorker, updatedAt: at(2), itemCount: 4, visibleItemCount: 2 },
          { ...runningThread, updatedAt: at(2), itemCount: 9, visibleItemCount: 6 },
          instrumentedSubagent,
        ],
        3,
      );

      expect(harness.registry.get(orchInputs)).toBe(initialOrch);
      expect(harness.registry.get(paneTwoInputs)).toBe(initialTwo);
      expect(harness.registry.get(paneThreeInputs)).toBe(initialThree);
      expect(orchRebuilds).toBe(0);
      expect(paneTwoRebuilds).toBe(0);
      expect(paneThreeRebuilds).toBe(0);
      // Constant per-env reads per tick (localSubagentRequestsAtom + shared child index = 2/tick),
      // independent of the 3 mounted panes (previously (1 + 3) * 2 = 8 reads).
      expect(parentIdReads).toBe(4);

      // Actual title update propagates immediately to the orchestrator pane only.
      setThreads(
        [
          orch,
          { ...waitingWorker, title: "Waiting worker renamed" },
          runningThread,
          instrumentedSubagent,
        ],
        4,
      );
      const renamedOrch = harness.registry.get(orchInputs);
      expect(renamedOrch).not.toBe(initialOrch);
      expect(renamedOrch[0]?.title).toBe("Waiting worker renamed");
      expect(orchRebuilds).toBe(1);
      expect(paneTwoRebuilds).toBe(0);
      expect(paneThreeRebuilds).toBe(0);
    } finally {
      unsubThree();
      unsubTwo();
      unsubOrch();
      disposeThree();
      disposeTwo();
      disposeOrch();
      harness.registry.dispose();
    }
  });
});

describe("resolveListedAncestorThreadRef", () => {
  type Thread = Parameters<typeof resolveListedAncestorThreadRef>[1][number];
  const otherEnvironmentId = EnvironmentId.make("environment-other");
  const ref = (environment: EnvironmentId, threadId: ThreadId) => ({
    environmentId: environment,
    threadId,
  });
  const listed = (
    id: string,
    environment = environmentId,
    overrides?: Partial<Thread>,
  ): Thread => ({
    id: ThreadId.make(id),
    environmentId: environment,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    archivedAt: null,
    delegatedFrom: null,
    ...overrides,
  });
  const subagentOf = (id: string, parentId: ThreadId, environment = environmentId) =>
    listed(id, environment, {
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
    });
  const rowOf = (threadId: ThreadId, environment: EnvironmentId, threads: readonly Thread[]) =>
    resolveListedAncestorThreadRef(ref(environment, threadId), threads);

  it("maps an open subagent to its nearest listed ancestor", () => {
    const root = listed("thread-root");
    const fork = listed("thread-fork", environmentId, {
      lineage: { rootThreadId: root.id, parentThreadId: root.id, relationshipToParent: "fork" },
    });
    const child = subagentOf("thread-child", root.id);
    const grandchild = subagentOf("thread-grandchild", child.id);
    const forkChild = subagentOf("thread-fork-child", fork.id);
    const orphan = subagentOf("thread-orphan", ThreadId.make("thread-missing"));
    const elsewhere = subagentOf("thread-elsewhere", root.id, otherEnvironmentId);
    const threads = [root, fork, child, grandchild, forkChild, orphan, elsewhere];

    expect(rowOf(child.id, environmentId, threads)).toEqual(ref(environmentId, root.id));
    expect(rowOf(grandchild.id, environmentId, threads)).toEqual(ref(environmentId, root.id));
    expect(rowOf(forkChild.id, environmentId, threads)).toEqual(ref(environmentId, fork.id));
    expect(rowOf(elsewhere.id, otherEnvironmentId, threads)).toEqual(
      ref(otherEnvironmentId, elsewhere.id),
    );
    expect(rowOf(orphan.id, environmentId, threads)).toEqual(ref(environmentId, orphan.id));
    const loopA = subagentOf("thread-loop-a", ThreadId.make("thread-loop-b"));
    const loopB = subagentOf("thread-loop-b", loopA.id);
    expect(rowOf(loopA.id, environmentId, [loopA, loopB])).toEqual(ref(environmentId, loopA.id));
  });

  it("maps an open task a linked environment delegated to its listed parent", () => {
    const parent = listed("thread-parent", remoteEnvironmentId);
    const task = listed("thread-task", environmentId, {
      delegatedFrom: { environmentId: remoteEnvironmentId, threadId: parent.id, title: "Parent" },
    });

    expect(rowOf(task.id, environmentId, [parent, task])).toEqual(
      ref(remoteEnvironmentId, parent.id),
    );
  });
});
