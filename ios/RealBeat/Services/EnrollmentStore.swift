import CryptoKit
import DeviceCheck
import Foundation
import Observation

/// What this iPhone knows about its owner. The key blob is encrypted by, and useless outside, this
/// Secure Enclave. It is removed with the app, exactly like the App Attest key.
struct Member: Codable, Equatable {
    let id: String
    let name: String
    let attestKeyId: String
    let identityKeyBlob: Data
}

@MainActor
@Observable
final class EnrollmentStore {
    private(set) var member: Member?
    private static let key = "member"

    init() {
        member = UserDefaults.standard.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Member.self, from: $0) }
    }

    func enroll(name: String) async throws {
        if let problem = AppConfig.problem { throw AppError(problem) }
        let service = DCAppAttestService.shared
        guard service.isSupported else { throw AppError("App Attest is not available on this device") }

        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let identity = try IdentityKey.create()
        let publicKey = identity.publicKey.base64EncodedString()
        let challenge: API.Challenge = try await API.post("challenges")
        let keyId = try await service.generateKey()

        // Apple certifies the genuine app and device; hashing our Face ID key and the name into
        // the request ties them to that certificate.
        let clientData = Data([challenge.challenge, publicKey, name].joined(separator: "\n").utf8)
        let attestation = try await service.attestKey(keyId, clientDataHash: Data(SHA256.hash(data: clientData)))

        let enrolled: API.Enrolled = try await API.post("members", [
            "challengeId": challenge.challengeId,
            "name": name,
            "keyId": keyId,
            "identityPublicKey": publicKey,
            "attestation": attestation.base64EncodedString(),
        ])
        let member = Member(id: enrolled.memberId, name: enrolled.name, attestKeyId: keyId, identityKeyBlob: identity.blob)
        UserDefaults.standard.set(try JSONEncoder().encode(member), forKey: Self.key)
        self.member = member
    }

    func deleteEverything() async throws {
        guard let member else { return }
        let body = try await Self.sign(DeletePayload(memberId: member.id), as: member, reason: "Delete your identity")
        let _: API.Deleted = try await API.post("members/\(member.id)/delete", body)
        forget()
    }

    /// Local only: for when the keys no longer work, e.g. after Face ID was reset.
    func forget() {
        UserDefaults.standard.removeObject(forKey: Self.key)
        member = nil
    }

    /// Face ID signature over the payload, then an App Attest assertion over payload + signature.
    static func sign(_ payload: some Encodable, as member: Member, reason: String) async throws -> [String: String] {
        let data = try JSONEncoder().encode(payload)
        let text = String(decoding: data, as: UTF8.self)
        let signature = try await IdentityKey.sign(data, blob: member.identityKeyBlob, reason: reason).base64EncodedString()
        let clientData = Data("\(text)\n\(signature)".utf8)
        let assertion = try await DCAppAttestService.shared.generateAssertion(
            member.attestKeyId, clientDataHash: Data(SHA256.hash(data: clientData)))
        return [
            "memberId": member.id,
            "payload": text,
            "identitySignature": signature,
            "assertion": assertion.base64EncodedString(),
        ]
    }
}
