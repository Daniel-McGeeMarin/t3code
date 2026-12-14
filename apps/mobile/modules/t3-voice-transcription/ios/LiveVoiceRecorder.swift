import AVFoundation
import ExpoModulesCore
import Foundation

internal final class LiveVoiceRecorder: SharedObject {
  let id = UUID().uuidString
  private let lock = NSLock()
  private var engine: AVAudioEngine?
  private var converter: AVAudioConverter?
  private var targetFormat: AVAudioFormat?
  private var fileURL: URL?
  private var audioFile: AVAudioFile?
  private var streamPcm = false
  private var isRecordingState = false
  private var totalBytes: Int64 = 0
  private var meteringDb: Double = -160.0
  private var pcmBuffer = Data()

  var uri: String? {
    lock.lock()
    defer { lock.unlock() }
    return fileURL?.absoluteString
  }

  func setStreamPcm(_ enabled: Bool) {
    lock.lock()
    streamPcm = enabled
    lock.unlock()
  }

  func prepare() throws {
    stopEngine(emitFinished: false, error: nil)
    let engine = AVAudioEngine()
    let inputNode = engine.inputNode
    let inputFormat = inputNode.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      throw NSError(
        domain: "T3VoiceTranscription",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "The microphone could not prepare."]
      )
    }
    guard
      let target = AVAudioFormat(
        commonFormat: .pcmFormatInt16,
        sampleRate: 16_000,
        channels: 1,
        interleaved: true
      ),
      let converter = AVAudioConverter(from: inputFormat, to: target)
    else {
      throw NSError(
        domain: "T3VoiceTranscription",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "Could not configure live audio converter."]
      )
    }
    let url = FileManager.default.temporaryDirectory
      .appendingPathComponent("dictation-live-\(UUID().uuidString).wav")
    let file = try AVAudioFile(
      forWriting: url,
      settings: target.settings,
      commonFormat: .pcmFormatInt16,
      interleaved: true
    )

    lock.lock()
    self.engine = engine
    self.converter = converter
    self.targetFormat = target
    self.fileURL = url
    self.audioFile = file
    self.totalBytes = 0
    self.meteringDb = -160.0
    self.pcmBuffer.removeAll(keepingCapacity: true)
    self.isRecordingState = false
    lock.unlock()
  }

  func record() throws {
    lock.lock()
    guard let engine = self.engine,
      let converter = self.converter,
      let target = self.targetFormat
    else {
      lock.unlock()
      throw NSError(
        domain: "T3VoiceTranscription",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "The microphone is not prepared."]
      )
    }
    lock.unlock()

    let inputNode = engine.inputNode
    let inputFormat = inputNode.outputFormat(forBus: 0)
    let bufferSize: AVAudioFrameCount = max(1024, AVAudioFrameCount(inputFormat.sampleRate * 0.1))
    inputNode.removeTap(onBus: 0)
    inputNode.installTap(onBus: 0, bufferSize: bufferSize, format: inputFormat) {
      [weak self] buffer, _ in
      self?.handleInputBuffer(buffer, converter: converter, target: target)
    }
    engine.prepare()
    try engine.start()

    lock.lock()
    isRecordingState = true
    lock.unlock()
  }

  func stop() {
    stopEngine(emitFinished: true, error: nil)
  }

  func status() -> [String: Any?] {
    lock.lock()
    let canRecord = engine != nil
    let recording = isRecordingState
    let bytes = totalBytes
    let metering = meteringDb
    let currentUrl = fileURL?.absoluteString
    lock.unlock()
    return [
      "canRecord": canRecord,
      "isRecording": recording,
      "durationMillis": bytes / 32,
      "fileSize": bytes,
      "metering": metering,
      "mediaServicesDidReset": false,
      "url": currentUrl,
    ]
  }

  func inputs() -> [[String: Any]] {
    let available = AVAudioSession.sharedInstance().availableInputs ?? []
    return available.map { port in
      [
        "uid": port.uid,
        "name": port.portName,
        "type": port.portType.rawValue,
      ]
    }
  }

  func setInput(_ uid: String) throws {
    let session = AVAudioSession.sharedInstance()
    guard let port = session.availableInputs?.first(where: { $0.uid == uid }) else {
      throw NSError(
        domain: "T3VoiceTranscription",
        code: 4,
        userInfo: [NSLocalizedDescriptionKey: "The preferred microphone is disconnected."]
      )
    }
    try session.setPreferredInput(port)
  }

  private func handleInputBuffer(
    _ inputBuffer: AVAudioPCMBuffer,
    converter: AVAudioConverter,
    target: AVAudioFormat
  ) {
    let ratio = target.sampleRate / inputBuffer.format.sampleRate
    let capacity = max(1, AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 16)
    guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else {
      return
    }
    var consumed = false
    var conversionError: NSError?
    let status = converter.convert(to: outputBuffer, error: &conversionError) { _, outStatus in
      if consumed {
        outStatus.pointee = .noDataNow
        return nil
      }
      consumed = true
      outStatus.pointee = .haveData
      return inputBuffer
    }
    guard status != .error, conversionError == nil, outputBuffer.frameLength > 0,
      let channelData = outputBuffer.int16ChannelData
    else {
      return
    }
    let samples = channelData[0]
    let frameCount = Int(outputBuffer.frameLength)
    let byteCount = frameCount * MemoryLayout<Int16>.size
    var peak: Int32 = 0
    for i in 0..<frameCount {
      let value = abs(Int32(samples[i]))
      if value > peak { peak = value }
    }
    let db = peak == 0 ? -160.0 : 20.0 * log10(Double(peak) / 32768.0)
    let chunkData = Data(bytes: samples, count: byteCount)

    var chunkToEmit: Data?
    lock.lock()
    let recording = isRecordingState
    let streaming = streamPcm
    let file = audioFile
    if recording {
      totalBytes += Int64(byteCount)
      meteringDb = db
      if streaming {
        pcmBuffer.append(chunkData)
        if pcmBuffer.count >= 6400 {
          chunkToEmit = pcmBuffer
          pcmBuffer = Data()
        }
      }
    }
    lock.unlock()

    if recording {
      try? file?.write(from: outputBuffer)
      if let payload = chunkToEmit {
        emit("pcmChunk", ["id": id, "data": payload.base64EncodedString()])
      }
    }
  }

  private func stopEngine(emitFinished: Bool, error: Error?) {
    lock.lock()
    let activeEngine = engine
    let wasRecording = isRecordingState
    let trailing = streamPcm && !pcmBuffer.isEmpty ? pcmBuffer : nil
    let currentUrl = fileURL?.absoluteString
    isRecordingState = false
    engine = nil
    converter = nil
    targetFormat = nil
    audioFile = nil
    pcmBuffer.removeAll(keepingCapacity: false)
    lock.unlock()

    if let activeEngine {
      activeEngine.inputNode.removeTap(onBus: 0)
      if activeEngine.isRunning {
        activeEngine.stop()
      }
    }
    if let trailing {
      emit("pcmChunk", ["id": id, "data": trailing.base64EncodedString()])
    }
    if emitFinished && wasRecording {
      emit(
        "recordingStatusUpdate",
        [
          "id": id,
          "isFinished": true,
          "hasError": error != nil,
          "error": error?.localizedDescription as Any,
          "url": currentUrl as Any,
        ]
      )
    }
  }

  deinit {
    stopEngine(emitFinished: false, error: nil)
  }
}
