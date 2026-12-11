// webkit <url> <script.js>: loads a page in WebKit, the engine of every browser on an iPhone, at a
// phone's size and off the screen, runs the script in it (the body of an async function) and prints
// what it returns as JSON. Built and run by test/webkit.mjs.

import AppKit
import WebKit

final class Runner: NSObject, WKNavigationDelegate {
  private let web: WKWebView
  private let window: NSWindow
  private let script: String

  init(url: URL, script: String) {
    self.script = script
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let frame = NSRect(x: 0, y: 0, width: 390, height: 844)
    web = WKWebView(frame: frame, configuration: config)
    window = NSWindow(contentRect: frame.offsetBy(dx: -5000, dy: -5000), styleMask: [.borderless], backing: .buffered, defer: false)
    super.init()
    // a window nobody can see counts as hidden, and a hidden page doesn't draw: say it's visible
    let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
    if web.responds(to: occlusion) {
      typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
      unsafeBitCast(web.method(for: occlusion), to: Setter.self)(web, occlusion, false)
    }
    window.contentView = web
    window.orderFrontRegardless()
    web.navigationDelegate = self
    web.load(URLRequest(url: url))
  }

  private func finish(_ error: String) -> Never {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
      switch result {
      case .success(let value):
        guard let data = try? JSONSerialization.data(withJSONObject: value as Any, options: [.fragmentsAllowed]) else { self.finish("no JSON") }
        print(String(decoding: data, as: UTF8.self))
        exit(0)
      case .failure(let e):
        self.finish(((e as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String) ?? "\(e)")
      }
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    finish("\(error)")
  }
}

let args = CommandLine.arguments
guard args.count == 3, let url = URL(string: args[1]), let script = try? String(contentsOfFile: args[2], encoding: .utf8) else {
  print("usage: webkit <url> <script.js>")
  exit(2)
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let runner = Runner(url: url, script: script)
DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
  FileHandle.standardError.write(Data("timed out\n".utf8))
  exit(1)
}
app.run()
