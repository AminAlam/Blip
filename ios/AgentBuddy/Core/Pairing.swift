// Pairings: what the phone keeps for each Mac, and the keys it holds for them.
//
// A QR code from the Mac (agentbuddy://pair/<base64url JSON>) carries the relay's address, the
// room's secret, the Mac's public key, a one-time pairing secret and the Mac's name. The phone makes
// a key of its own for each Mac (in the Secure Enclave when there is one), so two Macs, or two
// relays, can't tell they talk to the same phone.

import CryptoKit
import Foundation

struct PairingLink {
  let relay: URL
  let roomSecret: Data
  let macKey: P256.KeyAgreement.PublicKey
  let psk: Data
  let name: String
  let expires: Date

  enum Problem: Error, LocalizedError {
    case notALink, expired, badRelay

    var errorDescription: String? {
      switch self {
      case .notALink: "That isn't a pairing code from Claude Buddy."
      case .expired: "This pairing code has expired. Make a new one on your Mac."
      case .badRelay: "The relay address in this code isn't secure (it must start with wss://)."
      }
    }
  }

  init(_ text: String, now: Date = Date()) throws {
    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let r = t.range(of: "agentbuddy://pair/"), let data = Base64URL.decode(String(t[r.upperBound...])),
          let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], j["v"] as? Int == 1,
          let relay = (j["r"] as? String).flatMap(URL.init(string:)),
          let k = (j["k"] as? String).flatMap(Base64URL.decode), k.count == 32,
          let m = (j["m"] as? String).flatMap(Base64URL.decode),
          let mac = try? P256.KeyAgreement.PublicKey(x963Representation: m),
          let s = (j["s"] as? String).flatMap(Base64URL.decode), s.count == 32
    else { throw Problem.notALink }
    let local = ["127.0.0.1", "localhost"].contains(relay.host ?? "")
    guard relay.scheme == "wss" || (relay.scheme == "ws" && local) else { throw Problem.badRelay }
    let expires = Date(timeIntervalSince1970: (j["x"] as? Double) ?? 0)
    guard expires > now else { throw Problem.expired }
    self.relay = relay
    roomSecret = k
    macKey = mac
    psk = s
    name = (j["n"] as? String) ?? "Mac"
    self.expires = expires
  }
}

/// One paired Mac. Everything here stays on the phone, in the keychain.
struct Pairing: Codable, Identifiable, Hashable {
  let id: String            // the room's name, one per Mac
  var name: String
  let relay: String
  let roomSecret: String    // base64url
  let macKey: String        // base64url, X9.63
  let keyBlob: String       // the phone's key: Secure Enclave handle or raw key, base64
  let secureEnclave: Bool
  let addedAt: Date

  var macPublicKey: P256.KeyAgreement.PublicKey? {
    Base64URL.decode(macKey).flatMap { try? P256.KeyAgreement.PublicKey(x963Representation: $0) }
  }

  func deviceKey() throws -> AgreementKey {
    guard let blob = Data(base64Encoded: keyBlob) else { throw E2EError.badKey }
    if secureEnclave { return try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: blob) }
    return try P256.KeyAgreement.PrivateKey(rawRepresentation: blob)
  }

  /// A new key for a new Mac: in the Secure Enclave when this device has one.
  static func newKey(preferEnclave: Bool = true) throws -> (key: AgreementKey, blob: Data, enclave: Bool) {
    if preferEnclave && SecureEnclave.isAvailable,
       let k = try? SecureEnclave.P256.KeyAgreement.PrivateKey() {
      return (k, k.dataRepresentation, true)
    }
    let k = P256.KeyAgreement.PrivateKey()
    return (k, k.rawRepresentation, false)
  }
}

/// Where pairings are kept: the keychain in the app, memory in tests.
protocol SecretStore: AnyObject {
  func load() -> [Pairing]
  func save(_ pairings: [Pairing])
}

final class MemoryStore: SecretStore {
  var pairings: [Pairing] = []
  func load() -> [Pairing] { pairings }
  func save(_ p: [Pairing]) { pairings = p }
}
