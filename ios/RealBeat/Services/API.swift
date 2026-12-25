import Foundation

enum API {
    struct Challenge: Decodable { let challengeId: String; let challenge: String }
    struct Enrolled: Decodable { let memberId: String; let name: String }
    struct OpenedCheck: Decodable { let checkId: String; let purpose: String }
    struct StartedCheck: Decodable {
        let nonce: String
        let purpose: String
        let gestures: [Gesture]
        let promptDelayMs: Double
    }
    struct Outcome: Decodable { let status: String; let reason: String? }
    struct Deleted: Decodable { let deleted: Bool }
    private struct Failure: Decodable { let error: String }

    static func post<T: Decodable>(_ path: String, _ body: [String: String] = [:]) async throws -> T {
        guard let url = URL(string: "https://\(AppConfig.backendHost)/api/\(path)") else {
            throw AppError("BACKEND_HOST is not a valid host name")
        }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            let message = (try? JSONDecoder().decode(Failure.self, from: data))?.error
            throw AppError(message ?? "The server did not answer properly")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
