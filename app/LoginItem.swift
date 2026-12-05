// Start at Login, via SMAppService (macOS 13+).

import ServiceManagement

enum LoginItem {
  static var status: SMAppService.Status { SMAppService.mainApp.status }
  static var enabled: Bool { status == .enabled }

  static func set(_ on: Bool) throws {
    if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
  }

  static func describe(_ s: SMAppService.Status) -> String {
    switch s {
    case .enabled: return "enabled"
    case .notRegistered: return "off"
    case .requiresApproval: return "needs approval in System Settings > General > Login Items"
    case .notFound: return "not found"
    @unknown default: return "unknown"
    }
  }

  // `ClaudeBuddy --login on|off|status`, used by the installer
  static func cli(_ arg: String) -> Int32 {
    do {
      switch arg {
      case "on": try set(true)
      case "off": try set(false)
      default: break
      }
      print("start at login: \(describe(status))")
      return 0
    } catch {
      print("start at login: failed (\(error.localizedDescription))")
      return 1
    }
  }
}
