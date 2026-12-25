import Foundation
import Observation
import SmartSpectra
import UIKit

/// Feeds live SmartSpectra signals (pulse, blinks, expressions, framing) into the LivenessEngine.
@MainActor
@Observable
final class VitalsSession {
    private(set) var engine: LivenessEngine
    private(set) var waveform: [Double] = []
    private(set) var pulseRate: Double?
    private(set) var hint = "Starting the camera"
    private(set) var sdkError: String?

    var preview: UIImage? { sdk.imageOutput }

    @ObservationIgnored private let sdk = SmartSpectraSDK.shared
    @ObservationIgnored private var running = false
    @ObservationIgnored private var ticker: Task<Void, Never>?
    // The SDK may publish the same samples twice; each one must count once.
    @ObservationIgnored private var lastPulse: Int64 = 0
    @ObservationIgnored private var lastTrace: Int64 = 0
    @ObservationIgnored private var lastBlink: Int64 = 0
    @ObservationIgnored private var lastExpression: Int64 = 0

    private static let expressionThreshold: Float = 60

    init(gestures: [Gesture], promptDelay: TimeInterval) {
        engine = LivenessEngine(gestures: gestures, promptDelay: promptDelay)
    }

    func start() async throws {
        sdk.config.apiKey = AppConfig.presageAPIKey
        sdk.config.enableTelemetry = false
        sdk.config.imageOutputEnabled = true
        sdk.config.requestedMetrics = SmartSpectraConfig.cardioMetrics + [.blinking, .expressions]
        if sdk.processingStatus != .idle { try await sdk.stop() }
        try await sdk.reset()
        try sdk.useCamera(.front)
        running = true
        observe()
        try await sdk.start()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                guard let self, self.running else { return }
                self.engine.tick(now: Self.now)
            }
        }
    }

    func stop() async {
        guard running else { return }
        running = false
        ticker?.cancel()
        try? await sdk.stop()
        try? await sdk.reset() // drops the measured values from memory
        waveform = []
        pulseRate = nil
    }

    private static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private func observe() {
        guard running else { return }
        withObservationTracking {
            _ = sdk.metrics
            _ = sdk.validationStatus
            _ = sdk.error
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.consume()
                self?.observe()
            }
        }
    }

    private func consume() {
        guard running else { return }
        let now = Self.now
        if let error = sdk.error { sdkError = error.message }

        if let status = sdk.validationStatus {
            hint = status.code == .ok ? "Hold still" : status.hint
            switch status.code {
            case .noFaceFound: engine.framing(.noFace, now: now)
            case .multipleFacesFound: engine.framing(.severalFaces, now: now)
            default: engine.framing(.oneFace, now: now)
            }
        }

        guard let metrics = sdk.metrics else { return }
        for sample in metrics.cardio.pulseRate where sample.timestamp > lastPulse {
            lastPulse = sample.timestamp
            pulseRate = Double(sample.value)
            engine.pulse(rate: Double(sample.value), stable: sample.stable, confidence: Double(sample.confidence), now: now)
        }
        for sample in metrics.cardio.arterialPressureTrace where sample.timestamp > lastTrace {
            lastTrace = sample.timestamp
            waveform.append(Double(sample.value))
        }
        if waveform.count > 180 { waveform.removeFirst(waveform.count - 180) }
        for sample in metrics.face.blinking where sample.timestamp > lastBlink {
            lastBlink = sample.timestamp
            engine.observe(.blink3, visible: sample.detected, now: now)
        }
        for sample in metrics.face.expression where sample.timestamp > lastExpression {
            lastExpression = sample.timestamp
            var happy: Float = 0
            var surprise: Float = 0
            for score in sample.scores {
                if score.type == .happy { happy = score.confidence }
                if score.type == .surprise { surprise = score.confidence }
            }
            engine.observe(.smile, visible: happy >= Self.expressionThreshold, now: now)
            engine.observe(.surprise, visible: surprise >= Self.expressionThreshold, now: now)
        }
    }
}
