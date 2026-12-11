// Pairing: scan the code your Mac shows (Blip → Pair a Phone…), or paste its link.

import SwiftUI

struct PairView: View {
  var firstRun = false
  @Environment(AppModel.self) private var model
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dismiss) private var dismiss
  @State private var pasted = ""
  @State private var scanning = false

  var body: some View {
    ScrollView {
      VStack(spacing: 24) {
        VStack(spacing: 14) {
          BuddyFace(mood: waiting != nil ? .waiting : pairing == nil ? .idle : .busy, size: 112)
          Text(waiting != nil ? "Say yes on your Mac" : firstRun ? "Your agents, in your pocket" : "Pair another Mac")
            .font(.largeTitle.weight(.bold)).fontDesign(.rounded).multilineTextAlignment(.center)
          Text(waiting != nil ? "Blip on \(waiting!.name) is asking whether to pair this phone. Check that it shows these six digits:" : "See every Claude Code session on your Mac, in the terminal, VS Code or the desktop app. Answer its questions and approve its commands from here.")
            .font(.body).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(.top, firstRun ? 28 : 8)

        if let link = waiting {
          waitingCard(link)
        } else if let link = pairing {
          Card {
            HStack(spacing: 14) {
              ProgressView()
              VStack(alignment: .leading, spacing: 2) {
                Text("Pairing with \(link.name)…").font(.headline)
                Text(progress(link.phase)).font(.subheadline).foregroundStyle(.secondary)
              }
              Spacer()
              Button("Cancel") { model.cancelPairing() }
            }
          }
        } else {
          Card {
            VStack(alignment: .leading, spacing: 14) {
              step(1, "On your Mac, click Blip in the menu bar.")
              step(2, "Turn on **Phone access**, then choose **Pair a Phone…**")
              step(3, "Scan the code it shows.")
              step(4, "Say yes there, once both show the same six digits.")
            }
          }
          #if os(iOS)
          Button { scanning = true } label: {
            Label("Scan the code", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
          }
          .buttonStyle(Pill(kind: .primary))
          #endif
          VStack(alignment: .leading, spacing: 8) {
            Text("Or paste the pairing link").font(.footnote).foregroundStyle(.secondary)
            HStack(spacing: 8) {
              TextField("agentbuddy://pair/…", text: $pasted)
                .font(.footnote.monospaced())
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .padding(12)
                .background(Surface.card(scheme), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              Button("Pair") { model.pair(with: pasted) }
                .buttonStyle(Pill(kind: .quiet))
                .disabled(pasted.isEmpty)
            }
          }
        }

        if let e = model.pairingError ?? failure {
          Label(e, systemImage: "exclamationmark.triangle.fill")
            .font(.subheadline).foregroundStyle(Theme.red)
            .frame(maxWidth: .infinity, alignment: .leading)
        }

        if firstRun {
          Button("Look around first, with a demo") { model.startDemo() }
            .font(.subheadline.weight(.medium))
            .tint(.secondary)
        }

        Text("Messages between your phone and your Mac are end-to-end encrypted. The relay that carries them can't read them.")
          .font(.caption).foregroundStyle(.tertiary).multilineTextAlignment(.center)
          .padding(.top, 8)
      }
      .padding(.horizontal, 22)
      .padding(.bottom, 24)
    }
    .background(Surface.page(scheme).ignoresSafeArea())
    .tint(Theme.orange)
    .onChange(of: model.links.count) { old, new in if new > old, !firstRun { dismiss() } }
    #if os(iOS)
    .sheet(isPresented: $scanning) {
      ScannerSheet { code in
        scanning = false
        model.pair(with: code)
      }
    }
    #endif
  }

  /// A pairing under way (not one that failed), and the same once it waits for a yes on the Mac.
  private var pairing: MacLink? {
    guard let l = model.pairingLink else { return nil }
    if case .failed = l.phase { return nil }
    return l
  }
  private var waiting: MacLink? { pairing?.isWaiting == true ? pairing : nil }

  @ViewBuilder private func waitingCard(_ link: MacLink) -> some View {
    Card {
      Text(spaced(link.pairCode)).font(.system(size: 42, weight: .bold, design: .rounded)).monospacedDigit()
        .frame(maxWidth: .infinity)
        .accessibilityLabel(link.pairCode.map(String.init).joined(separator: " "))
    }
    Card {
      VStack(alignment: .leading, spacing: 12) {
        Label { Text("The same digits: choose **Pair** there.") } icon: { Image(systemName: "checkmark").foregroundStyle(Theme.orange) }
        Label { Text("Different digits: another phone is asking. Choose **Don’t Pair**.") } icon: { Image(systemName: "xmark").foregroundStyle(Theme.orange) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    Text(link.phase == .waiting ? "Blip doesn’t let strangers in, however nicely they scan. It waits until \((link.waitUntil ?? .now).formatted(date: .omitted, time: .shortened))."
         : "Reaching \(link.name) again…")
      .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
    Button("Cancel") { model.cancelPairing() }
  }

  private var failure: String? {
    if case let .failed(why) = model.pairingLink?.phase { return why }
    return nil
  }

  private func progress(_ p: MacLink.Phase) -> String {
    switch p {
    case .connecting: "Reaching the relay"
    case .macAway: "Waiting for your Mac to answer"
    case .handshaking: "Checking keys"
    default: ""
    }
  }

  private func step(_ n: Int, _ text: LocalizedStringKey) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text("\(n)").font(.subheadline.weight(.bold)).foregroundStyle(.white)
        .frame(width: 24, height: 24).background(Circle().fill(Theme.orange))
      Text(text).font(.body)
    }
  }
}
