/**
 * Passive, zero-keylogging human attention observer for T3 Code.
 *
 * Emits per-thread dwell segments (`composing`, `reading`, `reviewing`, `waiting`)
 * to the local ActivityWatch collector spool (127.0.0.1:5600 / :5601), which
 * syncs asynchronously to XiaServer.
 *
 * Safety & privacy contract:
 * - Never mutates T3 Code state or intercepts/prevents any user event.
 * - Never reads key names, key codes, clipboard contents, or prompt text.
 * - Fire-and-forget: silently drops events if the local collector is offline.
 * - Runtime kill switch: `localStorage['t3code:activity-telemetry'] = 'off'`
 *   or `window.__t3ActivityTelemetry.disable()`.
 */

export type ActivityState = "composing" | "reading" | "reviewing" | "waiting" | "away";

interface RouteContext {
  thread_id: string;
  project: string;
  environment_id: string;
  title: string;
  thread_status: "running" | "completed" | "idle";
}

interface TelemetryEvent {
  timestamp: string;
  duration: number;
  data: Record<string, unknown>;
}

const SWITCH_KEY = "t3code:activity-telemetry";
const COMPOSER_SEL = '.composer-tiptap, [data-chat-composer-form="true"]';
const REVIEW_SEL = [
  "[data-diff-type]",
  "[data-right-panel-surface-content]",
  "[data-right-panel-tabbar]",
  "[data-preview-panel-mode]",
  "webview",
].join(", ");

const AW_ENDPOINTS = ["http://127.0.0.1:5600/api/0", "http://127.0.0.1:5601/api/0"] as const;

const COMPOSE_IDLE_MS = 8_000;
const WAITING_IDLE_MS = 10_000;
const READING_GRACE_MS = 25_000;
const WAITING_AWAY_MS = 180_000;
const TICK_MS = 1_000;
const MIN_DWELL_S = 0.5;
const MAX_CHUNK_MS = 60_000;

declare global {
  interface Window {
    __t3ActivityTelemetry?: {
      enable: () => boolean;
      disable: () => boolean;
      status: () => Record<string, unknown>;
    };
  }
}

export function computeDesiredActivityState(input: {
  windowActive: boolean;
  now: number;
  lastInputAt: number;
  lastComposeAt: number;
  lastReviewAt: number;
  threadStatus: RouteContext["thread_status"];
}): ActivityState {
  if (!input.windowActive) return "away";
  if (input.lastComposeAt > 0 && input.now - input.lastComposeAt <= COMPOSE_IDLE_MS) {
    return "composing";
  }
  if (input.lastReviewAt > 0 && input.now - input.lastReviewAt <= READING_GRACE_MS) {
    return "reviewing";
  }
  const idleMs = input.now - input.lastInputAt;
  if (input.threadStatus === "running" && idleMs >= WAITING_IDLE_MS) {
    return idleMs >= WAITING_AWAY_MS ? "away" : "waiting";
  }
  if (idleMs <= READING_GRACE_MS) {
    return "reading";
  }
  return "away";
}

export function isNonSubmitClearInputType(inputType: string | undefined): boolean {
  if (!inputType) return false;
  return inputType.startsWith("delete") || inputType === "historyUndo";
}

