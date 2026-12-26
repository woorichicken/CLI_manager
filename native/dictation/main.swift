// climanager-dictation — on-device speech to text for the Chat view's mic button (macOS only).
//
// The app's main process runs this as a child and reads one JSON object per line from stdout:
//
//   climanager-dictation status            → {"type":"status", "supported", "onDevice", "locale", "speech", "mic"}
//   climanager-dictation locales           → {"type":"locales", "systemLocale", "locales":[{"id","label"}, …]} (on-device only)
//   climanager-dictation listen            → {"type":"listening"} · {"type":"partial","text"} · {"type":"final","text"}
//                                             or {"type":"error","code","message"}; "stop" on stdin (or EOF) ends it
//                        [--audio-out <path>] also writes what the microphone heard to <path> (WAV) — the
//                                             dictation log's "Also keep audio" (src/main/DictationLog.ts)
//   climanager-dictation accumulate        → for the tests: reads {"text","end"} lines (recognizer results) on
//                                             stdin and prints {"text"} — the running text (Transcript.swift)
//
// `text` is always the whole run so far: after a pause the recognizer starts its result over with
// only the new words, and Transcript.swift keeps what came before (BRIEF-add1, 11-09).
//
// Why a separate program: Electron has no speech recognizer of its own (Chromium's Web Speech API
// calls Google's servers with keys Electron does not ship). Apple's SFSpeechRecognizer is native-only.
//
// Audio never leaves the Mac: `requiresOnDeviceRecognition` is set, and a Mac that cannot recognize
// the language on the device reports `onDevice: false` — the app then hides the button instead of
// falling back to Apple's servers.
//
// Permissions belong to the app that launched this (macOS's "responsible process"): the app's
// Info.plist carries NSSpeechRecognitionUsageDescription and NSMicrophoneUsageDescription. Without
// them macOS kills this process (SIGABRT) the moment it asks — main reports that as `permission_setup`.

import AVFoundation
import Foundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)

/** One listening run is cut off after this long, so a forgotten mic does not stay open. */
let maxListenSeconds: Double = 300
/** After "stop", how long to wait for the recognizer's last result before giving what it has. */
let finalWaitSeconds: Double = 4

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line)
    fflush(stdout)
}

func fail(_ code: String, _ message: String) -> Never {
    emit(["type": "error", "code": code, "message": message])
    exit(2)
}

func speechStatus() -> String {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "notDetermined"
    }
}

func micStatus() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "notDetermined"
    }
}

let arguments = CommandLine.arguments

// No recognizer, no microphone: the accumulation rule alone, for T106 (tests/terminal/fixtures/dictation-transcript-cases.json).
if arguments.count > 1 && arguments[1] == "accumulate" {
    var transcript = Transcript()
    while let line = readLine() {
        guard let data = line.data(using: .utf8),
              let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        transcript.add(raw["text"] as? String ?? "", utteranceEnd: raw["end"] as? Bool ?? false)
        emit(["text": transcript.text])
    }
    exit(0)
}

let command = arguments.count > 1 ? arguments[1] : "status"

if command == "locales" {
    let current = Locale.current
    var seen = Set<String>()
    var items: [[String: String]] = []
    for locale in SFSpeechRecognizer.supportedLocales() {
        let id = locale.identifier
        guard !id.isEmpty, seen.insert(id).inserted else { continue }
        guard let candidate = SFSpeechRecognizer(locale: locale), candidate.supportsOnDeviceRecognition else { continue }
        let label = current.localizedString(forIdentifier: id)
            ?? Locale(identifier: id).localizedString(forIdentifier: id)
            ?? id
        items.append(["id": id, "label": label])
    }
    items.sort { ($0["label"] ?? "").localizedCaseInsensitiveCompare($1["label"] ?? "") == .orderedAscending }
    emit([
        "type": "locales",
        "systemLocale": SFSpeechRecognizer()?.locale.identifier ?? "",
        "locales": items
    ])
    exit(0)
}

