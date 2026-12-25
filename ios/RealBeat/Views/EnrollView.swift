import SwiftUI

struct EnrollView: View {
    let enrollment: EnrollmentStore
    @State private var name = ""
    @State private var consent = false
    @State private var working = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Text("Prove it’s really you")
                    .font(.system(size: 44, weight: .bold))
                    .tracking(-1)
                Text("When someone doubts a call, they can ask for your countersign. You answer with this iPhone, your Face ID and a live pulse.")
                    .font(.title3)
                    .foregroundStyle(.secondary)

                TextField("Your name", text: $name)
                    .textContentType(.name)
                    .submitLabel(.done)
                    .padding(14)
                    .background(Color.panel, in: .rect(cornerRadius: 10))

                VStack(alignment: .leading, spacing: 12) {
                    Text("What happens with your data").font(.headline)
                    Text("The camera runs only during a check you accept. Video, pulse and expressions are processed on this iPhone by the SmartSpectra SDK and discarded when the check ends.")
                    Text("Our server stores your name, two public keys and the yes/no result of each check. Results are deleted after about 24 hours. SDK telemetry is off.")
                    Text("This is not a medical device.")
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)

                Toggle("I agree to use my camera and pulse to answer checks", isOn: $consent)

                if let error { Text(error).foregroundStyle(Color.beat) }

                Button {
                    enroll()
                } label: {
                    Text(working ? "Enrolling…" : "Enroll this iPhone").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(working || !consent || name.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .padding(24)
        }
        .background(Color.ground)
        .preferredColorScheme(.dark)
    }

    private func enroll() {
        working = true
        error = nil
        Task {
            do { try await enrollment.enroll(name: name) } catch { self.error = error.localizedDescription }
            working = false
        }
    }
}