export function parseRoutePath(path: string, rawTitle: string): Omit<RouteContext, "thread_status"> {
  let environmentId = "local";
  let threadId = "";
  const mThreads = path.match(/\/threads\/([^/?#]+)\/([^/?#]+)/);
  const mLinked = path.match(/\/linked\/[^/?#]+\/([^/?#]+)\/([^/?#]+)/);
  const mDirect = path.match(/^\/([^/?#]+)\/([0-9a-f-]{16,})/i);
  const mUuid = path.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);

  if (mThreads?.[1] && mThreads[2]) {
    environmentId = decodeURIComponent(mThreads[1]);
    threadId = decodeURIComponent(mThreads[2]);
  } else if (mLinked?.[1] && mLinked[2]) {
    environmentId = decodeURIComponent(mLinked[1]);
    threadId = decodeURIComponent(mLinked[2]);
  } else if (mDirect?.[1] && mDirect[2]) {
    environmentId = decodeURIComponent(mDirect[1]);
    threadId = decodeURIComponent(mDirect[2]);
  } else if (mUuid?.[1]) {
    threadId = mUuid[1];
  }

  let project = "";
  let title = rawTitle.trim();
  const sep = title.indexOf(" / ");
  if (sep > 0) {
    project = title.slice(0, sep).trim();
    title = title.slice(sep + 3).trim();
  }
  return {
    thread_id: threadId,
    environment_id: environmentId,
    project,
    title: title.slice(0, 160),
  };
}

export function trackActivityTelemetry(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined" || window.top !== window) {
    return () => undefined;
  }
  if (window.__t3ActivityTelemetry) {
    return () => undefined;
  }

  const lsGet = (k: string): string | null => {
    try {
      return window.localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const lsSet = (k: string, v: string): void => {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      // ignore storage failures
    }
  };

  let enabled = lsGet(SWITCH_KEY) !== "off";
  let activeBase: string | null = null;
  let hostname = "local";
  let bucketReady = false;
  let probing = false;
  let lastProbeAt = 0;
  const queue: TelemetryEvent[] = [];

  const bucketId = () => `aw-watcher-t3-activity_${hostname}`;

  const ensureBucket = async (): Promise<boolean> => {
    if (!activeBase) return false;
    try {
      const resp = await fetch(`${activeBase}/buckets/${encodeURIComponent(bucketId())}`, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: "t3code-activity-telemetry",
          type: "t3code.activity",
          hostname,
        }),
      });
      if (resp.ok || resp.status === 304 || resp.status === 409) {
        bucketReady = true;
        return true;
      }
    } catch {
      activeBase = null;
      bucketReady = false;
    }
    return false;
  };

  const postEvent = (payload: TelemetryEvent, keepalive: boolean): void => {
    if (!enabled) return;
    if (!activeBase || !bucketReady) {
      if (queue.length < 150) queue.push(payload);
      void probeEndpoint();
      return;
    }
    const url = `${activeBase}/buckets/${encodeURIComponent(bucketId())}/events`;
    void fetch(url, {
      method: "POST",
      mode: "cors",
      keepalive,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([payload]),
    })
      .then((resp) => {
        if (!resp.ok) {
          activeBase = null;
          bucketReady = false;
        }
      })
      .catch(() => {
        activeBase = null;
        bucketReady = false;
      });
  };

  const probeEndpoint = async (): Promise<void> => {
    const now = Date.now();
    if (probing || activeBase || now - lastProbeAt < 10_000) return;
    probing = true;
    lastProbeAt = now;
    try {
      for (const base of AW_ENDPOINTS) {
        try {
          const resp = await fetch(`${base}/info`, { method: "GET", mode: "cors" });
          if (resp.ok) {
            const info = (await resp.json()) as { hostname?: unknown };
            if (info && typeof info.hostname === "string" && info.hostname) {
              hostname = info.hostname;
            }
            activeBase = base;
            break;
          }
        } catch {
          // try fallback loopback CORS proxy
        }
      }
      if (activeBase && !bucketReady) {
        await ensureBucket();
      }
      while (queue.length > 0 && activeBase && bucketReady) {
        const next = queue.shift();
        if (next) postEvent(next, false);
      }
    } finally {
      probing = false;
    }
  };

  const readContext = (): RouteContext => {
    const base = parseRoutePath(
      (window.location.pathname || "") + (window.location.hash || ""),
      document.title || "",
    );
    const stopBtn = document.querySelector(
      '[data-chat-composer-form="true"] button[aria-label*="Stop" i], ' +
        '[data-chat-composer-form="true"] button[title*="Stop" i], ' +
        '[data-thread-status="running"]',
    );
    let thread_status: RouteContext["thread_status"] = "idle";
    if (stopBtn) {
      thread_status = "running";
    } else if (base.thread_id) {
      thread_status = "completed";
    }
    return { ...base, thread_status };
  };

  const composerLen = (): number => {
    const el = document.querySelector(".composer-tiptap");
    return el ? (el.textContent || "").length : 0;
  };

  const inSelector = (target: EventTarget | null, sel: string): boolean =>
    target instanceof Element && target.closest(sel) !== null;

  const isWindowActive = (): boolean => !document.hidden && document.hasFocus();

  const state = {
    cur: (isWindowActive() ? "reading" : "away") as ActivityState,
    startedAt: Date.now(),
    ctx: readContext(),
    lastInputAt: Date.now(),
    lastComposeAt: 0,
    lastReviewAt: 0,
    composeKeys: 0,
    composePastes: 0,
    composeStartLen: 0,
    composeSubmitted: false,
    lastKnownComposerLen: 0,
  };

  const emitSegment = (endMs: number, reason: string): void => {
    const durS = (endMs - state.startedAt) / 1000;
    if (durS < MIN_DWELL_S) return;
    if (state.cur === "away" && reason !== "shutdown") return;
    const data: Record<string, unknown> = {
      state: state.cur,
      duration_s: Math.round(durS * 100) / 100,
      thread_id: state.ctx.thread_id,
      project: state.ctx.project,
      environment_id: state.ctx.environment_id,
      title: state.ctx.title,
      thread_status: state.ctx.thread_status,
      reason,
    };
    if (state.cur === "composing") {
      const endLen = composerLen();
      data.keystroke_count = state.composeKeys;
      data.paste_count = state.composePastes;
      data.char_delta = state.composeSubmitted
        ? state.lastKnownComposerLen - state.composeStartLen
        : endLen - state.composeStartLen;
      data.submitted = state.composeSubmitted;
    }
    postEvent(
      {
        timestamp: new Date(state.startedAt).toISOString(),
        duration: Math.round(durS * 1000) / 1000,
        data,
      },
      reason === "shutdown",
    );
  };

  const transition = (next: ActivityState, reason: string, nextCtx?: RouteContext): void => {
    const now = Date.now();
    const ctx = nextCtx ?? state.ctx;
    const sameThread = ctx.thread_id === state.ctx.thread_id && ctx.title === state.ctx.title;
    if (next === state.cur && sameThread && reason !== "chunk" && reason !== "submit") {
      state.ctx = ctx;
      return;
    }
    emitSegment(now, reason);
    state.cur = next;
    state.startedAt = now;
    state.ctx = ctx;
    state.composeKeys = 0;
    state.composePastes = 0;
    state.composeSubmitted = false;
    state.composeStartLen = next === "composing" ? composerLen() : 0;
    state.lastKnownComposerLen = state.composeStartLen;
  };

  const onCompose = (isKeydown: boolean, isPaste: boolean): void => {
    if (!enabled) return;
    const now = Date.now();
    const ctx = readContext();
    state.lastInputAt = now;
    state.lastComposeAt = now;
    if (state.cur !== "composing" || ctx.thread_id !== state.ctx.thread_id) {
      transition("composing", "compose_start", ctx);
    }
    if (isKeydown) state.composeKeys += 1;
    if (isPaste) state.composePastes += 1;
    const len = composerLen();
    if (len > 0) state.lastKnownComposerLen = len;
  };

  const onSubmit = (): void => {
    if (!enabled || state.cur !== "composing") return;
    state.composeSubmitted = true;
    state.lastComposeAt = 0;
    transition("waiting", "submit", readContext());
  };

  const onGeneral = (target: EventTarget | null): void => {
    if (!enabled) return;
    const now = Date.now();
    state.lastInputAt = now;
    if (inSelector(target, REVIEW_SEL)) {
      state.lastReviewAt = now;
      if (state.cur !== "composing" && state.cur !== "reviewing") {
        transition("reviewing", "review_focus", readContext());
      }
      return;
    }
    if (state.cur === "waiting" || state.cur === "away") {
      transition("reading", "activity", readContext());
    }
  };

  const onKeydown = (ev: KeyboardEvent): void => {
    if (!ev.isTrusted) return;
    if (inSelector(ev.target, COMPOSER_SEL)) onCompose(true, false);
    else onGeneral(ev.target);
  };

  const onInput = (ev: Event): void => {
    if (!inSelector(ev.target, COMPOSER_SEL)) return;
    const len = composerLen();
    const inputType = "inputType" in ev && typeof ev.inputType === "string" ? ev.inputType : undefined;
    if (state.cur === "composing" && state.lastKnownComposerLen > 0 && len === 0) {
      if (isNonSubmitClearInputType(inputType)) {
        state.lastKnownComposerLen = 0;
        onCompose(false, false);
        return;
      }
      onSubmit();
      return;
    }
    onCompose(false, false);
  };

  const onPaste = (ev: Event): void => {
    if (inSelector(ev.target, COMPOSER_SEL)) onCompose(false, true);
  };

  const onFormSubmit = (ev: Event): void => {
    if (inSelector(ev.target, COMPOSER_SEL)) onSubmit();
  };

  let lastPointerSample = 0;
  const onPointerMove = (ev: PointerEvent): void => {
    if (!ev.isTrusted) return;
    const now = Date.now();
    if (now - lastPointerSample < 400) return;
    lastPointerSample = now;
    onGeneral(ev.target);
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (!ev.isTrusted) return;
    if (!inSelector(ev.target, COMPOSER_SEL) && state.cur === "composing") {
      state.lastComposeAt = 0;
    }
    onGeneral(ev.target);
  };

  const onWheel = (ev: WheelEvent): void => {
    if (!ev.isTrusted) return;
    onGeneral(ev.target);
  };

  const onBlur = (): void => {
    state.lastComposeAt = 0;
    transition("away", "blur", state.ctx);
  };

  const onFocus = (): void => {
    state.lastInputAt = Date.now();
    transition("reading", "focus", readContext());
  };

  const onVisibility = (): void => {
    if (document.hidden) {
      state.lastComposeAt = 0;
      transition("away", "hidden", state.ctx);
    } else if (document.hasFocus()) {
      state.lastInputAt = Date.now();
      transition("reading", "visible", readContext());
    }
  };

  const onUnload = (): void => {
    emitSegment(Date.now(), "shutdown");
  };

  // Strictly passive capture listeners — never stops propagation or prevents defaults.
  // Deliberately omits `scroll` because programmatic auto-scroll while streaming is not human input.
  document.addEventListener("keydown", onKeydown, { capture: true, passive: true });
  document.addEventListener("input", onInput, { capture: true, passive: true });
  document.addEventListener("paste", onPaste, { capture: true, passive: true });
  document.addEventListener("submit", onFormSubmit, { capture: true, passive: true });
  document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  document.addEventListener("wheel", onWheel, { capture: true, passive: true });
  window.addEventListener("blur", onBlur);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("beforeunload", onUnload);

  const timer = window.setInterval(() => {
    if (!enabled) return;
    try {
      const now = Date.now();
      const ctx = readContext();
      if (ctx.thread_id !== state.ctx.thread_id) {
        state.lastComposeAt = 0;
        state.lastInputAt = now;
        transition(isWindowActive() ? "reading" : "away", "thread_switch", ctx);
        return;
      }
      state.ctx = ctx;
      const desired = computeDesiredActivityState({
        windowActive: isWindowActive(),
        now,
        lastInputAt: state.lastInputAt,
        lastComposeAt: state.lastComposeAt,
        lastReviewAt: state.lastReviewAt,
        threadStatus: ctx.thread_status,
      });
      if (desired !== state.cur) {
        transition(desired, "timeout", ctx);
      } else if (state.cur !== "away" && now - state.startedAt >= MAX_CHUNK_MS) {
        transition(state.cur, "chunk", ctx);
      }
    } catch {
      // never throw into host app
    }
  }, TICK_MS);

  void probeEndpoint();

  window.__t3ActivityTelemetry = {
    enable() {
      enabled = true;
      lsSet(SWITCH_KEY, "on");
      void probeEndpoint();
      return true;
    },
    disable() {
      emitSegment(Date.now(), "disabled");
      enabled = false;
      lsSet(SWITCH_KEY, "off");
      return false;
    },
    status() {
      return {
        enabled,
        state: state.cur,
        endpoint: activeBase,
        bucket: bucketId(),
        context: state.ctx,
        queued: queue.length,
      };
    },
  };

  return () => {
    window.clearInterval(timer);
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("paste", onPaste, true);
    document.removeEventListener("submit", onFormSubmit, true);
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("beforeunload", onUnload);
    delete window.__t3ActivityTelemetry;
  };
}
