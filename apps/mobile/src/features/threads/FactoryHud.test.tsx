// oxlint-disable t3code/no-mock-soup-in-tests -- The native HUD is exercised with the existing DOM test harness.
import type { FleetMessAlert } from "@t3tools/client-runtime/state/factory-board";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Native, messes, navigate, openChat } = vi.hoisted(() => ({
  Native: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) =>
    onPress ? <button onClick={onPress}>{children}</button> : <div>{children}</div>,
  messes: { current: [] as readonly unknown[] },
  navigate: vi.fn(),
  openChat: vi.fn(),
}));

vi.mock("react-native", () => ({ Pressable: Native, ScrollView: Native, View: Native }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate }) }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: (value: unknown) => value }));
vi.mock("@t3tools/client-runtime/state/factory-board", async (original) => ({
  ...(await original<object>()),
  fleetMessReports: () => messes.current,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: () => null }));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("../../state/focus", () => ({ focusEnvironment: { servers: [] } }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { ringsAtom: new Map() },
  threadEnvironment: {},
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./IncidentParts", () => ({}));
vi.mock("./FactoryTurns", () => ({}));
vi.mock("./useFactoryAction", () => ({}));
vi.mock("./use-visible-second-clock", () => ({}));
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

let container: HTMLElement;
let unmount: () => void;

function render(alerts: readonly FleetMessAlert[]) {
  messes.current = alerts;
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  act(() => root.render(<FactoryHud />));
}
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
