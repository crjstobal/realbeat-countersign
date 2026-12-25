import SwiftUI

struct HomeView: View {
    let member: Member
    let enrollment: EnrollmentStore
    @Binding var openCheck: CheckLink?
    @State private var typed = ""
    @State private var confirmDelete = false
    @State private var error: String?

    private var contactCode: String {
        stride(from: 0, to: member.id.count, by: 5).map { String(member.id.dropFirst($0).prefix(5)) }.joined(separator: " ")
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Someone asked for a check?").font(.title2.bold())
                        TextField("Code from their link", text: $typed)
                            .font(.title3.monospaced())
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(open)
                            .padding(14)
                            .background(Color.ground, in: .rect(cornerRadius: 10))
                        Button("Open check", action: open)
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)
                            .disabled(checkCode(from: typed) == nil)
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.panel, in: .rect(cornerRadius: 16))

                    VStack(alignment: .leading, spacing: 10) {
                        Text("Your contact code").font(.headline)
                        Text(contactCode).font(.title3.monospaced()).textSelection(.enabled)
                        Text("Share it with people who may need to check it’s you, through a channel they already trust.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        ShareLink(item: member.id) { Label("Share code", systemImage: "square.and.arrow.up") }
                    }

                    if let error {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(error).foregroundStyle(Color.beat)
                            Button("Remove from this iPhone only") { enrollment.forget() }
                        }
                    }
                    Button("Delete my identity", role: .destructive) { confirmDelete = true }
                }
                .padding(20)
            }
            .background(Color.ground)
            .navigationTitle(member.name)
        }
        .preferredColorScheme(.dark)
        .fullScreenCover(item: $openCheck) { link in
            CheckView(code: link.id, member: member) { openCheck = nil }
        }
        .confirmationDialog("Delete your identity?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive, action: delete)
        } message: {
            Text("Your name, keys and results are removed from the server and this iPhone. Your contacts will need a new code.")
        }
    }

    private func open() {
        guard let code = checkCode(from: typed) else { return }
        typed = ""
        openCheck = CheckLink(id: code)
    }

    private func delete() {
        Task {
            do { try await enrollment.deleteEverything() } catch { self.error = error.localizedDescription }
        }
    }
}
