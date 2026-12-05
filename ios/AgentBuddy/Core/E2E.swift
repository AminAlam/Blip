// End-to-end encryption with a Mac's bridge: the phone's half of bridge/e2e.js, byte for byte.
// The relay in between sees public keys and ciphertext only. docs/05-phone.md has the design.
//
//   ikm  = ECDH(e_p, e_m) | ECDH(e_p, M) | ECDH(P, e_m) | ECDH(P, M) | psk
//   h    = SHA-256("AgentBuddy/1" | P | M | e_p | e_m | pair)
//   keys = HKDF-SHA256(ikm, salt h, info "AgentBuddy/1 session", 64): phone->mac 0..32, mac->phone 32..64
//
// Messages are AES-256-GCM, nonce = 0x00000000 | counter (big-endian), counters from 0, in order.

import CryptoKit
import Foundation

enum E2EError: Error, LocalizedError {
  case badKey, badFrame, wrongSession, outOfOrder(got: Int, want: UInt64), mismatch

  var errorDescription: String? {
    switch self {
    case .badKey: "The Mac's key is not valid."
    case .badFrame: "A message could not be read."
    case .wrongSession: "A message from an old connection."
    case let .outOfOrder(got, want): "Message \(got) arrived, expected \(want)."
    case .mismatch: "The Mac answered with the wrong keys."
    }
  }
}

/// A P-256 key the phone can agree with: in the Secure Enclave on a real iPhone, in software in the
/// simulator and in tests.
protocol AgreementKey {
  var publicKey: P256.KeyAgreement.PublicKey { get }
  func sharedSecret(with other: P256.KeyAgreement.PublicKey) throws -> Data
}

extension P256.KeyAgreement.PrivateKey: AgreementKey {
  func sharedSecret(with other: P256.KeyAgreement.PublicKey) throws -> Data {
    try sharedSecretFromKeyAgreement(with: other).withUnsafeBytes { Data($0) }
  }
}

extension SecureEnclave.P256.KeyAgreement.PrivateKey: AgreementKey {
  func sharedSecret(with other: P256.KeyAgreement.PublicKey) throws -> Data {
    try sharedSecretFromKeyAgreement(with: other).withUnsafeBytes { Data($0) }
  }
}

enum E2E {
  static let proto = "AgentBuddy/1"

  /// What the relay calls this phone: the first 16 characters of its key's hash.
  static func deviceId(_ pub: P256.KeyAgreement.PublicKey) -> String {
    String(Base64URL.encode(Data(SHA256.hash(data: pub.x963Representation))).prefix(16))
  }

  /// A room is named after the hash of its secret.
  static func roomId(_ secret: Data) -> String {
    SHA256.hash(data: secret).map { String(format: "%02x", $0) }.joined().prefix(32).description
  }

  static func nonce(_ n: UInt64) -> AES.GCM.Nonce {
    var b = Data(count: 12)
    for i in 0..<8 { b[4 + i] = UInt8((n >> (56 - 8 * UInt64(i))) & 0xff) }
    return try! AES.GCM.Nonce(data: b)
  }

  static func seal(_ key: SymmetricKey, _ n: UInt64, _ plain: Data) throws -> String {
    let box = try AES.GCM.seal(plain, using: key, nonce: nonce(n))
    return Base64URL.encode(box.ciphertext + box.tag)
  }

  static func open(_ key: SymmetricKey, _ n: UInt64, _ text: String) throws -> Data {
    guard let body = Base64URL.decode(text), body.count >= 16 else { throw E2EError.badFrame }
    let box = try AES.GCM.SealedBox(nonce: nonce(n), ciphertext: body.prefix(body.count - 16), tag: body.suffix(16))
    return try AES.GCM.open(box, using: key)
  }

  /// One end of an encrypted connection.
  struct Channel {
    let sid: String
    let sendKey: SymmetricKey
    let recvKey: SymmetricKey
    var sent: UInt64 = 0
    var received: UInt64 = 0

    /// A sealed frame for the relay: {"t": "x", "s": sid, "n": counter, "x": ciphertext}.
    mutating func wrap(_ json: Data) throws -> [String: Any] {
      let n = sent
      sent += 1
      return ["t": "x", "s": sid, "n": n, "x": try E2E.seal(sendKey, n, json)]
    }

    /// Throws on anything forged, replayed, reordered or from another connection.
    mutating func unwrap(_ frame: [String: Any]) throws -> Data {
      guard frame["t"] as? String == "x", let s = frame["s"] as? String, let x = frame["x"] as? String,
            let n = frame["n"] as? Int else { throw E2EError.badFrame }
      guard s == sid else { throw E2EError.wrongSession }
      guard n >= 0, UInt64(n) == received else { throw E2EError.outOfOrder(got: n, want: received) }
      let plain = try E2E.open(recvKey, received, x)
      received += 1
      return plain
    }
  }

