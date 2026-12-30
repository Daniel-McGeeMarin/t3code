import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VcsRef } from "@t3tools/contracts/git";
import { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const decodeIssueLink = Schema.decodeUnknownSync(ThreadIssueLink);
const SCRATCH_ROOT = "/home/user/.t3/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  issues: [] as unknown[],
  configLoaded: true,
  configAtom: null as unknown,
  isFactory: false,
  statusAtom: null as unknown,
  refsAtom: null as unknown,
  commitHook: Promise.withResolvers<{ createdBranch?: string }>(),
}));

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const threadShell = (ref: unknown) =>
    ref === null
      ? null
      : {
          id: "thread",
          title: "Archived graph task",
          isFactory: state.isFactory,
          environmentId: "environment",
          projectId: "project",
          worktreePath: state.folder,
          branch: null,
          runtime: null,
          pullRequests: state.pullRequests,
          issues: state.issues,
        };
  return {
    ...(await importOriginal()),
    useProject: ((ref: unknown) =>
      ref === null
        ? null
        : {
            id: "project",
            environmentId: "environment",
            title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
            workspaceRoot: state.workspaceRoot,
            scripts: [],
          }) as never,
    useProjects: (() => []) as never,
    useQuietThreadShell: threadShell as never,
    readThreadShell: threadShell as never,
    useThreadIssueLinks: (() => state.issues) as never,
    useServerConfigs: (() =>
      new Map(
        state.configLoaded
          ? [
              [
                EnvironmentId.make("environment"),
                {
                  scratchWorkspaceRoot: SCRATCH_ROOT,
                  environment: { capabilities: { pullRequests: true } },
                },
              ],
            ]
          : [],
      )) as never,
    useServerConfigEnvironmentIds: () =>
      new Set(state.configLoaded ? [EnvironmentId.make("environment")] : []),
  };
});
vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.configAtom) as never,
    },
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  const session = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    } as const satisfies AuthSessionState),
  );
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
    useEnvironmentScope: (_environmentId, scope) =>
      scope === AuthSourceControlWriteScope || scope === AuthOrchestrationOperateScope,
    readEnvironmentScope: (_environmentId, scope) =>
      scope === AuthSourceControlWriteScope || scope === AuthOrchestrationOperateScope,
  };
});
// Neither folder is a repository by default, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: (() => state.statusAtom ?? notARepo) as never,
      listRefs: (() => state.refsAtom) as never,
      refreshLocalStatusForPicker: {
        ...actual.vcsEnvironment.refreshLocalStatusForPicker,
        run: () => Effect.void,
      } as never,
      switchRef: {
        ...actual.vcsEnvironment.switchRef,
        run: (_registry: unknown, target: { input: { refName: string } }) =>
          Effect.succeed({ refName: target.input.refName }),
      } as never,
    },
    // Every commit waits for the hook, which rejects it.
    vcsActionManager: {
      ...actual.vcsActionManager,
      runStackedAction: () => ({
        label: "commit",
        run: (_registry, input) =>
          Effect.promise(() => state.commitHook.promise).pipe(
            Effect.tap((created) =>
              Effect.sync(() =>
                input.onProgress?.({
                  actionId: input.actionId,
                  cwd: state.folder,
                  action: input.action,
                  kind: "action_failed",
                  phase: "commit",
                  message: "Rejected by hook",
                  ...created,
                }),
              ),
            ),
            Effect.andThen(Effect.fail("Rejected by hook")),
          ),
      }),
    },
  };
});

import { render } from "../../../test/render";
import { DraftId } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { GitActionsControl } from "../GitActionsControl";
import { PopoverCreateHandle } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup(input: {
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  issues?: ThreadIssueLink[];
  configLoaded?: boolean;
  isFactory?: boolean;
  repo?: { currentBranch: string; refs: readonly VcsRef[] };
  workingTree?: { insertions: number; deletions: number; files?: readonly string[] };
}) {
  state.isFactory = input.isFactory ?? false;
  state.configLoaded = input.configLoaded ?? true;
  if (state.configAtom === null) {
    state.configAtom = Atom.make<unknown>(undefined);
  }
  appAtomRegistry.set(
    state.configAtom as Atom.Writable<unknown>,
    state.configLoaded
      ? {
          scratchWorkspaceRoot: SCRATCH_ROOT,
          environment: { capabilities: { pullRequests: true } },
          settings: {},
        }
      : undefined,
  );
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.pullRequests = input.pullRequests ?? [];
  state.issues = input.issues ?? [];
  state.statusAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: input.repo.currentBranch,
          hasWorkingTreeChanges: input.workingTree !== undefined,
          workingTree: {
            rootPath: input.workspaceRoot,
            files: (input.workingTree?.files ?? []).map((path) => ({
              path,
              insertions: 1,
              deletions: 0,
            })),
            insertions: input.workingTree?.insertions ?? 0,
            deletions: input.workingTree?.deletions ?? 0,
          },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        }),
      )
    : null;
  state.refsAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          refs: input.repo.refs,
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: input.repo.refs.length,
        }),
      )
    : null;
  state.commitHook = Promise.withResolvers();
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

