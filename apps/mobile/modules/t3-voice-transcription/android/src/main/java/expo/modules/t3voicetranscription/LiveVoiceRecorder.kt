package expo.modules.t3voicetranscription

import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.util.Base64
import androidx.annotation.RequiresApi
import expo.modules.audio.RecordingInputRoute
import expo.modules.audio.getMapFromDeviceInfo
import expo.modules.audio.recordingInputs
import expo.modules.audio.recordingInputUid
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.sharedobjects.SharedObject
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job

@RequiresApi(31)
internal class LiveVoiceRecorder(
  private val context: Context,
  appContext: AppContext,
  private val scope: CoroutineScope,
  private val onRelease: (String) -> Unit
) : SharedObject(appContext) {
  val id = UUID.randomUUID().toString()
  private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val route = RecordingInputRoute(manager)
  private var audio: AudioRecord? = null
  private var pipe: PcmPipe? = null
  private var output: PcmOutput? = null
  private var capture: LivePcmCapture? = null
  private var inputSelection: Job? = null
  private var inputCanceled = false
  private var inferenceStarted = false

  @Volatile private var streamPcm = false
  val uri: String? get() = capture?.file?.let { Uri.fromFile(it).toString() }

  fun setStreamPcm(enabled: Boolean) {
    streamPcm = enabled
  }

  @Suppress("TooGenericExceptionCaught") // Release native handles for every setup failure.
  fun prepare() {
    check(capture?.isRecording != true) { "Another voice recording is active." }
    capture?.abort()
    output?.close()
    pipe = null
    output = null
    inputCanceled = false
    inferenceStarted = false
    val capacity = maxOf(
      32000,
      AudioRecord.getMinBufferSize(
        16000,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      )
    )
    val recorder = AudioRecord.Builder()
      .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
      .setAudioFormat(
        AudioFormat.Builder().setSampleRate(16000)
          .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
      )
      .setBufferSizeInBytes(capacity)
      .build()
    try {
      check(recorder.state == AudioRecord.STATE_INITIALIZED) { "The microphone could not prepare." }
      val streaming = streamPcm
      val livePipe = if (streaming) null else PcmPipe.open()
      val pcmOutput: PcmOutput = livePipe ?: PcmEventOutput { chunk, count ->
        emit(
          "pcmChunk",
          mapOf(
            "id" to id,
            "data" to Base64.encodeToString(chunk, 0, count, Base64.NO_WRAP)
          )
        )
      }
      try {
        val file = File.createTempFile("dictation-live-", ".pcm", context.cacheDir)
        capture = LivePcmCapture(
          object : PcmCaptureSource {
            override val capacityBytes = capacity

            override fun start() {
              recorder.startRecording()
              check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                "The microphone could not start."
              }
            }

            override suspend fun read(buffer: ByteArray, blocking: Boolean) = recorder.read(
              buffer,
              0,
              buffer.size,
              if (blocking) AudioRecord.READ_BLOCKING else AudioRecord.READ_NON_BLOCKING
            )

            override fun stop() {
              if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) recorder.stop()
            }

            override fun release() {
              try {
                recorder.release()
              } finally {
                route.close()
              }
            }
          },
          file,
          pcmOutput,
          paced = !streaming
        )
        audio = recorder
        pipe = livePipe
        output = pcmOutput
      } catch (error: Throwable) {
        pcmOutput.close()
        throw error
      }
    } catch (error: Throwable) {
      recorder.release()
      throw error
    }
  }

  fun record() {
    val recording = requireNotNull(capture) { "The microphone is not prepared." }
    recording.start(scope, Double.POSITIVE_INFINITY) { error ->
      emit(
        "recordingStatusUpdate",
        mapOf(
          "id" to id,
          "isFinished" to true,
          "hasError" to (error != null),
          "error" to error?.message,
          "url" to Uri.fromFile(recording.file).toString()
        )
      )
    }
  }

  suspend fun stop() {
    val recording = capture
    val currentOutput = output
    try {
      val selection = synchronized(this) { inputSelection }
      selection?.cancel()
      selection?.join()
      recording?.stop()
      if (streamPcm && recording?.hasStarted == true) {
        runCatching { recording.awaitFinished() }
      }
    } finally {
      // Recognition can start after Stop and still needs the captured PCM pipe.
      if (recording?.hasStarted != true) currentOutput?.close()
    }
  }

  fun status() = mapOf(
    "canRecord" to (capture != null),
    "isRecording" to (capture?.isRecording == true),
    "durationMillis" to (capture?.bytes?.div(32) ?: 0),
    "fileSize" to (capture?.file?.length() ?: 0),
    "metering" to (capture?.metering ?: -160.0),
    "mediaServicesDidReset" to false,
    "url" to uri
  )

  fun inputs() = recordingInputs(manager).let { inputs ->
    inputs.map { getMapFromDeviceInfo(it, inputs) }
  }

  // Release the preferred route on cancellation as well as selection errors.
  @Suppress("TooGenericExceptionCaught")
  suspend fun setInput(uid: String) {
    val job = currentCoroutineContext().job
    synchronized(this) {
      check(!inputCanceled) { "Microphone selection was cancelled." }
      inputSelection = job
    }
    try {
      val inputs = recordingInputs(manager)
      val selected = inputs.firstOrNull { recordingInputUid(it, inputs) == uid }
        ?: error("The preferred microphone is disconnected.")
      route.select(selected)
      val routed = recordingInputs(manager)
      val source = routed.firstOrNull { it.isSource && recordingInputUid(it, routed) == uid }
        ?: error("The preferred microphone is disconnected.")
      check(audio?.setPreferredDevice(source) == true) { "Could not select the microphone." }
    } catch (error: Throwable) {
      route.close()
      throw error
    } finally {
      synchronized(this) { if (inputSelection === job) inputSelection = null }
    }
  }

  @Synchronized fun cancelInputSelection() {
    inputCanceled = true
    inputSelection?.cancel()
  }

  suspend fun transcribe(
    uri: String,
    client: MlKitSpeechClient,
    onUpdate: (committed: String, tentative: String) -> Unit = { _, _ -> }
  ): String {
    check(this.uri == uri && !inferenceStarted) { "The voice recording is no longer available." }
    inferenceStarted = true
    return client.transcribeLive(requireNotNull(capture), requireNotNull(pipe), onUpdate)
  }

  override fun sharedObjectDidRelease() {
    super.sharedObjectDidRelease()
    cancelInputSelection()
    capture?.abort()
    output?.close()
    onRelease(id)
  }
}

/** Batches ~200 ms (6,400 bytes at 16 kHz PCM16) before crossing the React Native bridge. */
private class PcmEventOutput(
  private val onChunk: (ByteArray, Int) -> Unit
) : PcmOutput {
  private val lock = Any()
  private val batch = ByteArray(6400)
  private var length = 0

  override suspend fun write(buffer: ByteArray, count: Int) {
    val ready = mutableListOf<ByteArray>()
    synchronized(lock) {
      var offset = 0
      while (offset < count) {
        val copy = minOf(count - offset, batch.size - length)
        System.arraycopy(buffer, offset, batch, length, copy)
        length += copy
        offset += copy
        if (length == batch.size) {
          ready.add(batch.copyOf(length))
          length = 0
        }
      }
    }
    for (chunk in ready) onChunk(chunk, chunk.size)
  }

  override fun finish() {
    val trailing = synchronized(lock) {
      if (length > 0) {
        batch.copyOf(length).also { length = 0 }
      } else {
        null
      }
    }
    if (trailing != null) onChunk(trailing, trailing.size)
  }

  override fun verifyConsumed() = Unit

  override fun close() = finish()
}
