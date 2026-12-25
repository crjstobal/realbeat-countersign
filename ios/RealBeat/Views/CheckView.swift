import Observation
import SwiftUI

@MainActor
@Observable
final class CheckModel {
    enum Step {
        case loading
        case review(purpose: String)
        case measuring(VitalsSession)
        case signing
        case verified(purpose: String)
        case stopped(String)
    }

    private(set) var step: Step = .loading
    private let code: String
    private let member: Member
    private var started: API.StartedCheck?

    init(code: String, member: Member) {
        self.code = code
        self.member = member
    }

    func load() async {
        do {
            let check: API.OpenedCheck = try await API.post("checks/\(code)/open", ["memberId": member.id])
            step = .review(purpose: check.purpose)
        } catch {
            step = .stopped(error.localizedDescription)
        }
    }

    func begin() async {
        step = .loading
        do {
            let check: API.StartedCheck = try await API.post("checks/\(code)/start", ["memberId": member.id])
            started = check
            let session = VitalsSession(gestures: check.gestures, promptDelay: check.promptDelayMs / 1000)
            step = .measuring(session)
            try await session.start()
        } catch {
            await stop(error.localizedDescription)
        }
    }

    func phaseChanged(_ phase: LivenessEngine.Phase) async {
        guard case .measuring(let session) = step, let started else { return }
        switch phase {
        case .failed(let failure):
            await stop(Self.explain(failure))
        case .passed:
            step = .signing
            await session.stop() // frees the camera for Face ID
            let payload = CountersignPayload(
                checkId: code, memberId: member.id, nonce: started.nonce, purpose: started.purpose,
                liveness: .init(pulseBefore: true, pulseAfter: true, faceContinuous: true,
                                gestures: session.engine.completed.map(\.rawValue)))
            do {
                let body = try await EnrollmentStore.sign(payload, as: member, reason: "Sign: \(started.purpose)")
                let outcome: API.Outcome = try await API.post("checks/\(code)/submit", body)
                step = outcome.status == "verified"
                    ? .verified(purpose: started.purpose)
                    : .stopped(outcome.reason ?? "The server rejected this check")
            } catch {
                await stop(error.localizedDescription)
            }
        default:
            break
        }
    }

    /// Also tells the verifier, so they are not left waiting.
    func stop(_ message: String) async {
        if case .measuring(let session) = step { await session.stop() }
        step = .stopped(message)
        if started != nil {
            let _: API.Outcome? = try? await API.post("checks/\(code)/abort", ["memberId": member.id])
        }
    }

    private static func explain(_ failure: LivenessEngine.Failure) -> String {
        switch failure {
        case .noPulse: "No steady pulse found. Try brighter, even light and keep still."
        case .missedGesture: "The gesture was not seen in time."
        case .faceLost: "Your face left the camera."
        case .secondFace: "Another face appeared. Do this alone."
        case .pulseLost: "The pulse was lost after the gestures. Keep your head still."
        }
    }
}

struct CheckView: View {
    let close: () -> Void
    @State private var model: CheckModel

    init(code: String, member: Member, close: @escaping () -> Void) {
        self.close = close
        _model = State(initialValue: CheckModel(code: code, member: member))
    }