// The language the Mac is set to, or an explicit `--locale <id>` from Settings › Chat › Dictation language.
var localeId: String? = nil
if let index = arguments.firstIndex(of: "--locale"), index + 1 < arguments.count { localeId = arguments[index + 1] }
let recognizer: SFSpeechRecognizer? = localeId.map { SFSpeechRecognizer(locale: Locale(identifier: $0)) } ?? SFSpeechRecognizer()

if command == "status" {
    emit([
        "type": "status",
        "supported": recognizer != nil,
        "onDevice": recognizer?.supportsOnDeviceRecognition ?? false,
        "locale": recognizer?.locale.identifier ?? "",
        "speech": speechStatus(),
        "mic": micStatus()
    ])
    exit(0)
}

guard command == "listen" else { fail("usage", "Unknown command: \(command)") }
guard let recognizer, recognizer.supportsOnDeviceRecognition else {
    let reason = localeId.map { "This Mac cannot recognize speech on the device for \($0)." }
        ?? "This Mac cannot recognize speech on the device for its language."
    fail("unsupported", reason)
}

// ---- permissions (each asks once; the answer is remembered by macOS) ---------------------------
if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
    let asked = DispatchSemaphore(value: 0)
    SFSpeechRecognizer.requestAuthorization { _ in asked.signal() }
    asked.wait()
}
guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
    fail("speech_denied", "Speech Recognition is off for CLI Manager. Turn it on in System Settings › Privacy & Security › Speech Recognition.")
}
if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
    let asked = DispatchSemaphore(value: 0)
    AVCaptureDevice.requestAccess(for: .audio) { _ in asked.signal() }
    asked.wait()
}
guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
    fail("mic_denied", "The microphone is off for CLI Manager. Turn it on in System Settings › Privacy & Security › Microphone.")
}

// ---- listening ---------------------------------------------------------------------------------
// AVCaptureSession, not AVAudioEngine: with a Bluetooth headset as the input (16 kHz HFP) the engine
// started without error and its tap never ran — 0 buffers, connected to the mixer or not (11-09 실측).
// A capture session follows the Mac's chosen input like any recording app does.
let request = SFSpeechAudioBufferRecognitionRequest()
request.requiresOnDeviceRecognition = true
request.shouldReportPartialResults = true
if #available(macOS 13, *) { request.addsPunctuation = true }

guard let device = AVCaptureDevice.default(for: .audio) else { fail("no_microphone", "No microphone is connected.") }
let session = AVCaptureSession()
do {
    let deviceInput = try AVCaptureDeviceInput(device: device)
    guard session.canAddInput(deviceInput) else { fail("audio_failed", "Could not use the microphone \(device.localizedName).") }
    session.addInput(deviceInput)
} catch {
    fail("audio_failed", "Could not open the microphone: \(error.localizedDescription)")
}

// `--audio-out <path>`: the dictation log keeps the run's sound (main makes the folder 0700, the file is 0600).
var audioOutPath: String? = nil
if let index = arguments.firstIndex(of: "--audio-out"), index + 1 < arguments.count { audioOutPath = arguments[index + 1] }

/**
 * Writes the captured sound to a WAV file, in the format it arrives in (the first buffer decides).
 * A failure only loses the recording — never the dictation: it is logged to stderr and writing stops.
 */
final class AudioRecorder {
    private let url: URL
    private var file: AVAudioFile?
    private var failed = false
    init(path: String) { url = URL(fileURLWithPath: path) }

    func append(_ sampleBuffer: CMSampleBuffer) {
        if failed { return }
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer) else { return }
        let format = AVAudioFormat(cmAudioFormatDescription: description)
        let frames = AVAudioFrameCount(CMSampleBufferGetNumSamples(sampleBuffer))
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
        buffer.frameLength = frames
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(sampleBuffer, at: 0, frameCount: Int32(frames), into: buffer.mutableAudioBufferList)
        guard status == noErr else { return give("copy failed (\(status))") }
        do {
            if file == nil {
                let settings: [String: Any] = [
                    AVFormatIDKey: kAudioFormatLinearPCM,
                    AVSampleRateKey: format.sampleRate,
                    AVNumberOfChannelsKey: format.channelCount,
                    AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsFloatKey: false,
                    AVLinearPCMIsBigEndianKey: false
                ]
                file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
                chmod(url.path, 0o600)
            }
            try file?.write(from: buffer)
        } catch {
            give(error.localizedDescription)
        }
    }

    /** AVAudioFile writes the WAV header's sizes when it is released. */
    func close() { file = nil }

    private func give(_ reason: String) {
        failed = true
        file = nil
        FileHandle.standardError.write("audio-out: \(reason)\n".data(using: .utf8)!)
    }
}
let audioRecorder = audioOutPath.map { AudioRecorder(path: $0) }

