// Pair first; after that, the home screen.

import SwiftUI

struct RootView: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    Group {
      if model.links.isEmpty {
        PairView(firstRun: true)
      } else {
        HomeView()
          .safeAreaInset(edge: .bottom) {
            if model.isDemo { DemoBanner() }
          }
      }
    }
    .alert("Paired with \(model.justPaired?.name ?? "your Mac")", isPresented: .init(get: { model.justPaired != nil }, set: { if !$0 { model.justPaired = nil } })) {
      Button("OK") { model.justPaired = nil }
    } message: {
      Text("Your Mac shows a code next to this phone: \(spaced(model.justPaired?.pairCode ?? "")). If it shows a different one, someone else paired too: remove it there.")
    }
  }
}

/// "123 456"
func spaced(_ code: String) -> String {
  code.count == 6 ? "\(code.prefix(3)) \(code.suffix(3))" : code
}

struct DemoBanner: View {
  @Environment(AppModel.self) private var model
  @State private var pairing = false

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: "sparkles")
      Text("This is a demo.").font(.subheadline.weight(.semibold))
      Spacer()
      Button("Pair your Mac") { pairing = true }.font(.subheadline.weight(.semibold))
      Button { model.stopDemo() } label: { Image(systemName: "xmark") }.accessibilityLabel("End the demo")
    }
    .padding(.horizontal, 16).padding(.vertical, 12)
    .background(.thinMaterial, in: Capsule())
    .padding(.horizontal, 16).padding(.bottom, 8)
    .sheet(isPresented: $pairing) { PairView() }
  }
}
