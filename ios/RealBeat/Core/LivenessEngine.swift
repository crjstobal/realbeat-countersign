import Foundation

/// Gestures the server can ask for. Raw values are part of the signed payload.
enum Gesture: String, Codable, Sendable {
    case blink3 = "blink_3"
    case smile

    var requiredEvents: Int { self == .blink3 ? 3 : 1 }
}

/// Decides whether a living person is in front of the camera.
///
/// Pure logic with no SDK types, so it can be tested without a phone:
/// 1. A steady pulse is measured.
/// 2. After a delay picked by the server, the gestures must be performed in the server's random order.
/// 3. The pulse must still be there afterwards.
/// One single face has to stay in frame from start to finish.
struct LivenessEngine {
    struct Limits {
        var minimumConfidence = 60.0
        var pulseRange = 40.0...110.0       // validated range in the SmartSpectra model card
        var steadyFor: TimeInterval = 2
        var gestureWindow: TimeInterval = 8
        var reactionFloor: TimeInterval = 0.15
        var maximumFaceGap: TimeInterval = 1.5
        var maximumSecondFace: TimeInterval = 0.5
        var pulseTimeout: TimeInterval = 60
        var confirmTimeout: TimeInterval = 20
    }

    enum Failure: Equatable {
        case noPulse, missedGesture, faceLost, secondFace, pulseLost
    }

    enum Phase: Equatable {
        case findingPulse
        case waiting(next: Int, until: TimeInterval)
        case prompting(index: Int, since: TimeInterval)
        case confirming(since: TimeInterval)
        case passed
        case failed(Failure)
    }

    enum Framing { case oneFace, noFace, severalFaces }

    let gestures: [Gesture]
    let promptDelay: TimeInterval
    let pauseBetween: TimeInterval
    let limits: Limits

    private(set) var phase: Phase = .findingPulse
    private(set) var completed: [Gesture] = []
    private(set) var events = 0

    private var startedAt: TimeInterval?
    private var steadySince: TimeInterval?
    private var faceMissingSince: TimeInterval?
    private var secondFaceSince: TimeInterval?
    private var active: [Gesture: Bool] = [:]

    init(gestures: [Gesture], promptDelay: TimeInterval, pauseBetween: TimeInterval = 2, limits: Limits = Limits()) {
        self.gestures = gestures
        self.promptDelay = promptDelay
        self.pauseBetween = pauseBetween
        self.limits = limits
    }

    var isFinished: Bool {
        switch phase {
        case .passed, .failed: return true
        default: return false
        }
    }

    var currentGesture: Gesture? {
        if case .prompting(let index, _) = phase { return gestures[index] }
        return nil
    }

    /// Call often, also when there is no new data: this is what enforces time limits.
    mutating func tick(now: TimeInterval) {
        guard !isFinished else { return }
        let start = startedAt ?? now
        startedAt = start

        if let since = faceMissingSince, now - since > limits.maximumFaceGap, phase != .findingPulse {
            return fail(.faceLost)
        }
        if let since = secondFaceSince, now - since > limits.maximumSecondFace {
            return fail(.secondFace)
        }
        switch phase {
        case .findingPulse where now - start > limits.pulseTimeout:
            fail(.noPulse)
        case .waiting(let next, let until) where now >= until:
            prompt(next, now: now)
        case .prompting(_, let since) where now - since > limits.gestureWindow:
            fail(.missedGesture)
        case .confirming(let since) where now - since > limits.confirmTimeout:
            fail(.pulseLost)
        default:
            break
        }
    }

    mutating func framing(_ framing: Framing, now: TimeInterval) {
        faceMissingSince = framing == .noFace ? (faceMissingSince ?? now) : nil
        secondFaceSince = framing == .severalFaces ? (secondFaceSince ?? now) : nil
        // Before the pulse is locked, losing the face just starts the measurement again.
        if framing != .oneFace, phase == .findingPulse { steadySince = nil }
        tick(now: now)
    }

    mutating func pulse(rate: Double, stable: Bool, confidence: Double, now: TimeInterval) {
        guard !isFinished else { return }
        let good = stable && confidence >= limits.minimumConfidence && limits.pulseRange.contains(rate)
        switch phase {
        case .findingPulse:
            guard good, faceMissingSince == nil, secondFaceSince == nil else {
                steadySince = nil
                break
            }
            let since = steadySince ?? now
            steadySince = since
            if now - since >= limits.steadyFor { phase = .waiting(next: 0, until: now + promptDelay) }
        case .confirming(let since) where good && now > since:
            if faceMissingSince == nil, secondFaceSince == nil { phase = .passed }
        default:
            break
        }
        tick(now: now)
    }

    /// Reports whether a gesture is visible right now. Only a change from "not visible" to "visible"
    /// after the prompt counts, so holding a smile from the start does not work.
    mutating func observe(_ gesture: Gesture, visible: Bool, now: TimeInterval) {
        let wasVisible = active.updateValue(visible, forKey: gesture)
        defer { tick(now: now) }
        guard case .prompting(let index, let since) = phase, gestures[index] == gesture,
              visible, wasVisible == false,
              now - since >= limits.reactionFloor, now - since <= limits.gestureWindow else { return }
        events += 1
        guard events >= gesture.requiredEvents else { return }
        completed.append(gesture)
        if index + 1 < gestures.count {
            phase = .waiting(next: index + 1, until: now + pauseBetween)
        } else {
            phase = .confirming(since: now)
        }
    }

    private mutating func prompt(_ index: Int, now: TimeInterval) {
        guard gestures.indices.contains(index) else { return fail(.missedGesture) }
        events = 0
        phase = .prompting(index: index, since: now)
    }

    private mutating func fail(_ reason: Failure) { phase = .failed(reason) }
}
