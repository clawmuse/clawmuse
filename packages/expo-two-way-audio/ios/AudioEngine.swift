import AVFoundation
import Foundation
import UIKit

private final class InputTapResampler {
    private var converter: AVAudioConverter?

    func convertToTargetFormat(
        _ buffer: AVAudioPCMBuffer,
        targetFormat: AVAudioFormat
    ) -> AVAudioPCMBuffer? {
        if buffer.format.commonFormat == .pcmFormatFloat32,
           buffer.format.sampleRate == targetFormat.sampleRate,
           buffer.format.channelCount == targetFormat.channelCount,
           !buffer.format.isInterleaved {
            return buffer
        }

        if converter == nil || converter?.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: targetFormat)
        }
        guard let converter else { return nil }

        let ratio = targetFormat.sampleRate / max(1, buffer.format.sampleRate)
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else {
            return nil
        }

        var provided = false
        var conversionError: NSError?
        converter.convert(to: output, error: &conversionError) { _, status in
            if provided {
                status.pointee = .noDataNow
                return nil
            }
            provided = true
            status.pointee = .haveData
            return buffer
        }
        if let conversionError {
            print("Could not convert microphone buffer: \(conversionError.localizedDescription)")
            return nil
        }
        return output.frameLength > 0 ? output : nil
    }
}

class AudioEngine {
    private let stateLock = NSRecursiveLock()
    private let tapStateLock = NSLock()
    private var tapRecordingEnabled = false
    private var finalTapToken: UInt64?
    private let activeInputTaps = DispatchGroup()
    private let inputBufferLock = NSLock()
    private var drainToken: UInt64 = 0
    private var drainCompletions: [() -> Void] = []

    private var avAudioEngine = AVAudioEngine()
    private var speechPlayer = AVAudioPlayerNode()
    private var engineConfigChangeObserver: Any?
    private var sessionInterruptionObserver: Any?
    private var mediaServicesResetObserver: Any?

    public private(set) var voiceIOFormat: AVAudioFormat
    public private(set) var isRecording = false
    public private(set) var isSessionActive = false
    private var isGraphConfigured = false
    private var voiceProcessingBypassed = false
    private var recordingRequested = false
    private var isInterrupted = false
    private var appDidBecomeActiveObserver: Any?
    private var secondaryAudioHintObserver: Any?
    /// Pending automatic capture resume after an interruption; see `scheduleCaptureResume`.
    private var captureResumeWorkItem: DispatchWorkItem?
    private var captureResumeAttempt = 0
    private static let captureResumeDelays: [TimeInterval] = [0, 0.5, 1, 2, 4, 8]

    public var onMicDataCallback: ((Data) -> Void)?
    public var onInputVolumeCallback: ((Float) -> Void)?
    public var onOutputVolumeCallback: ((Float) -> Void)?
    public var onAudioInterruptionCallback: ((String) -> Void)?

    private var inputBuffer = [Float](repeating: 0, count: 2048)
    private var outputBuffer = [Float](repeating: 0, count: 2048)
    private var inputBufferIndex = 0
    private var outputBufferIndex = 0

    /// Buffers scheduled on `speechPlayer` that have not finished rendering yet.
    ///
    /// `AVAudioPlayerNode.isPlaying` cannot answer "is audio still in flight": it stays true from
    /// `play()` until an explicit `stop()`/`pause()`, and draining every scheduled buffer does not
    /// clear it. Using it as the release guard meant the session was never handed back after the
    /// first spoken response. Decremented from the scheduling completion handler, which runs on an
    /// AVAudioEngine-internal thread, so all access goes through `playbackCountLock`.
    private var pendingPlaybackBuffers = 0
    private let playbackCountLock = NSLock()

    private var hasPendingPlayback: Bool {
        playbackCountLock.lock()
        defer { playbackCountLock.unlock() }
        return pendingPlaybackBuffers > 0
    }

