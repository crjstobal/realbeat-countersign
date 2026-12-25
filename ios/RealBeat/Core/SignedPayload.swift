import Foundation

/// The exact bytes that get signed. Only yes/no results: no heart rate leaves the phone.
struct CountersignPayload: Codable, Equatable {
    struct Liveness: Codable, Equatable {
        var pulseBefore: Bool
        var pulseAfter: Bool
        var faceContinuous: Bool
        var gestures: [String]
    }

    var v = 1
    var action = "countersign"
    var checkId: String
    var memberId: String
    var nonce: String
    var purpose: String
    var liveness: Liveness
}

struct DeletePayload: Codable {
    var action = "delete"
    var memberId: String
}

/// Accepts `realbeat://check/CODE`, `https://host/c/CODE` or a typed code.
func checkCode(from text: String) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let last = trimmed.contains("/") ? String(trimmed.split(separator: "/").last ?? "") : trimmed
    let code = last.uppercased().filter { !$0.isWhitespace && $0 != "-" }
    let alphabet = Set("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    return code.count == 10 && code.allSatisfy(alphabet.contains) ? code : nil
}
