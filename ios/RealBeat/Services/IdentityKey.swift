import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// A Secure Enclave key that only signs after a successful Face ID match.
///
/// `.biometryCurrentSet` destroys access to the key if anyone changes the enrolled faces, so a thief
/// who knows the passcode cannot add their own face and keep using it.
enum IdentityKey {
    static func create() throws -> (blob: Data, publicKey: Data) {
        let context = LAContext()
        var reason: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &reason) else {
            throw AppError(reason?.localizedDescription ?? "Set up Face ID on this iPhone first")
        }
        guard context.biometryType == .faceID else { throw AppError("This app needs an iPhone with Face ID") }

        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &error
        ) else {
            throw AppError(error?.takeRetainedValue().localizedDescription ?? "Could not protect the key")
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        return (key.dataRepresentation, key.publicKey.x963Representation)
    }

    /// Shows the Face ID prompt. Runs off the main thread because it blocks until the user answers.
    static func sign(_ message: Data, blob: Data, reason: String) async throws -> Data {
        try await Task.detached(priority: .userInitiated) {
            let context = LAContext()
            context.localizedReason = reason
            context.touchIDAuthenticationAllowableReuseDuration = 0
            let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
            return try key.signature(for: message).rawRepresentation
        }.value
    }
}