const machines = (["agent-box", "Server"] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
}));

function Panel({
  fixture,
  draftId,
  offersWorkspaceModes = true,
  envLocked = true,
  onEnvironmentChange,
}: {
  fixture: ReturnType<typeof setup>;
  draftId?: DraftId;
  offersWorkspaceModes?: boolean;
  envLocked?: boolean;
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
}) {
  const noop = () => {};
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: noop,
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: placement,
        }}
      >
        <ThreadDetailsPanel
          anchor={fixture.anchor}
          handle={fixture.handle}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          projectId={ProjectId.make("project")}
          {...(draftId ? { draftId } : {})}
          worktreePath={draftId ? null : state.folder}
          isServerThread={!draftId}
          gitCwd={state.folder}
          offersWorkspaceModes={offersWorkspaceModes}
          envLocked={envLocked}
          availableEnvironments={machines}
          {...(onEnvironmentChange ? { onEnvironmentChange } : {})}
          onEnvModeChange={noop}
          envMode="local"
          startFromOrigin={false}
          onStartFromOriginChange={noop}
          usage={{} as never}
          taskList={null}
        />
      </ChatCanvasContext>
    </RegistryContext.Provider>
  );
}

it("keeps Factory controls when the task has left the graph", async () => {
  using fixture = setup({ workspaceRoot: "/work/repo", folder: "/work/repo", isFactory: true });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByText("Archived graph task")).toBeVisible();
  for (const name of ["Lineup", "Done", "Open in Factory"]) {
    await expect.element(page.getByRole("button", { name, exact: true })).toBeEnabled();
  }
});

it("shows the environment and Factory controls without workspace or git rows", async () => {
  const folder = "/work/repo/.t3/worktrees/task";
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder,
    isFactory: true,
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath: folder }],
    },
    workingTree: { insertions: 84, deletions: 2 },
    pullRequests: [
      {
        host: "github.com",
        repository: "owner/repo",
        number: 12,
        url: "https://github.com/owner/repo/pull/12",
        source: "agent",
        linkedAt: "2026-12-10T00:00:00.000Z",
        snapshot: null,
        stack: null,
      },
    ],
    issues: [
      decodeIssueLink({
        tracker: "jira",
        host: "example.atlassian.net",
        scope: "PROJ",
        key: "PROJ-7",
        projectId: "project",
        url: "https://example.atlassian.net/browse/PROJ-7",
        source: "agent",
        linkedAt: "2026-12-10T00:00:00.000Z",
        displayKey: "PROJ-7",
        title: "Linked issue",
      }),
    ],
  });

  await using _screen = await render(<Panel fixture={fixture} />);

  const environment = page.getByLabelText("Run context: agent-box", { exact: true });
  await expect.element(environment).toBeVisible();
  // One icon: the machine, without a worktree badge over it.
  expect(environment.element().querySelectorAll("svg")).toHaveLength(1);
  for (const name of ["Lineup", "Done", "Open in Factory"]) {
    await expect.element(page.getByRole("button", { name, exact: true })).toBeEnabled();
  }

  // The workspace row is a second run context.
  expect(page.getByLabelText(/^Run context:/).elements()).toHaveLength(1);
  for (const removed of [
    page.getByRole("combobox", { name: /^Branch:/ }),
    page.getByRole("button", { name: /^Open in (?!Factory)/ }),
    page.getByRole("button", { name: /project script|script actions/i }),
    page.getByRole("button", { name: /^Changes/ }),
    page.getByRole("button", { name: /git action/i }),
    page.getByRole("link", { name: /PROJ-7/ }),
    page.getByText(/#12\b/),
  ]) {
    await expect.element(removed).not.toBeInTheDocument();
  }

  await environment.click({ button: "right" });
  await expect.element(page.getByText("Show in thread details")).toBeVisible();
  expect(
    page
      .getByRole("menuitemcheckbox")
      .elements()
      .map((item) => item.textContent),
  ).toEqual([
    "Environment",
    "Servers",
    "Automations",
    "Lineage",
    "Side chats",
    "Agent tasks",
    "Usage limits",
    "Context window",
    "Machine load",
  ]);
});