    var body: some View {
        Group {
            switch model.step {
            case .loading: ProgressView()
            case .review(let purpose): review(purpose)
            case .measuring(let session): MeasureView(session: session, model: model)
            case .signing: message("Confirm with Face ID", "Your signature is tied to this request only.", nil)
            case .verified(let purpose): message("Countersigned", "You confirmed: “\(purpose)”", .verified)
            case .stopped(let reason): message("Not verified", reason, .refused)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.ground)
        .preferredColorScheme(.dark)
        .task { await model.load() }
    }

    private func review(_ purpose: String) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            Spacer()
            Text("You are about to confirm").font(.headline).foregroundStyle(.secondary)
            Text(purpose).font(.system(size: 36, weight: .bold)).tracking(-0.5)
            Text("If you did not expect this, decline. Someone may be pretending to be you.")
            Text("The camera will read your pulse for about 20 seconds and ask for two gestures. Then Face ID signs your answer.")
                .foregroundStyle(.secondary)
            Spacer()
            Button { Task { await model.begin() } } label: { Text("It’s me, start").frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent)
            Button(action: close) { Text("Decline").frame(maxWidth: .infinity) }
                .buttonStyle(.bordered)
        }
        .controlSize(.large)
        .padding(24)
    }

    private func message(_ title: String, _ detail: String, _ color: Color?) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Spacer()
            Text(title).font(.system(size: 48, weight: .bold)).tracking(-1)
            Text(detail).font(.title3)
            Spacer()
            if color != nil {
                Button(action: close) { Text("Done").frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .tint(.white)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(24)
        .background((color ?? .ground).ignoresSafeArea())
    }
}

struct MeasureView: View {
    let session: VitalsSession
    let model: CheckModel

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ZStack {
                Color.panel
                if let image = session.preview {
                    Image(uiImage: image).resizable().scaledToFill()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(.rect(cornerRadius: 24))
            .accessibilityLabel("Front camera preview")

            Text(title)
                .font(.system(size: 34, weight: .bold))
                .contentTransition(.opacity)
                .animation(.easeOut(duration: 0.15), value: title)
            Text(session.sdkError ?? detail).foregroundStyle(.secondary)

            HStack(spacing: 16) {
                Waveform(samples: session.waveform)
                    .stroke(Color.beat, style: .init(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .frame(height: 56)
                    .accessibilityHidden(true)
                if let rate = session.pulseRate {
                    Text("\(Int(rate.rounded())) bpm").font(.title3.monospacedDigit().bold())
                } else {
                    ProgressView()
                    Text("Measuring").font(.headline)
                }
            }
            Button("Cancel") { Task { await model.stop("You cancelled this check.") } }
        }
        .padding(20)
        .onChange(of: session.engine.phase) { _, phase in Task { await model.phaseChanged(phase) } }
        .onChange(of: session.engine.currentGesture) { _, gesture in
            if gesture != nil { UIImpactFeedbackGenerator(style: .heavy).impactOccurred() }
        }
    }

    private var title: String {
        switch session.engine.phase {
        case .findingPulse: session.pulseRate == nil ? "Measuring your pulse" : "Almost there"
        case .waiting(let next, _): next == 0 ? "Pulse found. Get ready" : "Got it. One more"
        case .prompting(let index, _):
            switch session.engine.gestures[index] {
            case .blink3: "Blink 3 times"
            case .smile: "Smile"
            }
        case .confirming: "Relax. Checking again"
        case .passed: "Done"
        case .failed: "Stopped"
        }
    }

    private var detail: String {
        switch session.engine.phase {
        case .prompting(let index, _):
            session.engine.gestures[index] == .blink3
                ? "\(session.engine.events) of 3" : "If you already are, relax your face and do it again."
        case .findingPulse where session.hint == VitalsSession.steadyHint:
            "Hold still. The first reading takes about 15 seconds."
        default: session.hint
        }
    }
}

struct Waveform: Shape {
    let samples: [Double]

    func path(in rect: CGRect) -> Path {
        guard samples.count > 1, let low = samples.min(), let high = samples.max(), high > low else {
            return Path { $0.move(to: .init(x: rect.minX, y: rect.midY)); $0.addLine(to: .init(x: rect.maxX, y: rect.midY)) }
        }
        return Path { path in
            for (index, value) in samples.enumerated() {
                let point = CGPoint(x: rect.minX + rect.width * Double(index) / Double(samples.count - 1),
                                    y: rect.maxY - rect.height * (value - low) / (high - low))
                index == 0 ? path.move(to: point) : path.addLine(to: point)
            }
        }
    }
}
