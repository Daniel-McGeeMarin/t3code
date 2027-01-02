// oxlint-disable t3code/no-mock-soup-in-tests -- The native HUD is exercised with the existing DOM test harness.
import { RegistryContext } from "@effect/atom-react";
import type { FleetMessAlert } from "@t3tools/client-runtime/state/factory-board";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useImperativeHandle, useLayoutEffect, type ReactNode, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Native, messes, navigate, openChat, scrollTo, servers, tasks } = vi.hoisted(() => ({
  Native: ({
    children,
    onPress,
    onLayout,
    accessibilityState,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    onLayout?: (event: { nativeEvent: { layout: { y: number } } }) => void;
    accessibilityState?: { selected?: boolean };
  }) => {
    // Every view reports itself 100 points below the top of its parent.
    useLayoutEffect(() => {
      onLayout?.({ nativeEvent: { layout: { y: 100 } } });
    });
    return onPress ? (
      <button data-selected={accessibilityState?.selected} onClick={onPress}>
        {children}
      </button>
    ) : (
      <div>{children}</div>
    );
  },
  messes: { current: [] as readonly unknown[] },
  navigate: vi.fn(),
  openChat: vi.fn(),
  scrollTo: vi.fn(),
  servers: { current: [] as readonly unknown[] },
  tasks: { current: new Map<string, unknown>() },
}));

vi.mock("react-native", () => ({
  Pressable: Native,
  ScrollView: ({ children, ref }: { children?: ReactNode; ref?: Ref<unknown> }) => {
    useImperativeHandle(ref, () => ({ scrollTo }));
    return <div>{children}</div>;
  },
  View: Native,
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate }) }));
vi.mock("@t3tools/client-runtime/state/factory-board", async (original) => ({
  ...(await original<object>()),
  fleetMessReports: () => messes.current,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: () => null }));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("../../state/focus", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return { focusEnvironment: { servers: Atom.make(() => servers.current) } };
});
vi.mock("../../state/presentation", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return { environmentIdentitiesAtom: Atom.make([]) };
});
vi.mock("../../state/threadPrefetch", () => ({
  useWarmLineupThreads: () => undefined,
  warmWarRoom: () => undefined,
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threads", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentThreadShells: { ringsAtom: Atom.make(new Map()) },
    threadEnvironment: {},
  };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./FactoryTurns", () => ({ TurnProgress: () => null }));
vi.mock("./useFactoryAction", () => ({
  useFactoryAction: () => ({ busy: false, readOnly: false, submit: vi.fn() }),
}));
vi.mock("./useFactoryManager", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    factoryTasksAtom: Atom.make(() => ({ byId: tasks.current, byThread: new Map() })),
  };
});
vi.mock("./use-visible-second-clock", () => ({
  useVisibleSecondClock: () => Date.parse("2026-12-20T12:14:00.000Z"),
}));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThread: () => openChat }));

import { FactoryHud } from "./FactoryHud";

const alert = (id: string, kind: FleetMessAlert["kind"], threadId: string | null = null) =>
  ({
    environmentId: "factory",
    kind,
    summary: `${id} summary`,
    blastRadius: null,
    task: {
      id,
      title: `Task ${id}`,
      activeAgent: threadId ? { threadId } : null,
      turns: [],
    },
  }) as unknown as FleetMessAlert;

const server = (board: object) => ({ environmentId: "factory", status: "live", board });

const chat = (taskId: string, threadId: string | null, patch: object = {}) => ({
  taskId,
  title: `Chat ${taskId}`,
  state: "running",
  active: true,
  ...(threadId ? { threadId } : {}),
  ...patch,
});

const customer = (name: string, status: string) => ({ customer: name, status, alertCount: 1 });

const incident = (id: string, commanderThread: string | null, patch: object = {}) => ({
  id,
  title: `Outage ${id}`,
  incidentKey: `key-${id}`,
  status: "stalled",
  startedAt: "2026-12-20T12:00:00.000Z",
  recoveredAt: null,
  downtimeSeconds: 0,
  alarmState: "none",
  ringAt: null,
  emergencyDismissedAt: null,
  alertCount: 3,
  affectedCustomers: [],
  coordination: {
    commander: chat(id, commanderThread),
    supporting: [],
    fixes: [],
    activeFixTaskId: null,
  },
  ...patch,
});

const incidentServer = (...incidents: readonly object[]) =>
  server({ incidentFeed: { serverTime: "2026-12-20T12:14:00.000Z", incidents } });

