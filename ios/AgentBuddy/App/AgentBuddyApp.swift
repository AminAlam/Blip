// Agent Buddy: every Claude Code session on your Macs, in your pocket. Connects while the app is
// open; notifications (sealed by the Mac, opened by the extension) cover the rest.

import SwiftUI

@main
struct AgentBuddyApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(delegate.model)
        .onOpenURL { url in
          if url.scheme == "agentbuddy" { delegate.model.pair(with: url.absoluteString) }
        }
    }
    .onChange(of: phase) { _, now in
      switch now {
      case .active: delegate.model.activate()
      case .background: delegate.model.deactivate()
      default: break
      }
    }
  }
}
