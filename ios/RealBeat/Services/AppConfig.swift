import Foundation

/// Values come from Config/Local.xcconfig through Info.plist, so no key is ever committed.
enum AppConfig {
    static let presageAPIKey = value("PresageAPIKey")
    static let backendHost = value("BackendHost")

    static var problem: String? {
        if presageAPIKey.isEmpty { return "PRESAGE_API_KEY is missing in Config/Local.xcconfig" }
        if backendHost.isEmpty { return "BACKEND_HOST is missing in Config/Local.xcconfig" }
        return nil
    }

    private static func value(_ key: String) -> String {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String ?? "").trimmingCharacters(in: .whitespaces)
    }
}

struct AppError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
