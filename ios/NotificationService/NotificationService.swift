// Opens the Mac's sealed notification before it is shown. Apple and the relay only ever see
// "A session needs you"; the real text (the session, the command, the question) is sealed with a
// key only this phone and that Mac know (bridge/e2e.js pushKey). The app keeps those keys in a
// keychain group it shares with this extension.

import CryptoKit
import Foundation
import Security
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  override func didReceive(_ request: UNNotificationRequest, withContentHandler done: @escaping (UNNotificationContent) -> Void) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return done(request.content) }
    // the buttons come from the sealed content alone: whatever the relay put there, none by default
    content.categoryIdentifier = ""
    if let blob = content.userInfo["x"] as? String, let info = Self.open(blob) {
      if let t = info["title"] as? String { content.title = t }
      if let b = info["body"] as? String { content.body = b }
      if let m = info["mac"] as? String { content.subtitle = m }
      if let s = info["session"] as? String { content.threadIdentifier = s }
      let live = (info["exp"] as? Double).map { $0 > Date().timeIntervalSince1970 * 1000 } ?? false
      if !live {
        content.body = "This request has been answered or has timed out."
      } else {
        switch info["kind"] as? String {
        case "permission": content.categoryIdentifier = info["quick"] as? Bool == true && info["risky"] as? Bool != true ? "PERMISSION" : "RISKY"
        case "question": content.categoryIdentifier = "QUESTION"
        case "plan": content.categoryIdentifier = "PLAN"
        default: break
        }
      }
    }
    done(content)
  }

  static func open(_ blob: String) -> [String: Any]? {
    guard let group = sharedGroup, let keys = loadKeys(group) else { return nil }
    var t = blob.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while t.count % 4 != 0 { t += "=" }
    guard let b = Data(base64Encoded: t), b.count > 28 else { return nil }
    for k in keys.values {
      guard let kd = Data(base64Encoded: k),
            let box = try? AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: b.prefix(12)), ciphertext: b.dropFirst(12).dropLast(16), tag: b.suffix(16)),
            let plain = try? AES.GCM.open(box, using: SymmetricKey(data: kd)),
            let j = try? JSONSerialization.jsonObject(with: plain) as? [String: Any] else { continue }
      return j
    }
    return nil
  }

  static var sharedGroup: String? {
    guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String, !prefix.isEmpty,
          !prefix.contains("$") else { return nil }
    return "\(prefix)io.github.aminalam.agentbuddy.shared"
  }

  static func loadKeys(_ group: String) -> [String: String]? {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "io.github.aminalam.agentbuddy",
                            kSecAttrAccount as String: "push-keys", kSecAttrAccessGroup as String: group, kSecReturnData as String: true]
    var out: AnyObject?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
    return try? JSONDecoder().decode([String: String].self, from: d)
  }
}