    // The audio tap must never take stateLock. Graph teardown may already hold it
    // while waiting for the tap to return.
    private func beginInputTap() -> Bool {
        tapStateLock.lock()
        defer { tapStateLock.unlock() }
        guard tapRecordingEnabled else { return false }
        activeInputTaps.enter()
        if let token = finalTapToken {
            tapRecordingEnabled = false
            finalTapToken = nil
            scheduleDrainCompletion(token)
        }
        return true
    }

    private func scheduleDrainCompletion(_ token: UInt64) {
        activeInputTaps.notify(queue: .main) { [weak self] in
            guard let self else { return }
            self.stateLock.lock()
            defer { self.stateLock.unlock() }
            guard self.drainToken == token, !self.drainCompletions.isEmpty else { return }
            _ = self.toggleRecording(false)
        }
    }

    private func expireDrain(_ token: UInt64) {
        tapStateLock.lock()
        defer { tapStateLock.unlock() }
        guard finalTapToken == token else { return }
        tapRecordingEnabled = false
        finalTapToken = nil
        scheduleDrainCompletion(token)
    }

    // Capture one final hardware buffer, or finish after 250 ms if iOS stopped
    // supplying buffers. Deliver the marker only after all admitted taps emit PCM.
    func stopRecording(completion: @escaping () -> Void) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        recordingRequested = false
        cancelCaptureResume()
        if !drainCompletions.isEmpty {
            drainCompletions.append(completion)
            return true
        }
        guard isRecording else { return false }
        drainCompletions.append(completion)
        drainToken &+= 1
        let token = drainToken
        tapStateLock.lock()
        finalTapToken = token
        tapStateLock.unlock()
        if avAudioEngine.isRunning {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(250)) { [weak self] in
                self?.expireDrain(token)
            }
        } else {
            expireDrain(token)
        }
        return true
    }

    private func setRecordingActive(_ active: Bool) {
        isRecording = active
        tapStateLock.lock()
        tapRecordingEnabled = active
        tapStateLock.unlock()
    }

    enum AudioEngineError: Error {
        case audioFormatError
    }

    init() throws {
        avAudioEngine.attach(speechPlayer)

        guard let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1) else {
            throw AudioEngineError.audioFormatError
        }
        voiceIOFormat = format
        print("Voice IO format: \(String(describing: voiceIOFormat))")

        registerEngineConfigurationObserver()
        sessionInterruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main) { [weak self] notification in
                self?.handleAudioSessionInterruption(notification)
            }
        mediaServicesResetObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main) { [weak self] _ in
                self?.handleMediaServicesWereReset()
            }
        appDidBecomeActiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main) { [weak self] _ in
                self?.handleAppDidBecomeActive()
            }
        secondaryAudioHintObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.silenceSecondaryAudioHintNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main) { [weak self] notification in
                self?.handleSecondaryAudioHint(notification)
            }
    }

    deinit {
        if let observer = engineConfigChangeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = sessionInterruptionObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = mediaServicesResetObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = appDidBecomeActiveObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = secondaryAudioHintObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        captureResumeWorkItem?.cancel()
    }

    private func registerEngineConfigurationObserver() {
        if let observer = engineConfigChangeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        engineConfigChangeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: avAudioEngine,
            queue: .main) { [weak self] _ in
                self?.checkEngineIsRunning()
            }
    }

    private func rebuildAudioEngineGraph() {
        removeInstalledTapsIfNeeded()
        avAudioEngine.stop()
        resetPendingPlayback()
        avAudioEngine = AVAudioEngine()
        speechPlayer = AVAudioPlayerNode()
        avAudioEngine.attach(speechPlayer)
        isGraphConfigured = false
        registerEngineConfigurationObserver()
    }

    private func removeInstalledTapsIfNeeded() {
        guard isGraphConfigured else { return }
        avAudioEngine.inputNode.removeTap(onBus: 0)
        avAudioEngine.mainMixerNode.removeTap(onBus: 0)
        isGraphConfigured = false
    }

    @discardableResult
    func setupAudioSession() -> Bool {
        let session = AVAudioSession.sharedInstance()

        do {
            try session.setCategory(
                .playAndRecord,
                mode: .voiceChat,
                options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
            )
        } catch {
            print("Could not set the audio category: \(error.localizedDescription)")
            isSessionActive = false
            return false
        }

        do {
            try session.setPreferredSampleRate(voiceIOFormat.sampleRate)
        } catch {
            print("Could not set the preferred sample rate: \(error.localizedDescription)")
        }

        do {
            // Request before activation; hardware/routes may choose a different duration.
            try session.setPreferredIOBufferDuration(0.01)
        } catch {
            print("Could not request low-latency audio IO: \(error.localizedDescription)")
        }

        do {
            try session.setActive(true)
            isSessionActive = true
            print("Voice IO buffer duration: \(session.ioBufferDuration)")
            return true
        } catch {
            print("Could not set the audio session as active: \(error.localizedDescription)")
            isSessionActive = false
            return false
        }
    }

    @discardableResult
    func activateAudioSessionIfNeeded() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard !isInterrupted else { return false }

        let session = AVAudioSession.sharedInstance()
        let needsSessionSetup =
            !isSessionActive ||
            session.category != .playAndRecord ||
            session.mode != .voiceChat
        if needsSessionSetup && !setupAudioSession() {
            return false
        }
        return ensureEngineRunning()
    }

    /// Hand the audio session back to the system.
    ///
    /// `.playAndRecord` + `.voiceChat` does not mix, so while it is active the user's
    /// background music stays dead — including across backgrounding, because iOS
    /// re-asserts whatever category the app last set when it returns to the foreground.
    /// Releasing when we are neither capturing nor playing is what lets their music come
    /// back; `.notifyOthersOnDeactivation` is what tells the other app to resume, and
    /// dropping to `.ambient` means any implicit reactivation mixes instead of interrupting.
    func releaseAudioSession() {
        stateLock.lock()
        defer { stateLock.unlock() }
        // The native engine is a singleton shared by every JS-side engine wrapper, so it is the
        // only layer that knows whether *anything* is still using the session. Never release
        // while capture or playback is live — the JS callers each only see their own queue.
        guard isSessionActive, !isRecording, !recordingRequested, !hasPendingPlayback else { return }

        // Mark inactive before changing category so any resulting configuration-change
        // notification will not restart the engine and grab the session back.
        isSessionActive = false
        removeInstalledTapsIfNeeded()
        avAudioEngine.stop()

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(false, options: [.notifyOthersOnDeactivation])
        } catch {
            print("Could not deactivate the audio session: \(error.localizedDescription)")
        }
        do {
            try session.setCategory(.ambient, options: [.mixWithOthers])
        } catch {
            print("Could not reset the audio category: \(error.localizedDescription)")
        }
    }

    @discardableResult
    func setup() -> Bool {
        let input = avAudioEngine.inputNode
        do {
            try input.setVoiceProcessingEnabled(true)
        } catch {
            print("Could not enable voice processing: \(error)")
            isGraphConfigured = false
            return false
        }

        input.isVoiceProcessingBypassed = voiceProcessingBypassed
        input.isVoiceProcessingInputMuted = !isRecording

        let output = avAudioEngine.outputNode
        let mainMixer = avAudioEngine.mainMixerNode

        avAudioEngine.connect(speechPlayer, to: mainMixer, format: voiceIOFormat)
        avAudioEngine.connect(mainMixer, to: output, format: nil)

        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            print("Input node has invalid hardware format: \(inputFormat)")
            isGraphConfigured = false
            return false
        }

        // ~32 ms tap quantum across hardware sample rates (512 frames at 16 kHz, 1536 at 48 kHz).
        let tapBufferSize = AVAudioFrameCount(max(512, Int((inputFormat.sampleRate * 0.032).rounded())))
        let resampler = InputTapResampler()
        let targetFormat = voiceIOFormat

        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: tapBufferSize, format: nil) { [weak self] buffer, _ in
            // VoiceProcessing performs echo cancellation. Dropping capture during playback
            // also drops the user's interruption and stops the server VAD's audio clock.
            guard let self, self.beginInputTap() else { return }
            defer { self.activeInputTaps.leave() }
            guard let converted = resampler.convertToTargetFormat(buffer, targetFormat: targetFormat) else {
                return
            }
            self.processMicrophoneBuffer(converted)
            self.updateInputVolume()
        }

        let mixerFormat = mainMixer.outputFormat(forBus: 0)
        mainMixer.removeTap(onBus: 0)
        if mixerFormat.sampleRate > 0, mixerFormat.channelCount > 0 {
            mainMixer.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self] buffer, _ in
                self?.processOutputBuffer(buffer)
                self?.updateOutputVolume()
            }
        }

        avAudioEngine.prepare()
        isGraphConfigured = true
        return true
    }

    func processMicrophoneBuffer(_ buffer: AVAudioPCMBuffer) {
        guard let channelData = buffer.floatChannelData?[0] else {
            print("Error: Could not access channel data")
            return
        }

        let frameCount = Int(buffer.frameLength)
        guard frameCount > 0 else { return }
        var int16Samples = [Int16](repeating: 0, count: frameCount)

        // Convert float samples to Int16 and update input buffer for volume calculation
        inputBufferLock.lock()
        for i in 0..<frameCount {
            let floatSample = max(-1.0, min(1.0, channelData[i]))
            int16Samples[i] = Int16(floatSample * Float(Int16.max))

            inputBuffer[inputBufferIndex] = floatSample
            inputBufferIndex = (inputBufferIndex + 1) % inputBuffer.count
        }

        inputBufferLock.unlock()

        // Create Data object from Int16 samples
        let data = Data(bytes: int16Samples, count: frameCount * MemoryLayout<Int16>.size)

        // Send the data to the callback
        onMicDataCallback?(data)
    }

    func processOutputBuffer(_ buffer: AVAudioPCMBuffer) {
        guard let channelData = buffer.floatChannelData?[0] else {
            print("Error: Could not access channel data")
            return
        }

        let frameCount = Int(buffer.frameLength)

        // Update output buffer for volume calculation
        for i in 0..<frameCount {
            let floatSample = max(-1.0, min(1.0, channelData[i]))
            outputBuffer[outputBufferIndex] = floatSample
            outputBufferIndex = (outputBufferIndex + 1) % outputBuffer.count
        }
    }

    @discardableResult
    private func ensureEngineRunning() -> Bool {
        guard isSessionActive, !isInterrupted else { return false }
        if isGraphConfigured && avAudioEngine.isRunning {
            return true
        }
        if !isGraphConfigured {
            _ = setup()
        }
        if isGraphConfigured {
            do {
                try avAudioEngine.start()
                if avAudioEngine.isRunning {
                    return true
                }
            } catch {
                print("Could not start audio engine, rebuilding graph: \(error)")
            }
        }

        // Recover when category transitions (`.ambient` <-> `.playAndRecord`) or route/rate
        // changes invalidated the existing AVAudioEngine / VoiceProcessingIO state.
        rebuildAudioEngineGraph()
        guard setup() else { return false }
        do {
            try avAudioEngine.start()
            return avAudioEngine.isRunning
        } catch {
            print("Could not start rebuilt audio engine: \(error)")
            return false
        }
    }

    func playPCMData(_ pcmData: Data) {
        stateLock.lock()
        defer { stateLock.unlock() }

        if isInterrupted && !recordingRequested {
            isInterrupted = false
        }
        guard !isInterrupted, activateAudioSessionIfNeeded() else { return }

        guard let buffer = createBuffer(from: pcmData) else {
            print("Failed to create audio buffer")
            return
        }
        playbackCountLock.lock()
        pendingPlaybackBuffers += 1
        playbackCountLock.unlock()
        speechPlayer.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            guard let self = self else { return }
            self.playbackCountLock.lock()
            if self.pendingPlaybackBuffers > 0 {
                self.pendingPlaybackBuffers -= 1
            }
            self.playbackCountLock.unlock()
        }

        if !speechPlayer.isPlaying {
            speechPlayer.play()
        }
    }

    private func createBuffer(from data: Data) -> AVAudioPCMBuffer? {
        let frameCount = UInt32(data.count) / 2 // 16-bit input = 2 bytes per frame

        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                   sampleRate: 16000,
                                   channels: 1,
                                   interleaved: false)!

        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount) else {
            return nil
        }

        buffer.frameLength = frameCount

        data.withUnsafeBytes { (rawBufferPointer: UnsafeRawBufferPointer) in
            if let sourcePtr = rawBufferPointer.baseAddress?.assumingMemoryBound(to: Int16.self),
               let destPtr = buffer.floatChannelData?[0] {
                for i in 0..<Int(frameCount) {
                    destPtr[i] = Float(sourcePtr[i]) / Float(Int16.max)
                }
            }
        }

        return buffer
    }

    func bypassVoiceProcessing(_ bypass: Bool) {
        stateLock.lock()
        defer { stateLock.unlock() }
        voiceProcessingBypassed = bypass
        if isGraphConfigured {
            avAudioEngine.inputNode.isVoiceProcessingBypassed = bypass
        }
    }

    func toggleRecording(_ val: Bool) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }

        // An explicit discard or a new owner invalidates a queued timeout.
        let retired = drainCompletions
        if !retired.isEmpty {
            drainCompletions.removeAll()
            tapStateLock.lock()
            finalTapToken = nil
            tapStateLock.unlock()
        }
        defer { for completion in retired { completion() } }

        if !val {
            recordingRequested = false
            cancelCaptureResume()
            setRecordingActive(false)
            if isGraphConfigured {
                avAudioEngine.inputNode.isVoiceProcessingInputMuted = true
            }
            // Reset input buffer, so that volume levels report 0
            inputBufferLock.lock()
            inputBuffer = [Float](repeating: 0, count: 2048)
            inputBufferIndex = 0
            inputBufferLock.unlock()
            updateInputVolume()
            print("Recording stopped")
            return false
        }

        // Explicit start clears any stale interruption flag left behind when iOS never delivered
        // `.ended` while idle/suspended. A live system interruption still fails `setActive(true)`.
        isInterrupted = false
        recordingRequested = true

        if !activateAudioSessionIfNeeded() {
            Thread.sleep(forTimeInterval: 0.05)
            isSessionActive = false
            if !activateAudioSessionIfNeeded() {
                setRecordingActive(false)
                recordingRequested = false
                onAudioInterruptionCallback?("blocked")
                return false
            }
        }

        setRecordingActive(true)
        avAudioEngine.inputNode.isVoiceProcessingInputMuted = false
        print("Recording started")
        return true
    }

    func stopRecordingAndPlayer() {
        stateLock.lock()
        defer { stateLock.unlock() }
        _ = toggleRecording(false)
        stopPlayback()
        releaseAudioSession()
    }

    /// `stop()` discards whatever is still scheduled, so the pending count has to be cleared with
    /// it. Leaving it non-zero would block every later release.
    private func resetPendingPlayback() {
        playbackCountLock.lock()
        pendingPlaybackBuffers = 0
        playbackCountLock.unlock()
    }

    func resumeRecordingAndPlayer() {
        stateLock.lock()
        defer { stateLock.unlock() }
        let started = toggleRecording(true)
        if started && avAudioEngine.isRunning && hasPendingPlayback && !speechPlayer.isPlaying {
            speechPlayer.play()
        }
    }

    func tearDown() {
        stateLock.lock()
        defer { stateLock.unlock() }
        stopRecordingAndPlayer()
        removeInstalledTapsIfNeeded()
        avAudioEngine.stop()
    }

    var isPlaying: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return avAudioEngine.isRunning && speechPlayer.isPlaying
    }

    func stopPlayback() {
        stateLock.lock()
        defer { stateLock.unlock() }
        if avAudioEngine.isRunning || speechPlayer.isPlaying {
            speechPlayer.stop()
        }
        resetPendingPlayback()
        // Clear any scheduled buffers
        outputBuffer = [Float](repeating: 0, count: 2048)
        updateOutputVolume()
        print("Playback stopped")
    }

    func pausePlayback() {
        stateLock.lock()
        defer { stateLock.unlock() }
        if speechPlayer.isPlaying {
            speechPlayer.pause()
            print("Playback paused")
        }
    }

    func resumePlayback() {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard !isInterrupted, isSessionActive, avAudioEngine.isRunning else { return }
        if !speechPlayer.isPlaying {
            speechPlayer.play()
            print("Playback resumed")
        }
    }

    private func checkEngineIsRunning() {
        stateLock.lock()
        defer { stateLock.unlock() }
        // Starting the engine implicitly reactivates the audio session. Never do that while the
        // session is released, or a stray configuration-change notification (which releasing
        // itself can trigger, since it changes the category) would silently grab the user's
        // audio back and undo the release.
        guard isSessionActive, !isInterrupted else { return }
        if !avAudioEngine.isRunning {
            removeInstalledTapsIfNeeded()
            let running = ensureEngineRunning()
            if isRecording {
                if running {
                    avAudioEngine.inputNode.isVoiceProcessingInputMuted = false
                } else if recordingRequested {
                    setRecordingActive(false)
                    onAudioInterruptionCallback?("capture_paused")
                    scheduleCaptureResume(reset: true)
                }
            }
        }
    }

    private func handleAudioSessionInterruption(_ notification: Notification) {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let userInfo = notification.userInfo,
              let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }

        switch type {
        case .began:
            cancelCaptureResume()
            isInterrupted = true
            isSessionActive = false
            let wasActiveConversation = recordingRequested
            setRecordingActive(false)
            avAudioEngine.pause()
            if wasActiveConversation {
                if speechPlayer.isPlaying { speechPlayer.pause() }
                onAudioInterruptionCallback?("capture_paused")
            } else {
                stopPlayback()
            }
        case .ended:
            isInterrupted = false
            let optionsValue = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let options = AVAudioSession.InterruptionOptions(rawValue: optionsValue)
            // Stopping voice during an interruption must not reopen the microphone later.
            guard recordingRequested else { return }
            if options.contains(.shouldResume)
                || !AVAudioSession.sharedInstance().secondaryAudioShouldBeSilencedHint {
                scheduleCaptureResume(reset: true)
            } else {
                // Another app is playing now. Do not take its audio away; the conversation stays
                // open (JS keeps showing capture_paused) and resumes when that audio stops or the
                // user comes back to ClawMuse.
                print("Interruption ended without shouldResume while other audio plays; waiting")
            }
        @unknown default:
            recordingRequested = false
            setRecordingActive(false)
            onAudioInterruptionCallback?("blocked")
        }
    }

    private func handleMediaServicesWereReset() {
        stateLock.lock()
        defer { stateLock.unlock() }
        // Media-services reset invalidates the engine and all its nodes/taps.
        let resumeCapture = recordingRequested
        isSessionActive = false
        setRecordingActive(false)
        isInterrupted = false
        rebuildAudioEngineGraph()
        if resumeCapture {
            _ = activateAudioSessionIfNeeded()
            scheduleCaptureResume(reset: true)
        }
    }

    // MARK: - Automatic capture resume
    //
    // Voice conversation means "keep listening until the user ends it", so an interruption
    // (call, Siri, alarm, another app taking audio, media-services reset) must not end it:
    // - `.ended` with `.shouldResume`, or no other app audio playing → resume right away;
    // - another app's audio is playing (`secondaryAudioShouldBeSilencedHint`) → do not steal it;
    //   resume when that audio stops (`silenceSecondaryAudioHintNotification` `.end`) or when the
    //   user returns to ClawMuse (`didBecomeActive`, which also covers a missing `.ended`);
    // - activation can fail transiently right after an interruption → retry with backoff, then
    //   stay paused until the next trigger instead of giving up.
    // Ending voice (`toggleRecording(false)`) clears `recordingRequested` and cancels all of it.

    private func cancelCaptureResume() {
        captureResumeWorkItem?.cancel()
        captureResumeWorkItem = nil
    }

    private func scheduleCaptureResume(reset: Bool) {
        guard recordingRequested, !isRecording else { return }
        if reset { captureResumeAttempt = 0 }
        cancelCaptureResume()
        let delays = AudioEngine.captureResumeDelays
        // Out of quick retries: stay paused until the next trigger.
        guard captureResumeAttempt < delays.count else { return }
        let item = DispatchWorkItem { [weak self] in
            self?.attemptCaptureResume()
        }
        captureResumeWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + delays[captureResumeAttempt], execute: item)
    }

    private func attemptCaptureResume() {
        stateLock.lock()
        defer { stateLock.unlock() }
        captureResumeWorkItem = nil
        guard recordingRequested, !isRecording, !isInterrupted else { return }
        captureResumeAttempt += 1
        guard activateAudioSessionIfNeeded() else {
            print("Capture resume attempt \(captureResumeAttempt) failed; retrying")
            scheduleCaptureResume(reset: false)
            return
        }
        setRecordingActive(true)
        avAudioEngine.inputNode.isVoiceProcessingInputMuted = false
        if hasPendingPlayback && !speechPlayer.isPlaying {
            speechPlayer.play()
        }
        captureResumeAttempt = 0
        print("Recording resumed after interruption")
        onAudioInterruptionCallback?("capture_resumed")
    }

    private func handleAppDidBecomeActive() {
        stateLock.lock()
        defer { stateLock.unlock() }
        // Always clear stale interruption state even when idle, because iOS often omits `.ended`
        // for interruptions that finished while the app was suspended in the background.
        isInterrupted = false
        guard recordingRequested, !isRecording else { return }
        scheduleCaptureResume(reset: true)
    }

    private func handleSecondaryAudioHint(_ notification: Notification) {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let raw = notification.userInfo?[AVAudioSessionSilenceSecondaryAudioHintTypeKey] as? UInt,
              let type = AVAudioSession.SilenceSecondaryAudioHintType(rawValue: raw),
              type == .end else { return }
        isInterrupted = false
        guard recordingRequested, !isRecording else { return }
        scheduleCaptureResume(reset: true)
    }

    private func updateInputVolume() {
        inputBufferLock.lock()
        let snapshot = inputBuffer
        inputBufferLock.unlock()
        let volume = calculateRMSLevel(from: snapshot)
        onInputVolumeCallback?(volume)
    }

    private func updateOutputVolume() {
        let volume = calculateRMSLevel(from: outputBuffer)
        onOutputVolumeCallback?(volume)
    }

    private func calculateRMSLevel(from buffer: [Float]) -> Float {
        let epsilon: Float = 1e-5 // To avoid log(0)
        let rmsValue = sqrt(buffer.reduce(0) { $0 + $1 * $1 } / Float(buffer.count))

        // Convert to decibels
        let dbValue = 20 * log10(max(rmsValue, epsilon))

        // Normalize decibel value to 0-1 range
        // Assuming minimum audible is -60dB and maximum is 0dB
        let minDb: Float = -80.0
        let normalizedValue = max(0.0, min(1.0, (dbValue - minDb) / abs(minDb)))

        // Optional: Apply exponential factor to push smaller values down
        let expFactor: Float = 2.0 // Adjust this value to change the curve
        let adjustedValue = pow(normalizedValue, expFactor)

        return adjustedValue
    }
}
