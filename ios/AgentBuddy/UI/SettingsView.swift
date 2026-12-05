// Paired Macs, Face ID, notifications.

import SwiftUI

struct SettingsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var pairing = false
  @State private var forgetting: MacLink?

  var body: some View {
    @Bindable var model = model
    NavigationStack {
      Form {
        Section {
          ForEach(model.links) { link in
            HStack(spacing: 12) {
              BuddyFace(mood: link.phase == .ready ? .idle : .offline, size: 34, animated: false)
              VStack(alignment: .leading, spacing: 2) {
                Text(link.name).font(.body.weight(.medium))
                Text(detail(link)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                if !link.pairCode.isEmpty {
                  Text("Code \(spaced(link.pairCode))").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
              }
              Spacer()
              Button(role: .destructive) { forgetting = link } label: { Image(systemName: "minus.circle") }
                .buttonStyle(.borderless)
                .accessibilityLabel("Forget \(link.name)")
            }
          }
          Button { pairing = true } label: { Label("Pair a Mac", systemImage: "plus") }
        } header: {
          Text("Macs")
        } footer: {
          Text("Forgetting a Mac here doesn't remove this phone from it. On the Mac: Claude Buddy → Phone access → Phones.")
        }

        Section {
          Toggle("Risky commands", isOn: $model.prefs.faceIDForRisky).disabled(true)
          Toggle("Every approval", isOn: $model.prefs.faceIDForAll)
          Toggle("Messages to Claude", isOn: $model.prefs.faceIDForMessages)
        } header: {
          Text("Ask for Face ID before")
        } footer: {
          Text("Risky commands (rm -rf, sudo, force-pushes, piping downloads into a shell…) and \"don't ask again\" always need Face ID.")
        }

        Section("Notifications") {
          #if os(iOS)
          NotificationRow()
          #else
          Text("On iPhone only")
          #endif
        }

        Section {
          LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "–")
          Link("How it works", destination: URL(string: "https://github.com/AminAlam/claude-buddy/blob/main/docs/05-phone.md")!)
          Link("Source code", destination: URL(string: "https://github.com/AminAlam/claude-buddy")!)
        } header: {
          Text("About")
        } footer: {
          Text("Agent Buddy is an independent project. It isn't made or endorsed by Anthropic.")
        }
      }
      .navigationTitle("Settings")
      .inlineTitle()
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
      .sheet(isPresented: $pairing) { PairView() }
      .confirmationDialog("Forget \(forgetting?.name ?? "this Mac")?", isPresented: .init(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                          titleVisibility: .visible) {
        Button("Forget", role: .destructive) { if let l = forgetting { model.forget(l) }; forgetting = nil }
      } message: {
        Text("You'll need a new pairing code to connect again.")
      }
    }
    .tint(Theme.orange)
  }

  private func detail(_ link: MacLink) -> String {
    if link.isDemo { return "Demo, no Mac needed" }
    let host = URL(string: link.pairing.relay)?.host ?? link.pairing.relay
    switch link.phase {
    case .ready: return "Connected via \(host)"
    case .macAway: return "Asleep or offline · \(host)"
    case .removed: return "This Mac removed this phone"
    case let .failed(why): return why
    default: return host
    }
  }
}
