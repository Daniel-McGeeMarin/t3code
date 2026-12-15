// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import { focusTime } from "@t3tools/client-runtime/state/focus";
import {
  graphSubject,
  landmark,
  matchTaskProject,
  parentChat,
  taskBand,
  taskPhase,
  taskPriorities,
  teammate,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type ProjectId } from "@t3tools/contracts";
import { CheckIcon, CirclePauseIcon, PlayIcon, PlusIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { randomUUID } from "../../../lib/utils";
import { useProjects } from "../../../state/entities";
import { Choice, ParentChatChoices, type Creation } from "../GraphControls";
import { TaskMarkdown } from "../TaskMarkdown";
import { Chat, Cluster, Kind, LineupAction, Phase, type Board } from "./TaskCard";
import { Relationships, Report, ReportForm } from "./TaskDetails";
import s from "./astra.module.css";

export function Inspector({
  node,
  view,
  onCreate,
}: {
  node: Task;
  view: Board;
  onCreate: (creation: Creation) => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const { index, commands, readOnly } = view;
  const { busy, environmentId } = commands;
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const [chosen, setChosen] = useState<ProjectId | null>(null);
  const projectId = matchTaskProject(node.project, projects, chosen);
  const [requestId] = useState(() => randomUUID());
  const [draft, setDraft] = useState<{ prompt: string; revision: Task["revision"] } | null>(null);
  const original = node.starterPrompt ?? "";
  const prompt = draft?.prompt ?? original;
  const stale = !!draft && draft.revision !== node.revision && prompt !== original;
  const owner = teammate(node, index);
  const domain = taskDomain(node);
  const done = taskBand(node) === "completed";
  const parked = node.triageState === "parked";
  const mine = !owner && !readOnly;
  const editable = mine && !done;
  const parent = editable ? parentChat(node, index) : null;
  const startable = editable && !node.threadId && !parked && !parent;
  const subject = graphSubject(environmentId, node);
  const act = (
    action:
      | "park"
      | "unpark"
      | "done"
      | "promote"
      | "clear_queue"
      | "cram"
      | "uncram"
      | "accept_prereqs"
      | "bump",
  ) => void commands.submit({ ...subject, action });
  const start = async () => {
    const result = await commands.submit({
      ...subject,
      ...(projectId ? { projectId } : {}),
      ...(owner
        ? { action: "discuss" as const, requestId }
        : { action: "start" as const, starterPrompt: prompt.trim() || null }),
    });
    if (result?.threadId)
      view.onOpenChat(
        { environmentId: result.environmentId, threadId: result.threadId },
        result.draft,
      );
  };
  const save = async () => {
    if (
      await commands.submit({
        ...subject,
        action: "save_prompt",
        starterPrompt: prompt.trim() || null,
      })
    )
      setDraft(null);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the new drawer without scrolling the selected card out of view.
  useLayoutEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside className={s.inspector} data-task-inspector="" aria-label="Task inspector">
      <div className={s.inspectorTop}>
        <Kind node={node} />
        {node.project ? <Cluster name={node.project} /> : null}
        <button
          ref={close}
          type="button"
          className={s.icon}
          aria-label="Close inspector"
          onClick={() => view.onPick()}
        >
          <XIcon aria-hidden />
        </button>
      </div>
      <div className={s.body}>
        <section>
          <h2 dir="auto">{landmark(node)}</h2>
          {node.title !== landmark(node) ? <p dir="auto">{node.title}</p> : null}
          <div className={s.facts}>
            <Phase node={node} view={view} />
            {owner ? <span>{owner}</span> : null}
            <span>{node.mode === "ship" ? "Auto ship" : "Review first"}</span>
            {!editable ? <span>{node.priority.toUpperCase()}</span> : null}
            {done && node.doneAt ? (
              <span>{focusTime(node.doneAt, true)}</span>
            ) : node.deadlineAt ? (
              <span>Due {focusTime(node.deadlineAt, true)}</span>
            ) : null}
          </div>
        </section>
        {parent ? (
          <section data-parent-chat="">
            <h3>Start with {landmark(parent)}</h3>
            <ParentChatChoices
              subtask={node}
              parent={parent}
              commands={commands}
              onOpen={view.onOpenChat}
            />
          </section>
        ) : null}
        {editable ? (
          <div className={s.actions}>
            <div className={s.segment} role="group" aria-label="Priority">
              {taskPriorities.map((priority) => (
                <button
                  type="button"
                  key={priority}
                  aria-pressed={node.priority === priority}
                  disabled={busy}
                  onClick={() => {
                    if (priority !== node.priority)
                      void commands.submit({ ...subject, action: "priority", priority });
                  }}
                >
                  {priority.toUpperCase()}
                </button>
              ))}
            </div>
            {node.kind !== "incident" ? (
              <div className={s.segment} role="group" aria-label="Domain">
                {(["factory", "personal"] as const).map((next) => (
                  <button
                    type="button"
                    key={next}
                    aria-pressed={next === domain}
                    disabled={busy}
                    onClick={() => {
                      if (next !== domain)
                        void commands.submit({ ...subject, action: "set_domain", domain: next });
                    }}
                  >
                    {next === "factory" ? "Factory" : "Personal"}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {editable && !parked && node.kind !== "errand" && node.kind !== "incident" ? (
          <div className={s.actions}>
            <LineupAction view={view} node={node} full />
            <button
              className={s.button}
              type="button"
              disabled={busy}
              onClick={() => act(node.queueTopAt ? "clear_queue" : "promote")}
            >
              {node.queueTopAt ? "Remove from queue" : "Queue next"}
            </button>
            {domain === "personal" ? (
              <button
                type="button"
                className={s.button}
                disabled={busy}
                onClick={() => act(node.crammedAt ? "uncram" : "cram")}
              >
                {node.crammedAt ? "Remove from Now" : "Cram into Now"}
              </button>
            ) : null}
          </div>
        ) : null}
        {!readOnly && (startable || owner) && projects.length > 1 ? (
          <Choice
            label="Agent workspace"
            placeholder="Choose a workspace"
            value={projectId}
            disabled={busy}
            onChange={setChosen}
            options={projects.map((p) => ({ value: p.id, label: p.title }))}
          />
        ) : null}
        {owner && !readOnly ? (
          <div className={s.actions}>
            {!done ? (
              <button
                type="button"
                className={s.button}
                disabled={busy}
                onClick={() => act("bump")}
              >
                Bump priority
              </button>
            ) : null}
            <button type="button" className={s.button} disabled={busy} onClick={() => void start()}>
              Chat about this
            </button>
          </div>
        ) : null}
        {node.reportRef ||
        node.reportSummary ||
        ((done || taskPhase(node) === "review") && node.threadId) ? (
          <Report view={view} node={node} />
        ) : null}
        {node.description ? (
          <section>
            <h3>Description</h3>
            <TaskMarkdown text={node.description} environmentId={environmentId} />
          </section>
        ) : null}
        {node.acceptance ? (
          <section>
            <h3>Acceptance criteria</h3>
            <TaskMarkdown text={node.acceptance} environmentId={environmentId} />
          </section>
        ) : null}
        {node.proposedPrereqs.length ? (
          <section>
            <h3>Proposed prerequisites</h3>
            {node.proposedPrereqs.map((proposal) => (
              <p key={proposal.id}>{proposal.title}</p>
            ))}
            {editable ? (
              <button
                type="button"
                className={s.button}
                disabled={busy}
                onClick={() => act("accept_prereqs")}
              >
                Accept prerequisites
              </button>
            ) : null}
          </section>
        ) : null}
        <Relationships view={view} node={node} />
        {original || editable ? (
          <details>
            <summary>Starter prompt</summary>
            {editable ? (
              <div className={s.form}>
                <textarea
                  aria-label="Starter prompt"
                  rows={4}
                  value={prompt}
                  disabled={busy}
                  placeholder="Leave blank to open a draft with the task context."
                  onChange={(event) =>
                    setDraft({
                      prompt: event.target.value,
                      revision: draft ? draft.revision : node.revision,
                    })
                  }
                />
                {stale ? (
                  <button type="button" className={s.button} onClick={() => setDraft(null)}>
                    Task changed. Reload prompt
                  </button>
                ) : prompt !== original ? (
                  <button
                    type="button"
                    className={s.button}
                    disabled={busy}
                    onClick={() => void save()}
                  >
                    Save prompt
                  </button>
                ) : null}
              </div>
            ) : (
              <TaskMarkdown text={original} environmentId={environmentId} />
            )}
          </details>
        ) : null}
        {node.contextPacket ? (
          <details>
            <summary>Context packet</summary>
            <TaskMarkdown text={node.contextPacket} environmentId={environmentId} />
          </details>
        ) : null}
        {mine ? (
          <>
            <div className={s.actions}>
              <button
                type="button"
                className={s.button}
                disabled={busy}
                onClick={() => onCreate({ kind: "add_followup", node, domain })}
              >
                <PlusIcon aria-hidden />
                Add follow-up
              </button>
              {editable ? (
                <button
                  type="button"
                  className={s.button}
                  disabled={busy}
                  onClick={() => onCreate({ kind: "attach_child", node, domain })}
                >
                  <PlusIcon aria-hidden />
                  Add blocking child
                </button>
              ) : null}
            </div>
            <ReportForm view={view} node={node} />
          </>
        ) : null}
      </div>
      {editable || node.threadId ? (
        <div className={s.bar}>
          {editable ? (
            <>
              {node.kind !== "incident" ? (
                <button
                  type="button"
                  className={s.button}
                  disabled={busy}
                  onClick={() => act(parked ? "unpark" : "park")}
                >
                  <CirclePauseIcon aria-hidden />
                  {parked ? "Unpark" : "Park"}
                </button>
              ) : null}
              <button
                type="button"
                className={s.button}
                disabled={busy}
                onClick={() => act("done")}
              >
                <CheckIcon aria-hidden />
                Mark done
              </button>
            </>
          ) : null}
          <Chat node={node} view={view} pinned />
          {startable ? (
            <button
              type="button"
              className={s.primary}
              disabled={busy || stale || !!node.blockedBy.length}
              aria-description={
                node.blockedBy.length ? "Finish the prerequisites first" : undefined
              }
              onClick={() => void start()}
            >
              <PlayIcon aria-hidden />
              Start agent
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