/** Counts what arrives, for the once-a-second stderr line that tells "no sound" from "sound but no words". */
final class AudioSink: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private let lock = NSLock()
    private var buffers = 0
    private var loudest: Float = -160
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        request.appendAudioSampleBuffer(sampleBuffer)
        audioRecorder?.append(sampleBuffer)
        let level = connection.audioChannels.first?.averagePowerLevel ?? -160
        lock.lock(); buffers += 1; loudest = max(loudest, level); lock.unlock()
    }
    func sample() -> (Int, Float) {
        lock.lock(); defer { loudest = -160; lock.unlock() }
        return (buffers, loudest)
    }
}
let sink = AudioSink()
let output = AVCaptureAudioDataOutput()
output.setSampleBufferDelegate(sink, queue: DispatchQueue(label: "climanager.dictation.audio"))
guard session.canAddOutput(output) else { fail("audio_failed", "Could not read the microphone \(device.localizedName).") }
session.addOutput(output)
session.startRunning()

/** Everything heard so far — across pauses, where the recognizer's result starts over (Transcript.swift). */
var transcript = Transcript()
var stopping = false
var finished = false

/** Ends the run once: the last words as `final`, then exit. */
func finish(_ code: Int32) -> Never {
    if !finished {
        finished = true
        audioRecorder?.close()
        emit(["type": "final", "text": transcript.text])
    }
    exit(code)
}

func stopListening() {
    if stopping { return }
    stopping = true
    session.stopRunning()
    // the capture queue may still hold a buffer; the file is closed in finish()
    request.endAudio()
    // The recognizer usually answers within a second; never leave main waiting on it.
    DispatchQueue.main.asyncAfter(deadline: .now() + finalWaitSeconds) { finish(0) }
}

let task = recognizer.recognitionTask(with: request) { result, error in
    if let result {
        // macOS 14+: a result with metadata closes an utterance — what comes next is new words
        var utteranceEnd = false
        if #available(macOS 14, *) { utteranceEnd = result.speechRecognitionMetadata != nil }
        transcript.add(result.bestTranscription.formattedString, utteranceEnd: utteranceEnd)
        if result.isFinal { finish(0) }
        emit(["type": "partial", "text": transcript.text])
    }
    if let error {
        // Stopping with nothing said ends in "no speech detected": that is an empty result, not a failure.
        if stopping { finish(0) }
        emit(["type": "error", "code": "recognition_failed", "message": error.localizedDescription])
        exit(3)
    }
}
_ = task

emit(["type": "listening", "locale": recognizer.locale.identifier])
// `--debug` (main passes it when CLIMANAGER_DICTATION_DEBUG=1): which microphone, and once a second
// how much audio arrived and how loud — tells "no sound" from "sound but no words" (main logs stderr).
if arguments.contains("--debug") {
    FileHandle.standardError.write("input \(device.localizedName)\n".data(using: .utf8)!)
    // Once a second: did audio arrive, and how loud (dB) — tells "no sound" from "sound but no words".
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
        let (count, loudest) = sink.sample()
        FileHandle.standardError.write(String(format: "buffers=%d loudest=%.0fdB\n", count, loudest).data(using: .utf8)!)
    }
}

// "stop" (or main closing stdin, or main going away) ends the run.
Thread.detachNewThread {
    while let line = readLine() {
        if line.trimmingCharacters(in: .whitespaces) == "stop" { break }
    }
    DispatchQueue.main.async { stopListening() }
}
DispatchQueue.main.asyncAfter(deadline: .now() + maxListenSeconds) { stopListening() }

RunLoop.main.run()
