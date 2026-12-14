import { requireOptionalNativeModule } from "expo";
import { AudioModule, type RecorderState, type RecordingStatus } from "expo-audio";
import type { NativeVoiceRecorder } from "../features/voice-input/lazyVoiceRecorder";

type NativeLiveRecorderModule = {
  readonly LiveVoiceRecorder?: new () => NativeVoiceRecorder<RecordingStatus, RecorderState>;
};

const native = requireOptionalNativeModule<NativeLiveRecorderModule>("T3VoiceTranscription");

export function createVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
) {
  return new AudioModule.AudioRecorder(options);
}

export function createEnvironmentVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
) {
  if (native?.LiveVoiceRecorder) {
    const recorder = new native.LiveVoiceRecorder();
    if (typeof recorder.setStreamPcm === "function") {
      recorder.setStreamPcm(true);
      return recorder;
    }
    recorder.release();
  }
  return new AudioModule.AudioRecorder(options);
}

export function supportsLivePcmStreaming(): boolean {
  return typeof native?.LiveVoiceRecorder === "function";
}
