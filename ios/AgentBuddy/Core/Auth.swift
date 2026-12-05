// Face ID (or the passcode) before the things a stranger with your unlocked phone shouldn't do:
// allowing a risky command, "don't ask again", and whatever the settings add.

import Foundation
import LocalAuthentication

enum Auth {
  static func confirm(_ reason: String) async -> Bool {
    let ctx = LAContext()
    ctx.localizedFallbackTitle = "Use Passcode"
    var error: NSError?
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
      // no passcode on this device: nothing to check against
      return (error as? LAError)?.code == .passcodeNotSet
    }
    do { return try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) } catch { return false }
  }
}