/** The same server, naming a chat the feed or the emergency task does not carry yet. */
const withLink = (fleet: ReturnType<typeof server>, nodeId: string, threadId: string) =>
  server({ ...fleet.board, taskLinks: [{ nodeId, threadId }] });

const emergency = (threadId: string | null, patch: object = {}) => ({
  id: "fire",
  title: "Queue stalled",
  state: "running",
  isEmergency: true,
  emergencyDismissedAt: null,
  alarmState: "none",
  alarmFireAt: null,
  activeAgent: threadId ? { threadId } : null,
  turns: [],
  ...patch,
});

const boardServer = (lists: object) =>
  server({
    board: {
      emergencies: [],
      needsYou: [],
      running: [],
      sleeping: [],
      waitingRelease: [],
      ready: [],
      turnsWarnings: [],
      founderOverrides: [],
      ...lists,
    },
  });

const emergencyServer = (threadId: string | null) =>
  boardServer({ emergencies: [emergency(threadId)] });

let container: HTMLElement;
let unmount: () => void;

function render(
  alerts: readonly FleetMessAlert[],
  fleet: readonly object[] = [],
  openThreadId: string | null = null,
) {
  servers.current = fleet;
  messes.current = alerts;
  const root = createRoot(container);
  // A registry of its own, so no render reads the boards an earlier one cached.
  const registry = AtomRegistry.make();
  unmount = () => act(() => root.unmount());
  const open = (threadId: string | null) =>
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <FactoryHud activeThreadKey={threadId && `factory:${threadId}`} />
        </RegistryContext>,
      ),
    );
  open(openThreadId);
  return open;
}
/** What the HUD marks as the open chat. */
const selected = () =>
  [...container.querySelectorAll('[data-selected="true"]')].map(({ textContent }) => textContent);