  /// The phone starts every connection: hs1 out, hs2 back, then sealed messages.
  struct Handshake {
    let me: AgreementKey
    let mac: P256.KeyAgreement.PublicKey
    let pair: Bool
    let eph = P256.KeyAgreement.PrivateKey()

    var hello: [String: Any] {
      ["t": "hs1", "p": Base64URL.encode(me.publicKey.x963Representation),
       "e": Base64URL.encode(eph.publicKey.x963Representation), "pair": pair]
    }

    /// Checks the Mac's answer and opens its sealed welcome; returns the channel and the welcome.
    func finish(_ hs2: [String: Any], psk: Data?) throws -> (Channel, Data) {
      guard let e = hs2["e"] as? String, let s = hs2["s"] as? String, let x = hs2["x"] as? String,
            let emRaw = Base64URL.decode(e) else { throw E2EError.badFrame }
      let em = try P256.KeyAgreement.PublicKey(x963Representation: emRaw)
      let P = me.publicKey.x963Representation, M = mac.x963Representation
      let ep = eph.publicKey.x963Representation, emX = em.x963Representation
      let ee = try eph.sharedSecret(with: em)
      let es = try eph.sharedSecret(with: mac)
      let se = try me.sharedSecret(with: em)
      let ss = try me.sharedSecret(with: mac)
      var h = SHA256()
      h.update(data: Data(E2E.proto.utf8))
      for part in [P, M, ep, emX] { h.update(data: part) }
      h.update(data: Data([pair ? 1 : 0]))
      let hash = Data(h.finalize())
      let ikm = ee + es + se + ss + (pair ? (psk ?? Data(count: 32)) : Data(count: 32))
      let okm = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: hash,
                                       info: Data("\(E2E.proto) session".utf8), outputByteCount: 64)
        .withUnsafeBytes { Data($0) }
      let sid = Base64URL.encode(hash.prefix(9))
      guard sid == s else { throw E2EError.mismatch }
      var ch = Channel(sid: sid, sendKey: SymmetricKey(data: okm.prefix(32)), recvKey: SymmetricKey(data: okm.suffix(32)))
      let welcome = try ch.unwrap(["t": "x", "s": s, "n": 0, "x": x])
      return (ch, welcome)
    }
  }

  /// The key that seals this Mac's push notifications for this phone (bridge/remote.js pushKey).
  static func pushKey(me: AgreementKey, mac: P256.KeyAgreement.PublicKey) throws -> SymmetricKey {
    let ss = try me.sharedSecret(with: mac)
    let salt = Data(SHA256.hash(data: Data("\(proto) push".utf8)))
    return HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ss), salt: salt,
                                  info: me.publicKey.x963Representation + mac.x963Representation, outputByteCount: 32)
  }

  /// This phone's credential at the relay, which then lets only this phone use its id
  /// (bridge/e2e.js phoneToken).
  static func phoneToken(me: AgreementKey, mac: P256.KeyAgreement.PublicKey) throws -> String {
    let ss = try me.sharedSecret(with: mac)
    let salt = Data(SHA256.hash(data: Data("\(proto) relay".utf8)))
    let k = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ss), salt: salt,
                                   info: me.publicKey.x963Representation + mac.x963Representation, outputByteCount: 32)
    return Base64URL.encode(k.withUnsafeBytes { Data($0) })
  }

  /// The six digits both ends show after pairing, to check that it's your phone (bridge/e2e.js pairCode).
  static func pairCode(device: P256.KeyAgreement.PublicKey, mac: P256.KeyAgreement.PublicKey) -> String {
    let h = Data(SHA256.hash(data: Data("\(proto) code".utf8) + device.x963Representation + mac.x963Representation))
    let n = h.prefix(4).reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
    return String(format: "%06u", n % 1_000_000)
  }

  /// Opens a push blob: nonce (12) | ciphertext | tag (16).
  static func openPush(_ key: SymmetricKey, _ text: String) throws -> Data {
    guard let b = Base64URL.decode(text), b.count > 28 else { throw E2EError.badFrame }
    let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: b.prefix(12)), ciphertext: b.dropFirst(12).dropLast(16), tag: b.suffix(16))
    return try AES.GCM.open(box, using: key)
  }
}

enum Base64URL {
  static func encode(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  static func decode(_ s: String) -> Data? {
    var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while t.count % 4 != 0 { t += "=" }
    return Data(base64Encoded: t)
  }
}
