// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import {
  graphSubject,
  landmark,
  taskBand,
  teammate,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphEdge, type FactoryGraphReport } from "@t3tools/contracts";
import { CheckIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { TaskPicker } from "../GraphControls";
import { TaskMarkdown } from "../TaskMarkdown";
import { Chat, Phase, type Board } from "./TaskCard";
import s from "./astra.module.css";

type Details = { view: Board; node: Task };

export function Report({ view, node }: Details) {
  const { environmentId } = view.commands;
  const result = useEnvironmentQuery(
    focusEnvironment.graphReport({
      environmentId,
      input: { environmentId, nodeId: node.id },
    }),
  );
  const [expanded, setExpanded] = useState(false);
  const report = result.data;
  const summary = report?.summary || node.reportSummary;
  if (!report && !summary && !result.isPending && !result.error) return null;
  const longer = summary && report && report.tier !== "1m";
  const body = longer && !expanded ? summary : report?.body || summary;
  return (
    <section>
      <h3>
        {report?.source === "ledger" ? "Thread summary" : "Submitted report"}
        {longer ? (
          <button type="button" className={s.button} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Summary" : `Show ${report.tier}`}
          </button>
        ) : null}
      </h3>
      {body ? (
        <TaskMarkdown text={body} environmentId={environmentId} />
      ) : result.isPending ? (
        <span role="status">Loading report…</span>
      ) : null}
      {report?.verifiedStatus ? (
        <TaskMarkdown text={report.verifiedStatus} environmentId={environmentId} />
      ) : null}
      {report?.safeToClose != null ? (
        <strong>{report.safeToClose ? "Safe to close" : "Follow up needed"}</strong>
      ) : null}
      {result.error ? (
        <button className={s.button} type="button" onClick={result.refresh}>
          Retry loading report
        </button>
      ) : null}
    </section>
  );
}

export function ReportForm({ view, node }: Details) {
  const [tier, setTier] = useState<FactoryGraphReport["tier"]>("1m");
  const [saved, setSaved] = useState(false);
  const { commands } = view;
  const submit = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    const result = await commands.submit({
      ...graphSubject(commands.environmentId, node),
      action: "submit_report",
      tier,
      summary: String(data.get("summary")).trim(),
      body: String(data.get("body")).trim(),
      verifiedStatus: String(data.get("verified")).trim(),
      safeToClose: data.has("safe"),
    });
    if (result) {
      setSaved(true);
      form.reset();
    }
  };
  return (
    <details>
      <summary>Submit report</summary>
      <form
        className={s.form}
        onChange={() => setSaved(false)}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
      >
        <div className={s.actions}>
          {(["1m", "5m", "15m"] as const).map((value) => (
            <button
              type="button"
              key={value}
              className={s.button}
              aria-pressed={tier === value}
              onClick={() => setTier(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <input required name="summary" placeholder="Summary" aria-label="Summary" />
        <textarea
          required
          rows={4}
          name="body"
          placeholder="What changed"
          aria-label="Report body"
        />
        <input
          required
          name="verified"
          placeholder="What you verified"
          aria-label="Verification status"
        />
        <label>
          <input type="checkbox" name="safe" /> Safe to close
        </label>
        <button type="submit" className={s.button} disabled={commands.busy}>
          <CheckIcon aria-hidden /> {saved ? "Report saved" : "Submit report"}
        </button>
      </form>
    </details>
  );
}

export function Relationships({ view, node }: Details) {
  const { index, commands } = view;
  const [editing, setEditing] = useState(false);
  const editable = !view.readOnly && !teammate(node, index) && taskBand(node) !== "completed";
  const change = (edge: FactoryGraphEdge, action: "link" | "unlink") => {
    const from = index.tasks.get(edge.from);
    if (!from) return;
    void commands.submit({
      ...graphSubject(commands.environmentId, from),
      action,
      targetNodeId: edge.to,
      edgeKind: edge.kind,
    });
  };
  const incoming = index.incoming.get(node.id) ?? [];
  const outgoing = index.outgoing.get(node.id) ?? [];
  const related = (label: string, links: readonly FactoryGraphEdge[], up: boolean) => {
    if (!links.length) return null;
    return (
      <section>
        <h3>{label}</h3>
        {links.map((edge) => {
          const other = index.tasks.get(up ? edge.from : edge.to);
          if (!other) return null;
          return (
            <div key={other.id + edge.kind} className={s.relation}>
              <button
                type="button"
                className={s.row}
                aria-label={other.title}
                onClick={() => view.onPick(other.id)}
              >
                <span>
                  <bdi>{landmark(other)}</bdi>
                  <span className={s.actions}>
                    <Phase node={other} view={view} />
                    {taskDomain(node) !== taskDomain(other)
                      ? taskDomain(other) === "factory"
                        ? "Factory"
                        : "Personal"
                      : null}
                  </span>
                </span>
              </button>
              <Chat node={other} view={view} />
              {editable && editing && taskBand(other) !== "completed" && !teammate(other, index) ? (
                <button
                  type="button"
                  className={s.icon}
                  disabled={commands.busy}
                  aria-label={`Unlink ${other.title}`}
                  onClick={() => change(edge, "unlink")}
                >
                  <XIcon aria-hidden />
                </button>
              ) : null}
            </div>
          );
        })}
      </section>
    );
  };
  const picker = (label: string, kind: FactoryGraphEdge["kind"], up = false) => {
    const items = [...index.tasks.values()].filter((candidate) => {
      if (
        candidate.id === node.id ||
        teammate(candidate, index) ||
        taskBand(candidate) === "completed"
      )
        return false;
      const source = up ? candidate : node;
      const target = up ? node : candidate;
      if (
        kind === "blocks" &&
        taskDomain(source) === "personal" &&
        taskDomain(target) === "factory"
      )
        return false;
      return !(up ? incoming : outgoing).some(
        (edge) => edge.kind === kind && edge.from === source.id && edge.to === target.id,
      );
    });
    return (
      <TaskPicker
        label={label}
        items={items}
        disabled={commands.busy || !items.length}
        onChoose={(other) =>
          change({ from: up ? other.id : node.id, to: up ? node.id : other.id, kind }, "link")
        }
      />
    );
  };
  const visible = (links: readonly FactoryGraphEdge[], kind: FactoryGraphEdge["kind"]) =>
    links.filter(
      (edge) =>
        edge.kind === kind &&
        (editing ||
          kind !== "parent" ||
          !links.some(
            (other) => other.kind === "blocks" && other.from === edge.from && other.to === edge.to,
          )),
    );
  return (
    <>
      {related("Depends on", visible(incoming, "blocks"), true)}
      {related("Unlocks", visible(outgoing, "blocks"), false)}
      {related("Parent", visible(outgoing, "parent"), false)}
      {related("Subtasks", visible(incoming, "parent"), true)}
      {related("Replaces", visible(outgoing, "retires"), false)}
      {related("Replaced by", visible(incoming, "retires"), true)}
      {editable ? (
        <div className={s.actions}>
          <button
            type="button"
            className={s.button}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Finish editing" : "Edit links"}
          </button>
          {editing ? (
            <>
              {picker("Depends on", "blocks", true)}
              {picker("Blocks", "blocks")}
              {node.parentId ? null : picker("Parent", "parent")}
              {picker("Retires", "retires")}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
