// Push notifications: registering with Apple, the Allow / Deny buttons, and what happens when you
// press one without opening the app (it connects, answers, and lets go).

import SwiftUI
import UIKit
import UserNotifications

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  let model = AppModel(store: KeychainStore())

  func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    model.deviceName = UIDevice.current.name
    model.onPushKeys = { KeychainStore.savePushKeys($0) }
    model.onPaired = { Task { _ = await AppDelegate.askForNotifications() } }
    model.onPrefs = { UNUserNotificationCenter.current().setNotificationCategories(AppDelegate.categories($0)) }
    model.publishPushKeys()
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.setNotificationCategories(Self.categories(model.prefs))
    Task {
      // ask once there is a Mac to hear from; after that, just register
      let settings = await center.notificationSettings()
      if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
        app.registerForRemoteNotifications()
      }
    }
    return true
  }

  /// The buttons. The notification extension picks the category from the sealed content, never from
  /// what the relay sent. Deny comes first: it is what a Watch's double tap or a stray press does.
  /// Allow on a notification only needs the phone unlocked, so it appears only for a plain command
  /// shown in full, and not at all with "Face ID for every approval".
  static func categories(_ prefs: Prefs) -> Set<UNNotificationCategory> {
    let deny = UNNotificationAction(identifier: "DENY", title: "Deny", options: [.destructive])
    let allow = UNNotificationAction(identifier: "ALLOW", title: "Allow", options: [.authenticationRequired])
    let open = UNNotificationAction(identifier: "OPEN", title: "Open", options: [.foreground])
    return [
      UNNotificationCategory(identifier: "PERMISSION", actions: prefs.faceIDForAll ? [deny, open] : [deny, allow], intentIdentifiers: []),
      // risky, or not shown in full: decide in the app
      UNNotificationCategory(identifier: "RISKY", actions: [deny, open], intentIdentifiers: []),
      UNNotificationCategory(identifier: "QUESTION", actions: [open], intentIdentifiers: []),
      UNNotificationCategory(identifier: "PLAN", actions: [open], intentIdentifiers: []),
    ]
  }

  static func askForNotifications() async -> Bool {
    let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    if granted { UIApplication.shared.registerForRemoteNotifications() }
    return granted
  }

  func application(_ app: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    #if DEBUG
    let env = "sandbox"
    #else
    let env = "production"
    #endif
    model.setPushToken(token.map { String(format: "%02x", $0) }.joined(), env: env)
  }

  func application(_ app: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    print("push: \(error.localizedDescription)")
  }

  // while the app is open the card is already on screen
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
    -> UNNotificationPresentationOptions {
    await MainActor.run { model.anyConnected } ? [] : [.banner, .sound, .list]
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let action = response.actionIdentifier
    guard action == "ALLOW" || action == "DENY", let blob = response.notification.request.content.userInfo["x"] as? String else { return }
    await answer(blob: blob, allow: action == "ALLOW")
  }

  /// Everything comes from inside the seal: which request, what kind, whether Allow is allowed here.
  /// The relay could resend an old notification or change its buttons, but not this.
  private func answer(blob: String, allow: Bool) async {
    guard let (link, info) = model.openPush(blob), let id = info["id"] as? String else { return }
    let live = (info["exp"] as? Double).map { $0 > Date().timeIntervalSince1970 * 1000 } ?? false
    if allow {
      let quick = info["kind"] as? String == "permission" && info["quick"] as? Bool == true && info["risky"] as? Bool != true
      guard live, quick, !model.prefs.faceIDForAll else { return }
    }
    _ = await model.answer(request: id, on: link, allow: allow)
  }
}

/// Settings → Notifications.
struct NotificationRow: View {
  @State private var status: UNAuthorizationStatus = .notDetermined

  var body: some View {
    Group {
      switch status {
      case .authorized, .provisional, .ephemeral:
        Label("On", systemImage: "bell.badge").foregroundStyle(.secondary)
      case .denied:
        Button("Turn on in Settings") {
          if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
        }
      default:
        Button("Turn on notifications") { Task { _ = await AppDelegate.askForNotifications(); await load() } }
      }
    }
    .task { await load() }
  }

  private func load() async { status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus }
}