it.each([
  { label: "non-Git", workspaceRoot: "/work/plain", folder: "/work/plain" },
  { label: "scratch", workspaceRoot: SCRATCH_ROOT, folder: `${SCRATCH_ROOT}/thread` },
])("keeps only the machine indicator for $label folders", async ({ workspaceRoot, folder }) => {
  using fixture = setup({ workspaceRoot, folder });
  await using _screen = await render(<Panel fixture={fixture} offersWorkspaceModes={false} />);

  const environment = page.getByLabelText("Run context: agent-box", { exact: true });
  await expect.element(environment).toBeVisible();
  // Machine icon only — no trailing folder icon when workspace modes are absent.
  expect(environment.element().querySelectorAll("svg")).toHaveLength(1);
  expect(page.getByLabelText(/^Run context:/).elements()).toHaveLength(1);
});

it("lets unlocked drafts switch environments from the panel", async () => {
  const onEnvironmentChange = vi.fn();
  using fixture = setup({ workspaceRoot: "/work/repo", folder: "/work/repo" });
  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={DraftId.make("draft-env")}
      envLocked={false}
      onEnvironmentChange={onEnvironmentChange}
    />,
  );

  const trigger = page.getByRole("button", { name: "Run context: agent-box" });
  await expect.element(trigger).toBeEnabled();
  await trigger.click();
  await page.getByRole("menuitemradio", { name: "Server" }).click();
  expect(onEnvironmentChange).toHaveBeenCalledWith(EnvironmentId.make("other"));
});

it("keeps the message and left-out files of a commit that fails after you left the folder", async () => {
  const folder = "/work/failed-commit";
  const open = (currentBranch: string) =>
    setup({
      workspaceRoot: folder,
      folder,
      repo: { currentBranch, refs: [] },
      workingTree: { insertions: 2, deletions: 0, files: ["now.txt", "later.txt"] },
    });
  const openCommitDialog = async () => {
    await page.getByRole("button", { name: "Git action options" }).click();
    await page.getByRole("menuitem", { name: "Commit", exact: true }).click();
  };
  const gitActions = (
    <RegistryContext.Provider value={appAtomRegistry}>
      <GitActionsControl
        target={{ key: folder, cwd: folder, name: "repo" }}
        threadRef={threadRef}
      />
    </RegistryContext.Provider>
  );
  const message = page.getByPlaceholder("Leave empty to auto-generate");

  using _before = open("feature");
  await using screen = await render(gitActions);
  await openCommitDialog();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include later.txt" }).click();
  await message.fill("Explain the change");
  await page.getByRole("button", { name: "Commit on new branch", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();

  using toast = vi.spyOn(toastManager, "add");
  const { commitHook } = state;
  await screen.unmount();
  commitHook.resolve({ createdBranch: "new" });
  await vi.waitFor(() => expect(toast).toHaveBeenCalled());

  using _after = open("new");
  await using _returned = await render(gitActions);
  await openCommitDialog();
  await expect.element(message).toHaveValue("Explain the change");
  await expect.element(page.getByText("Excluded", { exact: true })).toBeInTheDocument();

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();
  await openCommitDialog();
  await expect.element(message).toHaveValue("");
});

it("gives screen readers the context row's details in its name, on an element with a role", async () => {
  await using _screen = await render(
    <ThreadDetailsContext
      usage={{
        usedTokens: 91_325,
        maxTokens: 1_000_000,
        usedPercentage: 9.1325,
        remainingTokens: 908_675,
        remainingPercentage: 90.8675,
        inputTokens: 91_273,
        cachedInputTokens: 90_810,
        outputTokens: 52,
        autoCompactThreshold: 967_000,
        updatedAt: "2026-12-24T00:00:00.000Z",
      }}
    />,
  );

  const row = page.getByLabelText(/^Context: 9% used/);
  // NVDA browse mode ignores the name of an element without a role.
  await expect.element(row).toHaveAttribute("role");
  await expect.element(row).toHaveAccessibleName(/cached.*output.*compact/i);
});
