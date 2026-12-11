// The one screen that matters: what needs you, then every session on every paired Mac.

import SwiftUI

struct HomeView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.colorScheme) private var scheme
  @State private var showSettings = false
  @State private var showArchived = false
  @State private var path = NavigationPath()

  var body: some View {
    NavigationStack(path: $path) {
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          FleetHeader()
          if !model.requests.isEmpty {
            VStack(spacing: 12) {
              SectionTitle(text: "Needs you", count: model.requests.count)
              ForEach(model.requests) { RequestCard(item: $0) }
            }
            .transition(.move(edge: .top).combined(with: .opacity))
          }
          sessions
          TodayCard()
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 32)
        .animation(.snappy, value: model.requests.map(\.id))
      }
      .background(Surface.page(scheme).ignoresSafeArea())
      .navigationTitle("Agent Buddy")
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Button { showSettings = true } label: { Image(systemName: "gearshape") }
            .accessibilityLabel("Settings")
        }
      }
      .navigationDestination(for: SessionRef.self) { SessionView(ref: $0) }
      .sheet(isPresented: $showSettings) { SettingsView() }
      .refreshable { await model.refresh() }
    }
    .tint(Theme.orange)
  }

  @ViewBuilder private var sessions: some View {
    // sessions quiet for 12 hours are in the archive (the bridge decides), closed until you open it
    let all = model.sortedSessions
    let list = all.filter { !$0.value.isArchived }
    let archived = all.filter { $0.value.isArchived }
    VStack(spacing: 10) {
      SectionTitle(text: "Sessions", count: list.count)
      if list.isEmpty {
        Card {
          HStack(spacing: 14) {
            BuddyFace(mood: model.anyConnected ? .sleep : .offline, size: 44)
            VStack(alignment: .leading, spacing: 4) {
              Text(model.anyConnected ? "All quiet" : "Not connected").font(.headline).fontDesign(.rounded)
              Text(!model.anyConnected ? "Your Mac shows up when it's awake and Blip is running."
                   : archived.isEmpty ? "Sessions you start in the terminal, VS Code or the desktop app show up here."
                   : "Nothing is going on. The quiet sessions are in the archive.")
                .font(.subheadline).foregroundStyle(.secondary)
            }
          }
        }
      } else {
        card(list)
      }
      if !archived.isEmpty {
        Button { withAnimation(.snappy) { showArchived.toggle() } } label: {
          HStack(spacing: 8) {
            Image(systemName: "archivebox")
            Text("Archived")
            Text("\(archived.count)").monospacedDigit().foregroundStyle(.tertiary)
            Spacer()
            Image(systemName: "chevron.down").font(.caption.weight(.semibold))
              .rotationEffect(.degrees(showArchived ? 180 : 0))
          }
          .font(.subheadline.weight(.medium))
          .foregroundStyle(.secondary)
          .padding(.horizontal, 4)
          .padding(.vertical, 6)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Archived, \(archived.count) session\(archived.count == 1 ? "" : "s"), quiet for 12 hours")
        .accessibilityValue(showArchived ? "Shown" : "Hidden")
        if showArchived {
          card(archived).opacity(0.75)
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
      }
    }
  }

  private func card(_ list: [Item<Session>]) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(list.enumerated()), id: \.element.id) { i, item in
        NavigationLink(value: SessionRef(item)) { SessionRow(item: item) }
          .buttonStyle(.plain)
        if i < list.count - 1 { Divider().padding(.leading, 66) }
      }
    }
    .background(Surface.card(scheme), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    .overlay { RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Surface.line(scheme)) }
  }
}

/// A session by address, so a screen follows it as its state changes.
struct SessionRef: Hashable {
  let mac: String
  let id: String
  init(_ item: Item<Session>) { mac = item.link.id; id = item.value.id }
  init(mac: String, id: String) { self.mac = mac; self.id = id }
}

/// The big face up top: the mood of everything at once, and how each Mac is connected.
struct FleetHeader: View {
  @Environment(AppModel.self) private var model

  private var mood: Mood {
    if !model.requests.isEmpty { return .waiting }
    if !model.anyConnected { return .offline }
    if model.sessions.contains(where: { $0.value.isBusy }) { return .busy }
    if model.activeSessions.isEmpty { return .sleep }
    return .idle
  }

