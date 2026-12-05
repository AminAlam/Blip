// The pairings live in the keychain, readable after the first unlock (so a notification's buttons
// work while the phone is locked) and never backed up or moved to another phone.
// The push keys go in a shared access group, for the notification extension.

import CryptoKit
import Foundation
import Security

final class KeychainStore: SecretStore {
  static let service = "io.github.aminalam.agentbuddy"
  /// "<team>.io.github.aminalam.agentbuddy.shared", from Info.plist (AppIdentifierPrefix), when signed.
  static var sharedGroup: String? {
    guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String, !prefix.isEmpty,
          !prefix.contains("$") else { return nil }
    return "\(prefix)io.github.aminalam.agentbuddy.shared"
  }

  func load() -> [Pairing] {
    guard let d = Self.get(account: "pairings") else { return [] }
    return (try? JSONDecoder().decode([Pairing].self, from: d)) ?? []
  }

  func save(_ pairings: [Pairing]) {
    if let d = try? JSONEncoder().encode(pairings) { Self.set(d, account: "pairings") }
  }

  /// One entry per Mac, for the notification extension to open sealed pushes.
  static func savePushKeys(_ keys: [String: SymmetricKey]) {
    guard let group = sharedGroup else { return }
    let blob = keys.mapValues { $0.withUnsafeBytes { Data($0).base64EncodedString() } }
    if let d = try? JSONEncoder().encode(blob) { set(d, account: "push-keys", group: group) }
  }

  // ---------------------------------------------------------------- SecItem

  static func get(account: String, group: String? = nil) -> Data? {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                            kSecAttrAccount as String: account, kSecReturnData as String: true]
    if let group { q[kSecAttrAccessGroup as String] = group }
    var out: AnyObject?
    return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
  }

  @discardableResult
  static func set(_ data: Data, account: String, group: String? = nil) -> Bool {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                            kSecAttrAccount as String: account]
    if let group { q[kSecAttrAccessGroup as String] = group }
    let attrs: [String: Any] = [kSecValueData as String: data,
                                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    if SecItemUpdate(q as CFDictionary, attrs as CFDictionary) == errSecSuccess { return true }
    q.merge(attrs) { $1 }
    return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
  }
}
