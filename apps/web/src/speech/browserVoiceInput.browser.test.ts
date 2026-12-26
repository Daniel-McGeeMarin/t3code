import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { VoiceInputController } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type EnvironmentSpeechStatus,
} from "@t3tools/contracts/speech";
import { decodeSpeechPcmRequest } from "@t3tools/shared/speech";
import { expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../../test/render";
import { createBrowserPcmCapture } from "./browserPcmCapture";
import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";

vi.mock("../connection/runtime", async () => {
  const [{ Atom }, { layerRemoteHttpClient }] = await Promise.all([
    import("effect/reactivity"),
    import("@t3tools/client-runtime/rpc"),
  ]);
  return {
    connectionAtomRuntime: Atom.runtime(
      layerRemoteHttpClient((input, init) => globalThis.fetch(input, init)),
    ),
  };
});

function capture() {
  let receive: ((event: { data: Float32Array | "stopped" }) => void) | undefined;
  const stopTrack = vi.fn();
  const resources = new DisposableStack();
  resources.use(
    stubGlobal(
      "AudioContext",
      class extends EventTarget {
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource() {
          return { connect() {} };
        }
        resume = async () => {};
        close = async () => {};
      },
    ),
  );
  resources.use(
    stubGlobal(
      "AudioWorkletNode",
      class {
        port = {
          set onmessage(handler: typeof receive) {
            receive = handler;
          },
          postMessage(message: string) {
            if (message === "stop") receive?.({ data: "stopped" });
          },
          close() {},
        };
        connect() {}
        disconnect() {}
      },
    ),
  );
  const media = {
    getTracks: () => [{ stop: stopTrack, addEventListener() {} }],
  } as unknown as MediaStream;
  const getUserMedia = resources.use(
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(media),
  );
  return {
    feed: (data: Float32Array) => receive?.({ data }),
    stopTrack,
    media,
    getUserMedia,
    [Symbol.dispose]: () => resources.dispose(),
  };
}

const target = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("remote-transcription"),
  label: "Remote transcription",
  connectionId: "remote",
});
const prepared = {
  environmentId: target.environmentId,
  label: target.label,
  target,
  httpBaseUrl: "https://transcription.example.test",
  socketUrl: "wss://transcription.example.test/ws",
  httpAuthorization: { _tag: "Bearer" as const, token: "audio-grant" },
};
const status = {
  supported: true,
  state: "ready",
  modelId: "native-streaming",
  model: "Native streaming",
  size: 1,
  supportsStreaming: true,
  supportsBufferedStreaming: true,
  supportsTranslation: true,
  languages: ["en", "fr"],
  supportsLanguageDetection: false,
  acceleration: "cpu",
  modelUnloadTimeout: "never",
  gpuDevices: [],
  benchmarkTier: "cpu",
} satisfies EnvironmentSpeechStatus;

it("retains all PCM until stop, retries batch audio, and captures preferences before status resolves", async () => {
  using microphone = capture();
  let streaming = false;
  let options = { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "fr" };
  const requests: Array<{ pcm: Uint8Array; options: typeof options }> = [];
  let resolveStatus!: (response: Response) => void;
  const pendingStatus = new Promise<Response>((resolve) => {
    resolveStatus = resolve;
  });
  const fetch = globalThis.fetch;
  using _network = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url === `${prepared.httpBaseUrl}/api/voice/status`)
      return (await pendingStatus).clone();
    if (request.url === `${prepared.httpBaseUrl}/api/voice/transcribe`) {
      expect(request.headers.get("authorization")).toBe("Bearer audio-grant");
      requests.push(decodeSpeechPcmRequest(new Uint8Array(await request.arrayBuffer())));
      return requests.length === 1
        ? new Response(null, { status: 503 })
        : Response.json({ text: "bonjour" });
    }
    return fetch(input, init);
  });
  const onError = vi.fn();
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    hasAudioConsent: () => true,
    getStreamingEnabled: () => streaming,
    getTranscriptionOptions: () => options,
    getMicrophoneId: () => "",
    onLevel() {},
    onText() {},
    onError,
  });
  const commitDraft = vi.fn();
  const controller = new VoiceInputController({
    recorder: platform.recorder,
    retryFailedRecording: true,
    getTranscriber: () => platform.transcriber,
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: async () => platform.cancelRecording(),
    deleteRecording: platform.deleteRecording,
    readDraft: () => ({
      ownerKey: "draft",
      text: "",
      selection: { start: 0, end: 0 },
      revision: 0,
    }),
    commitDraft,
    onStateChange() {},
  });
  using _controller = { [Symbol.dispose]: () => controller.dispose() };
  const start = controller.start();
  await vi.waitFor(() => expect(_network).toHaveBeenCalled());
  streaming = true;
  options = { ...options, speechLanguage: "en" };
  await start;
  expect(controller.currentState.phase).toBe("recording");
  microphone.feed(new Float32Array([0.1, 0.2]));
  microphone.feed(new Float32Array([0.3]));
  expect(requests).toHaveLength(0);
  const stop = controller.stop();
  await vi.waitFor(() => expect(microphone.stopTrack).toHaveBeenCalledOnce());
  resolveStatus(Response.json(status));
  await stop;
  expect(controller.currentState.phase).toBe("error");
  expect(platform.recorder.uri).not.toBeNull();
  await controller.start();
  expect(controller.currentState.phase).toBe("idle");
  expect(commitDraft).toHaveBeenCalledExactlyOnceWith(
    "bonjour",
    { start: 7, end: 7 },
    expect.any(Function),
  );
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect([...new Float32Array(request.pcm.slice().buffer)]).toEqual([
      Math.fround(0.1),
      Math.fround(0.2),
      Math.fround(0.3),
    ]);
    expect(request.options.speechLanguage).toBe("fr");
  }
  expect(platform.recorder.uri).toBeNull();
  expect(microphone.stopTrack).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
  streaming = false;
  await controller.start();
  microphone.feed(new Float32Array([0.4]));
  controller.cancel();
  await vi.waitFor(() => expect(microphone.stopTrack).toHaveBeenCalledTimes(2));
  expect(requests).toHaveLength(2);
  expect(platform.recorder.uri).toBeNull();
});

