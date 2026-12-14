import { AudioModule } from "expo-audio";
import {
  createLiveVoiceRecorder,
  supportsLivePcmStreaming as supportsAndroidLivePcmStreaming,
} from "./voiceTranscription.android";

export function createVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
) {
  return createLiveVoiceRecorder(false) ?? new AudioModule.AudioRecorder(options);
}

export function createEnvironmentVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
) {
  return createLiveVoiceRecorder(true) ?? new AudioModule.AudioRecorder(options);
}

export function supportsLivePcmStreaming(): boolean {
  return supportsAndroidLivePcmStreaming();
}