const press = (text: string) =>
  act(async () =>
    [...container.querySelectorAll("button")]
      .find((candidate) => candidate.textContent?.includes(text))!
      .click(),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  navigate.mockReset();
  openChat.mockReset();
  scrollTo.mockReset();
  tasks.current = new Map();
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

it("opens a lone mess in its chat, or in Factory before it has one", async () => {
  render([]);
  expect(container.innerHTML).toBe("");
  unmount();

  render([alert("a", "mess_report", "thread-a")]);
  expect(container.textContent).toBe("Task a · Mess Reporta summary");
  await press("Mess Report");
  expect(openChat).toHaveBeenCalledWith({ environmentId: "factory", threadId: "thread-a" });
  unmount();

  render([alert("b", "release_paused")]);
  await press("Release Paused");
  expect(navigate).toHaveBeenCalledWith("TaskGraph", {
    environmentId: "factory",
    nodeId: "b",
    explicit: true,
  });
});

it("folds several alerts into one row that names what they share", async () => {
  render([alert("a", "mess_report"), alert("b", "mess_report")]);
  expect(container.textContent).toBe("2 Mess Reports");
  unmount();

  render([alert("a", "mess_report"), alert("b", "release_paused", "thread-b")]);
  expect(container.textContent).toBe("2 Factory Alerts");
  await press("2 Factory Alerts");
  await press("Task b · Release Paused");
  expect(openChat).toHaveBeenCalledWith({ environmentId: "factory", threadId: "thread-b" });
  expect(container.textContent).toBe("2 Factory Alerts");
});

it("shows a lone outage in full, each part one tap from its own destination", async () => {
  const fix = chat("fix", "thread-fix", {
    title: "Restart the dispatcher",
    stage: "deploying",
    delivery: { prNumber: 481 },
    audit: null,
  });
  render(
    [],
    [
      incidentServer(
        incident("a", "thread-lead", {
          affectedCustomers: [
            customer("Org Gamma", "green"),
            customer("Org Beta", "recovering"),
            customer("Org Alpha", "stalled"),
          ],
          coordination: {
            commander: chat("a", "thread-lead"),
            supporting: [],
            fixes: [fix],
            activeFixTaskId: "fix",
          },
        }),
      ),
    ],
  );
  expect(container.textContent).toContain("Hotfixing");
  expect(container.textContent).toContain("Org Alpha, Org Beta +1");
  expect(container.textContent).not.toContain("3 customers");

  await press("Outage a");
  expect(openChat).toHaveBeenLastCalledWith({ environmentId: "factory", threadId: "thread-lead" });
  await press("Active Fix · Deploying #481");
  expect(openChat).toHaveBeenLastCalledWith({ environmentId: "factory", threadId: "thread-fix" });
  expect(navigate).not.toHaveBeenCalled();

  await press("War Room");
  expect(navigate).toHaveBeenCalledWith("CustomerWatch", { incidentId: "a" });
  expect(openChat).toHaveBeenCalledTimes(2);
});

it("folds several outages, and opens the War Room for one with no lead chat yet", async () => {
  render([], [incidentServer(incident("a", "thread-a"), incident("b", null))]);
  expect(container.textContent).toBe("2 EmergenciesActive Fire");
  await press("2 Emergencies");
  await press("Outage b");
  expect(navigate).toHaveBeenCalledWith("CustomerWatch", { incidentId: "b" });
  expect(openChat).not.toHaveBeenCalled();
});

it("opens a task emergency in its chat, or in the War Room before it has one", async () => {
  render([], [emergencyServer("thread-fire")]);
  await press("Queue stalled");
  expect(openChat).toHaveBeenCalledWith({ environmentId: "factory", threadId: "thread-fire" });
  expect(navigate).not.toHaveBeenCalled();
  unmount();

  render([], [emergencyServer(null)]);
  await press("Queue stalled");
  expect(navigate).toHaveBeenCalledWith("CustomerWatch", { incidentId: "fire" });
  expect(openChat).toHaveBeenCalledOnce();
});

it("keeps the stage and pull request of a fix its own lead is shipping", async () => {
  const fix = chat("a", "thread-lead", {
    stage: "deploying",
    delivery: { prNumber: 481 },
    audit: chat("a", "thread-audit", { title: "Check the restart" }),
  });
  render(
    [],
    [
      incidentServer(
        incident("a", "thread-lead", {
          coordination: {
            commander: chat("a", "thread-lead"),
            supporting: [],
            fixes: [fix],
            activeFixTaskId: "a",
          },
        }),
      ),
    ],
  );
  expect(container.textContent).toContain("Hotfix · Deploying #481");
  await press("Check the restart");
  expect(openChat).toHaveBeenLastCalledWith({ environmentId: "factory", threadId: "thread-audit" });
});

it("finds a chat through its task link before the feed or the task names one", async () => {
  render([], [withLink(incidentServer(incident("a", null)), "a", "thread-linked")]);
  await press("Outage a");
  expect(openChat).toHaveBeenLastCalledWith({
    environmentId: "factory",
    threadId: "thread-linked",
  });
  unmount();

  render([], [withLink(emergencyServer(null), "fire", "thread-fire")]);
  await press("Queue stalled");
  expect(openChat).toHaveBeenLastCalledWith({ environmentId: "factory", threadId: "thread-fire" });
  expect(navigate).not.toHaveBeenCalled();
});

/** One outage with a lead, a fix and a folded fire, each in its own chat. */
const staffed = (patch: object = {}) =>
  incident("a", "thread-lead", {
    title: "Production incident: Queue pickup stalled (queue_pickup_stalled)",
    coordination: {
      commander: chat("a", "thread-lead"),
      supporting: [chat("related", "thread-related", { title: "[SEV1] Runner pool slow" })],
      fixes: [
        chat("fix", "thread-fix", {
          title: "Restart the dispatcher",
          stage: "deploying",
          audit: null,
        }),
      ],
      activeFixTaskId: "fix",
    },
    ...patch,
  });

it("marks the one agent whose chat is open, by its role and plain-English title", () => {
  const open = render([], [incidentServer(staffed())]);
  expect(container.textContent).toContain("Lead CommanderQueue pickup stalled");
  expect(container.textContent).not.toMatch(/Production incident|queue_pickup_stalled/u);
  expect(container.textContent).not.toContain("Runner pool slow");
  expect(selected()).toEqual([]);

  open("thread-lead");
  expect(selected()).toEqual([expect.stringContaining("Queue pickup stalled")]);

  open("thread-fix");
  expect(selected()).toEqual(["Active Fix · DeployingRestart the dispatcherOpen now"]);

  open("thread-related");
  expect(selected()).toEqual(["Related FireRunner pool slowOpen now"]);
});

it("names the active fix on the card while the outage has no lead chat", () => {
  const { coordination } = staffed();
  render(
    [],
    [incidentServer(staffed({ coordination: { ...coordination, commander: chat("a", null) } }))],
    "thread-fix",
  );
  expect(selected()).toEqual([expect.stringMatching(/Active Fix.*Queue pickup stalled/u)]);
});

it("opens a folded group on the emergency being talked in, until it is folded by hand", async () => {
  const open = render([], [incidentServer(staffed(), incident("b", "thread-b"))], "elsewhere");
  expect(container.textContent).toBe("2 EmergenciesActive Fire");

  open("thread-b");
  expect(selected()).toEqual([expect.stringContaining("Outage b")]);
  await press("2 Emergencies");
  expect(container.textContent).toBe("2 EmergenciesActive Fire");

  open("thread-fix");
  expect(selected()).toEqual([expect.stringContaining("Restart the dispatcher")]);
});

it("opens a group folded by hand again on the way back through an ordinary chat", async () => {
  const open = render([], [incidentServer(staffed(), incident("b", "thread-b"))], "thread-b");
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 88, animated: false });
  await press("2 Emergencies");
  open("thread-b");
  expect(container.textContent).toBe("2 EmergenciesActive Fire");

  scrollTo.mockClear();
  open("elsewhere");
  expect(container.textContent).toBe("2 EmergenciesActive Fire");
  open("thread-b");
  expect(selected()).toEqual([expect.stringContaining("Outage b")]);
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 88, animated: false });
});