it("streams the opening audio in order when the destination becomes ready during capture", async () => {
  using microphone = capture();
  const feed = vi.fn();
  const finish = vi.fn(async () => "hello");
  const ready = Promise.withResolvers<void>();
  const platform = createBrowserPcmCapture(
    {
      getMicrophoneId: () => "",
      onLevel() {},
      onError() {},
    },
    async () => {
      await ready.promise;
      return { locale: "en", streaming: { feed, finish }, transcribe: async () => "" };
    },
  );
  const abort = new AbortController();
  using _abort = {
    [Symbol.dispose]: () => {
      abort.abort();
      platform.cancelRecording();
    },
  };
  const transcription = await platform.transcriber.prepare({ signal: abort.signal });
  await platform.recorder.prepareToRecordAsync(abort.signal);
  platform.recorder.record();
  const opening = new Float32Array([0.1]);
  const continuing = new Float32Array([0.2]);
  microphone.feed(opening);
  expect(feed).not.toHaveBeenCalled();
  ready.resolve();
  await vi.waitFor(() => expect(feed).toHaveBeenCalledExactlyOnceWith(opening));
  microphone.feed(continuing);
  await platform.recorder.stop();
  expect(feed.mock.calls).toEqual([[opening], [continuing]]);
  expect(platform.recorder.uri).not.toBeNull();
  platform.deleteRecording(platform.recorder.uri!);
  await expect(transcription.streaming?.finish({ signal: abort.signal })).resolves.toBe("hello");
});

it.each([
  { native: true, enabled: true, buffered: true, live: true },
  { native: true, enabled: true, buffered: true, live: false, offline: true },
  { native: true, enabled: false, buffered: true, live: false },
  { native: false, enabled: false, buffered: true, live: true },
  { native: false, enabled: false, buffered: false, live: false },
])(
  "selects the destination model's processing path and streams only once audio flows: %j",
  async ({ native, enabled, buffered, live, offline = false }) => {
    using microphone = capture();
    const prompt = Promise.withResolvers<MediaStream>();
    microphone.getUserMedia.mockReturnValueOnce(prompt.promise);
    const onStatus = vi.fn();
    const sockets: string[] = [];
    using _socket = stubGlobal(
      "WebSocket",
      class extends EventTarget {
        constructor(url: string) {
          super();
          sockets.push(url);
        }
        close() {}
      },
    );
    using _network = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith("/api/voice/status"))
        return Response.json({
          ...status,
          supportsStreaming: native,
          supportsBufferedStreaming: buffered,
        });
      if (request.url.includes("/api/auth/websocket-ticket/")) {
        if (offline) throw new TypeError("Network offline");
        return Response.json({ ticket: "stream-ticket", expiresAt: "2030-01-01T00:00:00.000Z" });
      }
      throw new Error(`Unexpected request: ${request.url}`);
    });
    const abort = new AbortController();
    const platform = createBrowserVoiceInputPlatform({
      prepared,
      hasAudioConsent: () => true,
      getStatusListener: () => onStatus,
      getStreamingEnabled: () => enabled,
      getTranscriptionOptions: () => ({
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechTranslateToEnglish: true,
        speechLanguage: "fr",
      }),
      getMicrophoneId: () => "",
      onLevel() {},
      onText() {},
      onError() {},
    });
    using _abort = {
      [Symbol.dispose]: () => {
        abort.abort();
        platform.cancelRecording();
      },
    };
    const transcription = await platform.transcriber.prepare({ signal: abort.signal });
    const preparing = platform.recorder.prepareToRecordAsync(abort.signal);
    await vi.waitFor(() => expect(onStatus).toHaveBeenCalledOnce());
    // An unanswered microphone prompt can outlast the environment's 15 second idle timeout.
    expect(sockets).toEqual([]);
    prompt.resolve(microphone.media);
    await preparing;
    platform.recorder.record();
    await vi.waitFor(() =>
      expect(transcription.locale).toBe(native && enabled && !offline ? "fr" : "en"),
    );
    expect(Boolean(transcription.streaming)).toBe(live);
    expect(sockets).toEqual(
      live ? ["wss://transcription.example.test/ws/voice?wsTicket=stream-ticket"] : [],
    );
  },
);

