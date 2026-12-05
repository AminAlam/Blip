// For the Mac harness only (check.sh): in the command line tools' SDK, SwiftUI's @State is a macro
// whose plugin ships with Xcode alone. check.sh copies the app's code and swaps @State for this,
// which behaves the same, built on @StateObject. Xcode builds the app with the real @State.

import SwiftUI

@propertyWrapper
struct HarnessState<Value>: DynamicProperty {
  final class Box: ObservableObject {
    @Published var value: Value
    init(_ v: Value) { value = v }
  }

  @StateObject private var box: Box
  init(wrappedValue: Value) { _box = StateObject(wrappedValue: Box(wrappedValue)) }
  var wrappedValue: Value {
    get { box.value }
    nonmutating set { box.value = newValue }
  }
  var projectedValue: Binding<Value> { Binding(get: { box.value }, set: { box.value = $0 }) }
}