it("keeps a dismissed emergency listed only while one of its chats is open", () => {
  const emergencyDismissedAt = "2026-12-20T12:10:00.000Z";
  const open = render([], [incidentServer(staffed({ emergencyDismissedAt }))]);
  expect(container.innerHTML).toBe("");

  open("thread-fix");
  expect(container.textContent).toContain("1 Emergency");
  expect(container.textContent).toContain("Dismissed");
  expect(selected()).toEqual([expect.stringContaining("Restart the dispatcher")]);
  expect(
    [...container.querySelectorAll("button")].map(({ textContent }) => textContent),
  ).not.toContain("Dismiss");

  open("elsewhere");
  expect(container.innerHTML).toBe("");
});

it("marks a task emergency by the chat of any of its turns", () => {
  render([], [emergencyServer("thread-fire")], "thread-fire");
  expect(selected()).toEqual([expect.stringMatching(/Lead Commander.*Queue stalled/u)]);
});

it("marks an earlier turn's chat on its own row, while the card opens the turn at work", async () => {
  const turn = (turnSeq: number, role: string, state: string) => ({
    id: `turn-${turnSeq}`,
    turnSeq,
    role,
    state,
    threadId: `thread-turn-${turnSeq}`,
  });
  const fire = emergency(null, {
    title: "[SEV1] Queue pickup stalled",
    activeAgent: {
      turnId: "turn-2",
      turnSeq: 2,
      role: "repair",
      threadId: "thread-turn-2",
    },
    turns: [turn(1, "execute", "ended"), turn(2, "repair", "active")],
  });
  const open = render([], [boardServer({ emergencies: [fire] })], "thread-turn-1");
  expect(selected()).toEqual(["Lead Commander · Turn 1Queue pickup stalledOpen now"]);
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 188, animated: false });

  await press("Turn 1");
  expect(openChat).toHaveBeenLastCalledWith({
    environmentId: "factory",
    threadId: "thread-turn-1",
  });
  await press("Queue pickup stalled");
  expect(openChat).toHaveBeenLastCalledWith({
    environmentId: "factory",
    threadId: "thread-turn-2",
  });

  open("thread-turn-2");
  expect(selected()).toEqual([expect.stringMatching(/Active Fix.*Queue pickup stalled/u)]);
  expect(container.textContent).not.toContain("Turn 1");
});

it("keeps a dismissed task emergency listed while its chat is open, wherever its task is", () => {
  const dismissed = emergency("thread-fire", { emergencyDismissedAt: "2026-12-20T12:10:00.000Z" });
  const expectListedOnlyWhileOpen = (open: ReturnType<typeof render>) => {
    expect(container.innerHTML).toBe("");
    open("thread-fire");
    expect(container.textContent).toContain("1 Emergency");
    expect(selected()).toEqual([
      expect.stringMatching(/Dismissed.*Lead Commander.*Queue stalled/u),
    ]);
    expect(
      [...container.querySelectorAll("button")].map(({ textContent }) => textContent),
    ).not.toContain("Dismiss");
    open("elsewhere");
    expect(container.innerHTML).toBe("");
  };
  expectListedOnlyWhileOpen(render([], [boardServer({ running: [dismissed] })]));
  unmount();

  // The board has dropped it, and only the task graph still holds it.
  tasks.current = new Map([["fire", { environmentId: "factory", task: dismissed }]]);
  expectListedOnlyWhileOpen(render([], [boardServer({})]));
});