it.each(["recording", "finishing"] as const)(
  "recovers the complete local recording after a transport drop while %s",
  async (phase) => {
    using microphone = capture();
    const opened = Promise.withResolvers<EventTarget>();
    const sent = Promise.withResolvers<void>();
    using _socket = stubGlobal(
      "WebSocket",
      class extends EventTarget {
        constructor() {
          super();
          opened.resolve(this);
        }
        send(data: string | Uint8Array) {
          if (typeof data !== "string") sent.resolve();
          else if (data.includes('"finish"')) this.dispatchEvent(new Event("error"));
        }
        close() {}
      },
    );
    const uploads: number[][] = [];
    const fetch = globalThis.fetch;
    using _network = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith("/api/voice/status")) return Response.json(status);
      if (request.url.includes("/api/auth/websocket-ticket/"))
        return Response.json({ ticket: "ticket", expiresAt: "2030-01-01T00:00:00.000Z" });
      if (request.url.endsWith("/api/voice/transcribe")) {
        const { pcm } = decodeSpeechPcmRequest(new Uint8Array(await request.arrayBuffer()));
        uploads.push([...new Float32Array(pcm.slice().buffer)]);
        if (phase === "recording" && uploads.length === 1)
          return new Response(null, { status: 503 });
        return Response.json({ text: "one two three" });
      }
      return fetch(input, init);
    });
    const onError = vi.fn();
    let draft = "before";
    const platform = createBrowserVoiceInputPlatform({
      prepared,
      hasAudioConsent: () => true,
      getStreamingEnabled: () => true,
      getTranscriptionOptions: () => DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      getMicrophoneId: () => "",
      onLevel() {},
      onText: (preview) => controller.updateLiveTranscript(preview),
      onError,
    });
    const controller = new VoiceInputController({
      recorder: platform.recorder,
      retryFailedRecording: true,
      getTranscriber: () => platform.transcriber,
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      configureRecording: async () => {},
      releaseRecording: async () => platform.cancelRecording(),
      deleteRecording: platform.deleteRecording,
      readDraft: () => ({
        ownerKey: "draft",
        text: draft,
        selection: { start: draft.length, end: draft.length },
      }),
      commitDraft: (text) => {
        draft = text;
      },
      onStateChange() {},
    });
    using _controller = { [Symbol.dispose]: () => controller.dispose() };
    await controller.start();
    microphone.feed(new Float32Array([0.25]));
    const socket = await opened.promise;
    socket.dispatchEvent(new Event("open"));
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "ready" }) }));
    await sent.promise;
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "update",
          revision: 1,
          text: { committed: "one", tentative: "too" },
        }),
      }),
    );
    expect(draft).toBe("before one too");
    if (phase === "recording") socket.dispatchEvent(new Event("close"));
    microphone.feed(new Float32Array([0.5, 0.75]));
    expect(controller.currentState.phase).toBe("recording");
    expect(microphone.stopTrack).not.toHaveBeenCalled();
    expect(draft).toBe("before one too");
    await controller.stop();
    if (phase === "recording") {
      expect(controller.currentState.errorAction).toBe("retry");
      await controller.start();
    }
    expect(uploads).toHaveLength(phase === "recording" ? 2 : 1);
    for (const upload of uploads) expect(upload).toEqual([0.25, 0.5, 0.75]);
    expect(microphone.stopTrack).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(controller.currentState.phase).toBe("idle");
    expect(draft).toBe("before one two three");
    expect(platform.recorder.uri).toBeNull();
  },
);
