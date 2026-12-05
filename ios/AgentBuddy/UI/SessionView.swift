// One session: what it's doing, what it asked, and a box to send it a message.

import SwiftUI

struct SessionView: View {
  let ref: SessionRef
  @Environment(AppModel.self) private var model
  @Environment(\.colorScheme) private var scheme
  @State private var text = ""
  @State private var sending = false
  @State private var error: String?
  @State private var sent = 0
  @FocusState private var typing: Bool

  private var link: MacLink? { model.link(id: ref.mac) }
  private var session: Session? { link?.state?.sessions.first { $0.id == ref.id } }

  var body: some View {
    Group {
      if let link, let s = session {
        content(link, s)
      } else {
        ContentUnavailableView("This session has ended", systemImage: "moon.zzz",
                               description: Text("It closed, or its Mac went to sleep."))
      }
    }
    .background(Surface.page(scheme).ignoresSafeArea())
    .navigationTitle(session?.label ?? "Session")
    .inlineTitle()
  }

  private func content(_ link: MacLink, _ s: Session) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        header(s, link)
        status(s, link)
        ForEach(model.requests.filter { $0.link === link && $0.value.session == s.id }) {
          RequestCard(item: $0, showSession: false)
        }
        if let p = s.prompt, !p.isEmpty {
          VStack(alignment: .leading, spacing: 6) {
            SectionTitle(text: "Your last message")
            Text(p)
              .font(.callout)
              .padding(14)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Theme.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
          }
        }
      }
      .padding(16)
      .padding(.bottom, 12)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom) { composer(s, link) }
    .sensoryFeedback(.success, trigger: sent)
  }

  private func header(_ s: Session, _ link: MacLink) -> some View {
    HStack(spacing: 14) {
      BuddyFace(mood: Mood(s), size: 64)
      VStack(alignment: .leading, spacing: 5) {
        Text(s.label).font(.title2.weight(.bold)).fontDesign(.rounded).lineLimit(2)
        HStack(spacing: 8) {
          Label(s.project, systemImage: "folder").font(.caption).foregroundStyle(.secondary)
          SurfaceBadge(surface: s.surface)
          if let m = s.mode, !m.isEmpty, m != "default" {
            Text(modeName(m)).font(.caption2.weight(.semibold))
              .padding(.horizontal, 6).padding(.vertical, 2)
              .background(Color.secondary.opacity(0.14), in: Capsule())
          }
        }
        if model.links.count > 1 { Text(link.name).font(.caption).foregroundStyle(.secondary) }
      }
    }
  }

  private func status(_ s: Session, _ link: MacLink) -> some View {
    Card {
      VStack(alignment: .leading, spacing: 12) {
        TimelineView(.periodic(from: .now, by: 5)) { _ in
          let since = elapsed(link.macTime.timeIntervalSince1970 * 1000 - s.since)
          Text(s.isWaiting ? "Waiting for you · \(since)" : s.isBusy ? "Working · \(since)" : idleLine(s, since))
            .font(.headline).fontDesign(.rounded)
            .foregroundStyle(s.isWaiting ? Theme.orange : .primary)
        }
        if s.isBusy || s.isWaiting, !s.action.isEmpty {
          Label(s.action, systemImage: icon(s.icon)).font(.subheadline).lineLimit(2)
        }
        if let t = s.todos, t.total > 0 {
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              Text(t.task?.isEmpty == false ? t.task! : "Tasks").font(.subheadline).lineLimit(1)
              Spacer()
              Text("\(t.done) of \(t.total)").font(.caption).monospacedDigit().foregroundStyle(.secondary)
            }
            ProgressView(value: Double(t.done), total: Double(t.total)).tint(Theme.orange)
          }
        }
        if s.isBusy, (s.tools ?? 0) > 0 {
          Text("\(s.tools ?? 0) tool call\(s.tools == 1 ? "" : "s")\((s.files ?? 0) > 0 ? ", \(s.files ?? 0) file\(s.files == 1 ? "" : "s") changed" : "") this turn")
            .font(.caption).foregroundStyle(.secondary)
        }
      }
    }
  }

  @ViewBuilder private func composer(_ s: Session, _ link: MacLink) -> some View {
    VStack(spacing: 6) {
      if let error {
        Text(error).font(.footnote).foregroundStyle(Theme.red).frame(maxWidth: .infinity, alignment: .leading)
      }
      if s.inbox == false {
        Label("This session can't take messages: it needs Claude Code 2.1.224 or later.", systemImage: "tray.slash")
          .font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
      } else {
        HStack(alignment: .bottom, spacing: 8) {
          TextField(s.isBusy ? "Add to what Claude is doing…" : "Message \(s.label)…", text: $text, axis: .vertical)
            .lineLimit(1...6)
            .focused($typing)
            .padding(.horizontal, 14).padding(.vertical, 11)
            .background(Surface.card(scheme), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Surface.line(scheme)) }
          Button { send(s, link) } label: {
            Image(systemName: sending ? "ellipsis" : "arrow.up")
              .font(.body.weight(.bold))
              .frame(width: 40, height: 40)
              .foregroundStyle(.white)
              .background(Circle().fill(Theme.orange.opacity(canSend ? 1 : 0.35)))
          }
          .disabled(!canSend)
          .accessibilityLabel("Send")
        }
        Text("Claude gets it as a message from your phone, like one from another session.")
          .font(.caption2).foregroundStyle(.tertiary).frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 6)
    .background(.bar)
  }

  private var canSend: Bool { !sending && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  private func send(_ s: Session, _ link: MacLink) {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !message.isEmpty else { return }
    error = nil
    sending = true
    Task {
      defer { sending = false }
      if model.prefs.faceIDForMessages, !(await Auth.confirm("Send a message to \(s.label)")) { return }
      do {
        try await link.send(message, to: s.id)
        text = ""
        typing = false
        sent += 1
      } catch {
        self.error = error.localizedDescription
      }
    }
  }

  private func idleLine(_ s: Session, _ since: String) -> String {
    if s.result == "error" { return "Stopped with an error · \(since) ago" }
    if s.result == "done", let d = s.lastDuration, d > 0 { return "Done in \(elapsed(d)) · \(since) ago" }
    return "Ready · \(since)"
  }

  private func modeName(_ m: String) -> String {
    switch m {
    case "plan": "Plan mode"
    case "acceptEdits": "Accepting edits"
    case "bypassPermissions": "Bypassing prompts"
    case "auto": "Auto mode"
    case "dontAsk": "Don't ask"
    default: m
    }
  }

  private func icon(_ name: String?) -> String {
    switch name {
    case "run": "terminal"
    case "edit": "pencil"
    case "read": "doc.text"
    case "find": "magnifyingglass"
    case "web": "globe"
    case "agent": "person.2"
    case "todo": "checklist"
    case "think": "brain"
    case "mcp": "puzzlepiece.extension"
    default: "circle.dotted"
    }
  }
}
