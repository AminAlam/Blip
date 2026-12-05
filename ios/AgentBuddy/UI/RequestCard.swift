// A request waiting for you: a permission (the real command, Deny / Allow), a question from
// Claude (its options as buttons), or a finished plan (Keep planning / Approve). The desk can
// answer too; whichever answers first wins, and the card goes away.

import SwiftUI

struct RequestCard: View {
  let item: Item<Request>
  var showSession = true
  @Environment(AppModel.self) private var model
  @State private var sending = false
  @State private var error: String?
  @State private var picked: [String: Set<String>] = [:]
  @State private var note = ""
  @State private var askingNote = false
  @State private var showPlan = false
  @State private var askingAlways = false
  @State private var expanded = false
  @State private var done = 0

  private var r: Request { item.value }
  private var session: Session? { item.link.state?.sessions.first { $0.id == r.session } }

  var body: some View {
    Card(accent: r.isRisky ? Theme.red : Theme.orange) {
      VStack(alignment: .leading, spacing: 12) {
        header
        switch r.kind {
        case "question": questions
        case "plan": plan
        default: permission
        }
        if let error {
          Label(error, systemImage: "exclamationmark.triangle.fill")
            .font(.footnote).foregroundStyle(Theme.red)
        }
      }
    }
    .sensoryFeedback(.success, trigger: done)
    .alert(r.kind == "plan" ? "What should change?" : "Tell Claude why", isPresented: $askingNote) {
      TextField("Optional", text: $note)
      if r.kind == "plan" {
        Button("Keep planning") { run { try await item.link.deny(r, message: note.isEmpty ? "Keep planning." : note) } }
      } else {
        Button("Deny") { run { try await item.link.deny(r, message: note) } }
        Button("Deny and stop Claude", role: .destructive) { run { try await item.link.deny(r, message: note, interrupt: true) } }
      }
      Button("Cancel", role: .cancel) {}
    }
    .confirmationDialog("Don't ask again", isPresented: $askingAlways, titleVisibility: .visible) {
      Button("Allow, and remember") {
        run(auth: true, reason: "Allow, and don't ask again") { try await item.link.allow(r, always: (r.always ?? []).map(\.i)) }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text((r.always ?? []).map { "• \($0.text)" }.joined(separator: "\n"))
    }
  }

  /// A command longer than its box must be read in full before Allow.
  private var mustExpand: Bool {
    guard let c = r.command, !expanded else { return false }
    return CodeBlock.isLong(c, lines: 8)
  }

  // ---------------------------------------------------------------- pieces

  @ViewBuilder private var header: some View {
    if showSession {
    HStack(alignment: .center, spacing: 10) {
        BuddyFace(mood: .waiting, size: 30, animated: false)
        VStack(alignment: .leading, spacing: 1) {
          Text(r.label).font(.subheadline.weight(.semibold)).lineLimit(1)
          HStack(spacing: 6) {
            if item.link.state != nil, model.links.count > 1 { Text(item.link.name).font(.caption2).foregroundStyle(.secondary) }
            SurfaceBadge(surface: session?.surface)
          }
        }
      Spacer(minLength: 4)
      age
    }
    }
  }

  private var age: some View {
    TimelineView(.periodic(from: .now, by: 15)) { _ in
      Text(elapsed(item.link.macTime.timeIntervalSince1970 * 1000 - r.at) + " ago")
        .font(.caption).monospacedDigit().foregroundStyle(.secondary)
    }
  }

  private var titleRow: some View {
    HStack(spacing: 8) {
      Text(r.title).font(.title3.weight(.semibold)).fontDesign(.rounded)
      if r.isRisky {
        Label("Careful", systemImage: "exclamationmark.shield.fill")
          .font(.caption.weight(.bold)).foregroundStyle(.white)
          .padding(.horizontal, 8).padding(.vertical, 3)
          .background(Theme.red, in: Capsule())
      }
      if !showSession {
        Spacer(minLength: 4)
        age
      }
    }
  }

  @ViewBuilder private var permission: some View {
    titleRow
    if let d = r.description, !d.isEmpty { Text(d).font(.subheadline).foregroundStyle(.secondary) }
    if let file = r.file {
      Label(file, systemImage: "doc").font(.footnote.monospaced()).lineLimit(2).truncationMode(.head)
    }
    if let c = r.command { CodeBlock(text: c, lines: 8, expanded: $expanded) }
    if let p = r.preview, !p.isEmpty { CodeBlock(text: p, lines: 10) }
    if r.hidden == true {
      warning("This had invisible characters. They're spelled out above, like ⟨U+202E⟩. Read it carefully.")
    }
    if r.commandCut == true {
      warning("Too long to show in full here, so it can't be allowed from the phone. Answer it at your Mac, or deny it.")
    } else if r.cut == true {
      warning("Only the start is shown\(r.length.map { ", of \($0) characters" } ?? ""). Allowing approves all of it.")
    }
    HStack(spacing: 10) {
      Button { run { try await item.link.deny(r) } } label: {
        Text("Deny").frame(maxWidth: .infinity)
      }
      .buttonStyle(Pill(kind: .quiet))
      Button {
        if mustExpand { withAnimation(.snappy) { expanded = true }; return }
        let careful = r.isRisky || r.cut == true || model.prefs.faceIDForAll
        run(auth: careful, reason: "Allow: \(r.command ?? r.title)") { try await item.link.allow(r) }
      } label: {
        Label(mustExpand ? "Read it all" : "Allow", systemImage: mustExpand ? "text.magnifyingglass" : r.isRisky ? "faceid" : "checkmark")
          .frame(maxWidth: .infinity)
      }
      .buttonStyle(Pill(kind: r.isRisky ? .danger : .primary))
      .disabled(r.commandCut == true)
      Menu {
        if r.canAlways == true, let rules = r.always, !rules.isEmpty, r.commandCut != true {
          Button { askingAlways = true } label: {
            Label("Allow, and don't ask again…", systemImage: "checkmark.seal")
          }
        }
        Button { note = ""; askingNote = true } label: { Label("Deny with a note…", systemImage: "text.bubble") }
        Button(role: .destructive) { run { try await item.link.deny(r, message: "Stopped from the phone.", interrupt: true) } } label: {
          Label("Deny and stop Claude", systemImage: "stop.circle")
        }
      } label: {
        Image(systemName: "ellipsis").frame(width: 22, height: 22)
      }
      .buttonStyle(Pill(kind: .quiet, square: true))
    }
    .disabled(sending)
  }

  @ViewBuilder private var questions: some View {
    ForEach(r.questions ?? [], id: \.question) { q in
      VStack(alignment: .leading, spacing: 8) {
        if let h = q.header, !h.isEmpty {
          Text(h.uppercased()).font(.caption2.weight(.bold)).tracking(0.6).foregroundStyle(Theme.orange)
        }
        Text(q.question).font(.headline).fontDesign(.rounded)
        ForEach(q.options, id: \.label) { o in
          let on = picked[q.question, default: []].contains(o.label)
          Button { toggle(q, o.label) } label: {
            HStack(alignment: .top, spacing: 10) {
              Image(systemName: q.multiSelect == true ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle"))
                .foregroundStyle(on ? Theme.orange : .secondary)
                .font(.body)
              VStack(alignment: .leading, spacing: 2) {
                Text(o.label).font(.body.weight(.medium)).multilineTextAlignment(.leading)
                if let d = o.description, !d.isEmpty {
                  Text(d).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.leading)
                }
              }
              Spacer(minLength: 0)
            }
            .padding(12)
            .background(on ? Theme.orange.opacity(0.12) : Color.secondary.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
    }
    HStack(spacing: 10) {
      Button { run { try await item.link.deny(r, message: "I'll answer at my desk.") } } label: {
        Text("Skip").frame(maxWidth: .infinity)
      }
      .buttonStyle(Pill(kind: .quiet))
      Button {
        var answers: [String: Any] = [:]
        for q in r.questions ?? [] {
          let p = q.options.map(\.label).filter { picked[q.question, default: []].contains($0) }
          if !p.isEmpty { answers[q.question] = q.multiSelect == true ? p : p[0] }
        }
        run(auth: model.prefs.faceIDForAll, reason: "Answer Claude") { try await item.link.answer(r, answers) }
      } label: {
        Label("Answer", systemImage: "paperplane.fill").frame(maxWidth: .infinity)
      }
      .buttonStyle(Pill(kind: .primary))
      .disabled(!(r.questions ?? []).allSatisfy { !picked[$0.question, default: []].isEmpty })
    }
    .disabled(sending)
  }

  @ViewBuilder private var plan: some View {
    titleRow
    let text = r.plan ?? ""
    Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
      .font(.callout)
      .lineLimit(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(12)
      .background(Color.secondary.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    if text.split(separator: "\n").count > 12 || text.count > 700 {
      Button("Read the whole plan") { showPlan = true }.font(.footnote.weight(.semibold)).tint(Theme.orange)
    }
    HStack(spacing: 10) {
      Button { note = ""; askingNote = true } label: { Text("Keep planning").frame(maxWidth: .infinity) }
        .buttonStyle(Pill(kind: .quiet))
      Button { run(auth: model.prefs.faceIDForAll, reason: "Approve the plan") { try await item.link.allow(r) } } label: {
        Label("Approve", systemImage: "checkmark").frame(maxWidth: .infinity)
      }
      .buttonStyle(Pill(kind: .primary))
    }
    .disabled(sending)
    .sheet(isPresented: $showPlan) {
      NavigationStack {
        ScrollView {
          Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
            .textSelection(.enabled)
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle("The plan")
        .inlineTitle()
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showPlan = false } } }
      }
    }
  }

  private func warning(_ text: String) -> some View {
    Label(text, systemImage: "exclamationmark.triangle.fill")
      .font(.footnote)
      .foregroundStyle(Theme.red)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  // ---------------------------------------------------------------- actions

  private func toggle(_ q: Question, _ label: String) {
    var set = picked[q.question, default: []]
    if q.multiSelect == true {
      if set.contains(label) { set.remove(label) } else { set.insert(label) }
    } else {
      set = [label]
    }
    picked[q.question] = set
  }

  private func run(auth: Bool = false, reason: String = "", _ work: @escaping () async throws -> Void) {
    error = nil
    sending = true
    Task {
      defer { sending = false }
      if auth, !(await Auth.confirm(reason)) { return }
      do {
        try await work()
        done += 1
      } catch {
        self.error = error.localizedDescription
      }
    }
  }
}

/// The app's buttons: rounded, full width in a row, one strong colour at most.
struct Pill: ButtonStyle {
  enum Kind { case primary, quiet, danger }
  let kind: Kind
  var square = false
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.semibold))
      .padding(.vertical, 13)
      .padding(.horizontal, square ? 13 : 16)
      .foregroundStyle(kind == .quiet ? Color.primary : Color.white)
      .background(background.opacity(enabled ? 1 : 0.45), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .animation(.snappy(duration: 0.15), value: configuration.isPressed)
  }

  private var background: Color {
    switch kind {
    case .primary: Theme.orange
    case .danger: Theme.red
    case .quiet: Color.secondary.opacity(0.14)
    }
  }
}