  private var headline: String {
    let waiting = model.requests.count
    let busy = model.sessions.filter { $0.value.isBusy }.count
    if !model.anyConnected { return model.links.contains { $0.phase == .connecting || $0.phase == .handshaking } ? "Connecting…" : "Not connected" }
    var parts: [String] = []
    if waiting > 0 { parts.append("\(waiting) need\(waiting == 1 ? "s" : "") you") }
    if busy > 0 { parts.append("\(busy) working") }
    if parts.isEmpty { return model.activeSessions.isEmpty ? "No sessions" : "All done" }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    HStack(spacing: 16) {
      BuddyFace(mood: mood, size: 76)
        .padding(10)
        .background(Circle().fill(mood == .waiting ? Theme.orange.opacity(0.12) : Color.secondary.opacity(0.08)))
      VStack(alignment: .leading, spacing: 8) {
        Text(headline).font(.title2.weight(.bold)).fontDesign(.rounded)
          .contentTransition(.numericText())
          .animation(.snappy, value: headline)
        VStack(alignment: .leading, spacing: 4) {
          ForEach(model.links) { MacChip(link: $0) }
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.top, 8)
  }
}

struct MacChip: View {
  let link: MacLink
  var body: some View {
    HStack(spacing: 6) {
      Circle().fill(color).frame(width: 7, height: 7)
      Text(link.name).font(.footnote.weight(.medium)).lineLimit(1)
      Text(phaseText).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
    }
  }

  private var color: Color {
    switch link.phase {
    case .ready: Theme.green
    case .connecting, .handshaking: Theme.orange
    case .removed, .failed: Theme.red
    default: .gray
    }
  }

  private var phaseText: String {
    switch link.phase {
    case .ready: link.isDemo ? "demo" : ""
    case .idle: "paused"
    case .connecting: "connecting"
    case .handshaking: "saying hello"
    case .waiting: "waiting for a yes on the Mac"
    case .macAway: "asleep or offline"
    case .failed: "can't connect"
    case .removed: "removed this phone"
    }
  }
}

struct SessionRow: View {
  let item: Item<Session>
  private var s: Session { item.value }

  var body: some View {
    HStack(spacing: 12) {
      BuddyFace(mood: Mood(s), size: 40, animated: s.isBusy)
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(s.label).font(.body.weight(.semibold)).lineLimit(1)
          if s.isWaiting {
            Text("needs you").font(.caption2.weight(.bold)).foregroundStyle(.white)
              .padding(.horizontal, 6).padding(.vertical, 2).background(Theme.orange, in: Capsule())
          }
        }
        Text(line).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
        if let t = s.todos, t.total > 0, s.isBusy {
          ProgressView(value: Double(t.done), total: Double(t.total)).tint(Theme.orange).frame(maxWidth: 140)
        }
      }
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 4) {
        TimelineView(.periodic(from: .now, by: 30)) { _ in
          Text(when).font(.caption).monospacedDigit().foregroundStyle(.secondary)
        }
        SurfaceBadge(surface: s.surface).labelStyle(.iconOnly)
      }
      Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .contentShape(Rectangle())
  }

  private var line: String {
    if s.isWaiting { return s.action.isEmpty ? "Waiting for you" : s.action }
    if s.isBusy { return s.action.isEmpty ? "Working" : s.action }
    if s.result == "error" { return "Stopped with an error" }
    return s.prompt.flatMap { $0.isEmpty ? nil : "“\($0)”" } ?? "Ready"
  }

  private var when: String {
    let now = item.link.macTime.timeIntervalSince1970 * 1000
    return elapsed(now - s.since)
  }
}

struct TodayCard: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    let todays = model.links.compactMap { $0.state?.today }
    let limits = model.links.flatMap { $0.state?.usage ?? [] }
    if !todays.isEmpty {
      VStack(spacing: 10) {
        SectionTitle(text: "Today")
        Card {
          VStack(spacing: 16) {
            HStack {
              stat("\(todays.map(\.prompts).reduce(0, +))", "prompts")
              stat("\(todays.map(\.tools).reduce(0, +))", "tool calls")
              stat(elapsed(todays.map(\.workMs).reduce(0, +)), "working")
            }
            ForEach(todays.compactMap(\.waitLine).filter { !$0.isEmpty }, id: \.self) { line in
              Text(line).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            if !limits.isEmpty {
              VStack(spacing: 10) {
                ForEach(limits, id: \.self) { l in
                  VStack(alignment: .leading, spacing: 4) {
                    HStack {
                      Text(l.name ?? l.label ?? "Limit").font(.footnote)
                      Spacer()
                      Text("\(Int(l.used ?? 0))% used").font(.footnote).monospacedDigit().foregroundStyle(.secondary)
                    }
                    ProgressView(value: min(100, l.used ?? 0), total: 100)
                      .tint((l.used ?? 0) > 85 ? Theme.red : (l.used ?? 0) > 60 ? Theme.orange : Theme.green)
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  private func stat(_ value: String, _ label: String) -> some View {
    VStack(spacing: 2) {
      Text(value).font(.title3.weight(.bold)).fontDesign(.rounded).monospacedDigit()
      Text(label).font(.caption).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity)
  }
}
