import XCTest
@testable import RealBeatCore

final class LivenessEngineTests: XCTestCase {
    private func engine(_ gestures: [Gesture] = [.smile, .blink3]) -> LivenessEngine {
        LivenessEngine(gestures: gestures, promptDelay: 2, pauseBetween: 1.5)
    }

    private func pulse(_ e: inout LivenessEngine, from: Double, to: Double, rate: Double = 70) {
        for t in stride(from: from, through: to, by: 0.5) { e.pulse(rate: rate, stable: true, confidence: 90, now: t) }
    }

    /// Pulse is locked at t=2, first prompt at t=4.
    private func prompted(_ gestures: [Gesture] = [.smile, .blink3]) -> LivenessEngine {
        var e = engine(gestures)
        e.framing(.oneFace, now: 0)
        for g in [Gesture.smile, .blink3] { e.observe(g, visible: false, now: 0) }
        pulse(&e, from: 0, to: 2)
        e.tick(now: 4)
        return e
    }

    private func blink(_ e: inout LivenessEngine, at times: [Double]) {
        for t in times { e.observe(.blink3, visible: true, now: t); e.observe(.blink3, visible: false, now: t + 0.1) }
    }

    func testLivePersonPasses() {
        var e = prompted()
        XCTAssertEqual(e.currentGesture, .smile)
        e.observe(.smile, visible: true, now: 5)
        XCTAssertNil(e.currentGesture, "there is a pause between gestures")
        e.tick(now: 6.5)
        XCTAssertEqual(e.currentGesture, .blink3)
        blink(&e, at: [7, 7.5, 8])
        XCTAssertEqual(e.phase, .confirming(since: 8))
        e.pulse(rate: 72, stable: true, confidence: 80, now: 9)
        XCTAssertEqual(e.phase, .passed)
        XCTAssertEqual(e.completed, [.smile, .blink3])
    }

    func testNoPulseTimesOut() {
        var e = engine()
        for t in 0...61 { e.pulse(rate: 70, stable: false, confidence: 90, now: Double(t)) }
        XCTAssertEqual(e.phase, .failed(.noPulse))
    }

    func testLowConfidenceAndOutOfRangePulseDoNotCount() {
        var e = engine()
        for t in 0...10 { e.pulse(rate: 70, stable: true, confidence: 30, now: Double(t)) }
        pulse(&e, from: 11, to: 20, rate: 150)
        XCTAssertEqual(e.phase, .findingPulse)
    }

    func testRecordingThatIgnoresThePromptFails() {
        var e = prompted()
        e.tick(now: 12.1)
        XCTAssertEqual(e.phase, .failed(.missedGesture))
    }

    func testGestureBeforeThePromptDoesNotCount() {
        var e = engine()
        e.framing(.oneFace, now: 0)
        e.observe(.smile, visible: false, now: 0)
        pulse(&e, from: 0, to: 2)
        e.observe(.smile, visible: true, now: 3)
        e.tick(now: 4)
        e.observe(.smile, visible: true, now: 5)
        XCTAssertEqual(e.currentGesture, .smile, "a held smile is not an answer")
        e.observe(.smile, visible: false, now: 6)
        e.observe(.smile, visible: true, now: 7)
        e.tick(now: 8.5)
        XCTAssertEqual(e.currentGesture, .blink3)
    }

    func testInhumanlyFastAnswerDoesNotCount() {
        var e = prompted()
        e.observe(.smile, visible: true, now: 4.05)
        XCTAssertEqual(e.currentGesture, .smile)
    }

    func testWrongOrderFails() {
        var e = prompted()
        blink(&e, at: [5, 5.5, 6])
        XCTAssertEqual(e.currentGesture, .smile)
        e.tick(now: 12.1)
        XCTAssertEqual(e.phase, .failed(.missedGesture))
    }

    func testTwoBlinksAreNotEnough() {
        var e = prompted([.blink3, .smile])
        blink(&e, at: [5, 6])
        XCTAssertEqual(e.currentGesture, .blink3)
    }

    func testSwappingPersonFails() {
        var e = prompted()
        e.framing(.noFace, now: 5)
        e.framing(.noFace, now: 6.6)
        XCTAssertEqual(e.phase, .failed(.faceLost))
    }

    func testShortTrackingGapIsForgiven() {
        var e = prompted()
        e.framing(.noFace, now: 5)
        e.framing(.oneFace, now: 5.8)
        e.tick(now: 8)
        XCTAssertEqual(e.currentGesture, .smile)
    }

    func testSecondFaceFails() {
        var e = prompted()
        e.framing(.severalFaces, now: 5)
        e.tick(now: 5.6)
        XCTAssertEqual(e.phase, .failed(.secondFace))
    }

    func testPulseMustSurviveTheGestures() {
        var e = prompted()
        e.observe(.smile, visible: true, now: 5)
        e.tick(now: 6.5)
        blink(&e, at: [7, 7.5, 8])
        e.pulse(rate: 70, stable: false, confidence: 90, now: 10)
        e.tick(now: 28.5)
        XCTAssertEqual(e.phase, .failed(.pulseLost))
    }

    func testCheckCodeParsing() {
        XCTAssertEqual(checkCode(from: "realbeat://check/ABCDE12345"), "ABCDE12345")
        XCTAssertEqual(checkCode(from: "https://x.dev/c/ABCDE12345"), "ABCDE12345")
        XCTAssertEqual(checkCode(from: " abcde 12345 "), "ABCDE12345")
        XCTAssertNil(checkCode(from: "hello"))
        XCTAssertNil(checkCode(from: "https://x.dev/"))
    }
}
