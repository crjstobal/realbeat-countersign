import SwiftUI

@main
struct RealBeatApp: App {
    @State private var enrollment = EnrollmentStore()
    @State private var openCheck: CheckLink?

    var body: some Scene {
        WindowGroup {
            Group {
                if let member = enrollment.member {
                    HomeView(member: member, enrollment: enrollment, openCheck: $openCheck)
                } else {
                    EnrollView(enrollment: enrollment)
                }
            }
            .tint(.beat)
            .onOpenURL { url in
                if let code = checkCode(from: url.absoluteString) { openCheck = CheckLink(id: code) }
            }
        }
    }
}

struct CheckLink: Identifiable, Equatable { let id: String }

extension Color {
    static let ground = Color(red: 0.04, green: 0.12, blue: 0.10)
    static let panel = Color(red: 0.07, green: 0.19, blue: 0.165)
    static let beat = Color(red: 1.0, green: 0.42, blue: 0.30)
    static let verified = Color(red: 0.05, green: 0.48, blue: 0.30)
    static let refused = Color(red: 0.70, green: 0.15, blue: 0.12)
}
