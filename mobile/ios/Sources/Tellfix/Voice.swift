#if os(iOS)
  import AVFoundation
  import SwiftUI

  @MainActor
  final class Voice: NSObject, ObservableObject, AVAudioRecorderDelegate {
    static var available: Bool {
      guard
        let description = Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription")
          as? String
      else { return false }
      return !description.trimmed.isEmpty
    }

    @Published var audio: Data?
    @Published var error: String?
    @Published private(set) var busy = false
    @Published private(set) var recording = false
    private var recorder: AVAudioRecorder?
    private var original:
      (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    private var file: URL?
    private var permission: Task<Void, Never>?

    func record() {
      guard Self.available, !busy else { return }
      error = nil
      busy = true
      permission = Task {
        let session = AVAudioSession.sharedInstance()
        let allowed: Bool
        if #available(iOS 17, *) {
          allowed = await AVAudioApplication.requestRecordPermission()
        } else {
          allowed = await withCheckedContinuation { continuation in
            // Called on a queue of the system's, so it can't be the main actor's.
            session.requestRecordPermission { @Sendable in continuation.resume(returning: $0) }
          }
        }
        guard !Task.isCancelled else { return }
        guard allowed else {
          error = "Allow microphone access in Settings to record a voice note."
          busy = false
          return
        }
        do {
          original = (session.category, session.mode, session.categoryOptions)
          try session.setCategory(.record, mode: .default)
          try session.setActive(true)
          let path = FileManager.default.temporaryDirectory.appendingPathComponent(
            UUID().uuidString + ".m4a")
          file = path
          let recorder = try AVAudioRecorder(
            url: path,
            settings: [
              AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100,
              AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64000,
            ])
          self.recorder = recorder
          recorder.delegate = self
          guard recorder.record(forDuration: 120) else {
            throw UploadError("Could not start recording.")
          }
          recording = true
        } catch {
          self.error = error.localizedDescription
          cancel()
        }
      }
    }

    func stop() { recorder?.stop() }

    nonisolated func audioRecorderDidFinishRecording(
      _ recorder: AVAudioRecorder, successfully flag: Bool
    ) {
      let path = recorder.url
      Task { @MainActor in
        guard file == path else { return }
        audio = flag ? try? Data(contentsOf: path) : nil
        if audio == nil { error = "Could not save the voice note." }
        cancel()
      }
    }

    func cancel() {
      permission?.cancel()
      permission = nil
      recorder?.delegate = nil
      recorder?.stop()
      recorder = nil
      if let file { try? FileManager.default.removeItem(at: file) }
      file = nil
      if let original {
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(original.0, mode: original.1, options: original.2)
        self.original = nil
      }
      recording = false
      busy = false
    }
  }
#endif
