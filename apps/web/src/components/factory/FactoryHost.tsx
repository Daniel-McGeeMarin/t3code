import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  formatComposerContextReference,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect } from "react";

import { useComposerHandleContext } from "../../composerHandleContext";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { configuredHostedAppUrl } from "../../hostedPairing";
import { m } from "../../i18n/messages";
import { factoryApi } from "../../lib/factoryApi";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { registerCommands } from "../../shortcuts/dispatcher";
import { readThreadShell } from "../../state/entities";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { buildThreadRouteParams } from "../../threadRoutes";
import { toastManager } from "../ui/toast";
import { DecisionRecallView, type RecallTarget } from "./DecisionRecallModal";
import { buildCapsuleSeedPrompt, recallPointerLabel } from "./factory.logic";
import {
  closeLineageTree,
  closeOpsDrawer,
  openOpsDrawer,
  runFactoryOpsAction,
  toggleOpsDrawer,
  useFactoryOps,
  useFactoryUi,
} from "./factoryStore";
import { LineageTreeDrawerView } from "./LineageTreeDrawer";
import { OpsCommandDrawerView } from "./OpsCommandDrawer";

/** Factory routes name threads by id alone; they are threads of the server that answered. */
function useFactoryThreadRef(): (threadId: string) => ScopedThreadRef | null {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  return (threadId) =>
    environmentId === null ? null : scopeThreadRef(environmentId, ThreadId.make(threadId));
}

function useOpenFactoryThread(): (threadId: string) => void {
  const navigate = useNavigate();
  const threadRef = useFactoryThreadRef();
  return (threadId) => {
    const ref = threadRef(threadId);
    if (ref === null) return;
    closeOpsDrawer();
    closeLineageTree();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
}

function isOpsDrawerChord(event: KeyboardEvent): boolean {
  // `code`, not `key`: Option+O types a letter on macOS.
  return (
    event.code === "KeyO" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  );
}

/** The ops drawer and the lineage tree, mounted once beside the app shell. */
export function FactoryHost() {
  const opsTab = useFactoryUi((state) => state.opsTab);
  const lineageOpen = useFactoryUi((state) => state.lineageOpen);
  const lineage = useFactoryUi((state) => state.lineage);
  const snapshot = useFactoryOps((state) => state.snapshot);
  const staleReason = useFactoryOps((state) => state.staleReason);
  const routeThreadRef = useThreadRouteRef();
  const openThread = useOpenFactoryThread();
  const now = Date.parse(`${useNowMinute()}:00Z`);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Alt+O is a global key, not a keybinding command the server config knows
  useEffect(
    () =>
      registerCommands(
        {},
        {
          onKeyDown: (event) => {
            if (!isOpsDrawerChord(event) || event.isComposing || isTerminalFocused()) return false;
            // On a server without the factory backend the key stays the page's.
            if (useFactoryOps.getState().availability === "unavailable") return false;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) toggleOpsDrawer();
          },
        },
      ),
    [],
  );

  return (
    <>
      <OpsCommandDrawerView
        tab={opsTab}
        snapshot={snapshot}
        staleReason={staleReason}
        nowMs={now}
        onTabChange={openOpsDrawer}
        onClose={closeOpsDrawer}
        onAction={runFactoryOpsAction}
        onOpenThread={openThread}
      />
      <LineageTreeDrawerView
        open={lineageOpen}
        result={lineage}
        currentThreadId={routeThreadRef?.threadId ?? null}
        loadCapsule={factoryApi.capsule}
        onClose={closeLineageTree}
        onOpenThread={openThread}
      />
    </>
  );
}

/** Decision recall as the command palette's recall mode. */
export function DecisionRecall(props: {
  readonly initialQuery: string;
  readonly setOpen: (open: boolean) => void;
}) {
  const composerHandleRef = useComposerHandleContext();
  const openThread = useOpenFactoryThread();
  const threadRef = useFactoryThreadRef();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();

  const continueInNewThread = async ({ hit, group }: RecallTarget) => {
    const ref = threadRef(hit.threadId);
    if (ref === null) return;
    // A settled thread may not be loaded here; its project is then the default one.
    const shell = readThreadShell(ref);
    const projectRef =
      shell === null ? defaultProjectRef : scopeProjectRef(shell.environmentId, shell.projectId);
    if (projectRef === null) {
      toastManager.add({ type: "error", title: m(msg("No project to start the thread in")) });
      return;
    }
    const capsule = await factoryApi.capsule(hit.threadId);
    props.setOpen(false);
    await handleNewThread(projectRef, {
      prompt: buildCapsuleSeedPrompt({
        hit,
        rootTitle: group.rootTitle,
        capsule: capsule.status === "ok" ? capsule.data : null,
        threadLink: hostedThreadLink(ref, configuredHostedAppUrl()),
      }),
    });
  };

  const insertPointer = ({ hit }: RecallTarget) => {
    const ref = threadRef(hit.threadId);
    const composer = composerHandleRef?.current;
    if (ref === null || !composer) {
      toastManager.add({ type: "error", title: m(msg("Open a thread to insert a pointer into")) });
      return;
    }
    // The composer's own paste path turns the reference into a thread chip.
    const record = threadContextRecord(ref, recallPointerLabel(hit));
    const text = `${formatComposerContextReference(record)} `;
    const inserted = composer.insertTextAtEnd(text, {
      ensureLeadingBoundary: true,
      clipboardPaste: {
        text,
        context: { version: 1, source: { environmentId: ref.environmentId }, records: [record] },
      },
    });
    if (inserted) props.setOpen(false);
    else toastManager.add({ type: "error", title: m(msg("This composer cannot take a pointer")) });
  };

  return (
    <DecisionRecallView
      initialQuery={props.initialQuery}
      search={factoryApi.recall}
      loadCapsule={factoryApi.capsule}
      onOpenThread={(threadId) => {
        props.setOpen(false);
        openThread(threadId);
      }}
      onContinue={(target) => void continueInNewThread(target)}
      onInsert={insertPointer}
    />
  );
}
