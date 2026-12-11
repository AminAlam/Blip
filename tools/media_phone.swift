// The phone in the README's pictures: the real web app (relay/app) in WebKit, on a page as wide as an
// iPhone's, with Apple's own fonts. tools/media_story.py builds this and drives it:
//
//   phone <outdir> <css width> <css height> <pixels per css pixel>
//
// Commands come on stdin, one JSON object a line, with an "id", and each gets
// one line back ({"id", "ok", "t", "r"}):
//   {"load": url}              open a page
//   {"js": code}               run the body of an async function in it; "r" is what it returns
//   {"size": [w, h]}           the page's size, in css pixels
//   {"dark": true|false}
//   {"shot": path}             one picture
//   {"rec": true|false}        keep pictures, 30 a second: <outdir>/p%05d.png, and <outdir>/frames.jsonl
//                              with {"t", "f"} per tick (the machine's uptime, as tools/media_app.swift
//                              writes it, and the picture; one that looks the same is named again)
//
// Nothing appears on screen: the web view is in a window far outside every display. WebKit stops
// animations in windows nobody can see, so the view is told not to look (a private switch, as this
// is a build tool and not an app).
import AppKit
import WebKit

let args = CommandLine.arguments
guard args.count >= 5, var cssW = Double(args[2]), var cssH = Double(args[3]), let zoom = Double(args[4]) else {
  print("usage: phone <outdir> <css width> <css height> <pixels per css pixel>")
  exit(2)
}
let out = args[1]
setvbuf(stdout, nil, _IOLBF, 0)
try? FileManager.default.removeItem(atPath: out)
try! FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

// The time of day can be moved (blipClock.shift, in ms), like the Mac's and the bridge's, and a Mac's
// scroll bars have no place on a phone. A service worker isn't needed here.
let shim = """
(() => {
  const Real = Date;
  window.blipClock = { shift: \(args.count > 5 ? args[5] : "0") };
  window.Date = class extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() + blipClock.shift); }
    static now() { return Real.now() + blipClock.shift; }
  };
  delete Navigator.prototype.serviceWorker;
  addEventListener('DOMContentLoaded', () => {
    const s = new CSSStyleSheet();
    // TEMPORARY: overflow-anchor. Without it the app's home screen jumps by the robot's height when it
    // redraws (draw() in relay/app/app.js takes the robot out of the old page before the new one is in).
    // Take it out once the app keeps its place by itself, so a jump would show here too.
    s.replaceSync('::-webkit-scrollbar { display: none } html { scrollbar-width: none; overflow-anchor: none }'
      // WebKit's snapshots leave out backdrop blur, so what scrolls under the app's bars would show through
      // them sharply: solid bars are closest to what a phone shows.
      + '.bar.scrolled, .dock { background: var(--page) !important }');
    document.adoptedStyleSheets = [s];
  });
})();
"""
let cfg = WKWebViewConfiguration()
cfg.websiteDataStore = .nonPersistent()
cfg.userContentController.addUserScript(WKUserScript(source: shim, injectionTime: .atDocumentStart, forMainFrameOnly: true))
cfg.applicationNameForUserAgent = "Version/18.1 Safari/605.1.15"

func pixels(_ css: Double) -> Double { (css * zoom).rounded() }
/// WebKit's window has the displays' scale (1 or 2); the pictures are made in it at `zoom`, so the
/// view is `zoom` times as big as the page at 1x, and half that at 2x.
final class FlatWindow: NSWindow { override var backingScaleFactor: CGFloat { 1 } }
let view = WKWebView(frame: CGRect(x: 0, y: 0, width: pixels(cssW), height: pixels(cssH)), configuration: cfg)
let window = FlatWindow(contentRect: NSRect(x: -20000, y: -20000, width: pixels(cssW), height: pixels(cssH)), styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = view
let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
if view.responds(to: occlusion) {
  typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
  unsafeBitCast(view.method(for: occlusion), to: Setter.self)(view, occlusion, false)
}
window.orderFrontRegardless()
view.appearance = NSAppearance(named: .aqua)
view.pageZoom = zoom

/// The app keeps the phone's key in IndexedDB, and WebKit wraps stored keys with a master key that it
/// keeps in your keychain, asking you about it after every rebuild of this tool. Nothing is kept here
/// (the data store is in memory), so it gets a key of its own for this run, and leaves the keychain alone.
final class OwnKey: NSObject, WKNavigationDelegate {
  let key = Data((0..<16).map { _ in UInt8.random(in: 0...255) })
  @objc(_webCryptoMasterKeyForWebView:) func masterKey(_ v: WKWebView) -> NSData { key as NSData }
  @objc(_webCryptoMasterKeyForWebView:completionHandler:) func masterKey(_ v: WKWebView, _ done: @escaping (NSData) -> Void) { done(key as NSData) }
}
let ownKey = OwnKey()
view.navigationDelegate = ownKey

func reply(_ id: Any?, _ r: Any? = nil, ok: Bool = true) {
  let o: [String: Any] = ["id": id ?? NSNull(), "ok": ok, "t": CACurrentMediaTime(), "r": r ?? NSNull()]
  let d = (try? JSONSerialization.data(withJSONObject: o, options: [.fragmentsAllowed])) ?? Data("{\"ok\":true,\"r\":null}".utf8)
  print(String(data: d, encoding: .utf8)!)
}

/// The page as it is now, `pixels` big whatever the display's scale is.
func snap(_ done: @escaping (NSBitmapImageRep) -> Void) {
  let c = WKSnapshotConfiguration()
  c.afterScreenUpdates = true
  view.takeSnapshot(with: c) { img, err in
    guard let img else { fputs("no picture: \(String(describing: err))\n", stderr); exit(1) }
    let w = Int(pixels(cssW)), h = Int(pixels(cssH))
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: w * 4, bitsPerPixel: 32)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current!.imageInterpolation = .high
    img.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
    NSGraphicsContext.restoreGraphicsState()
    done(rep)
  }
}
func write(_ rep: NSBitmapImageRep, _ path: String) {
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

// ---------------------------------------------------------------- recording
let writer = DispatchQueue(label: "png", qos: .userInitiated, attributes: .concurrent)
let writing = DispatchGroup()
let room = DispatchSemaphore(value: 12)
FileManager.default.createFile(atPath: out + "/frames.jsonl", contents: nil)
let index = FileHandle(forWritingAtPath: out + "/frames.jsonl")!
var recording = false, busy = false, n = 0, last = Data()
let tick = Timer(timeInterval: 1.0 / 30, repeats: true) { _ in
  guard recording, !busy else { return }
  busy = true
  let t = CACurrentMediaTime()
  snap { rep in
    let bytes = Data(bytes: rep.bitmapData!, count: rep.bytesPerRow * rep.pixelsHigh)
    if bytes != last {
      last = bytes
      n += 1
      let path = String(format: "\(out)/p%05d.png", n)
      room.wait()
      writer.async(group: writing) { write(rep, path); room.signal() }
    }
    index.write("{\"t\":\(t),\"f\":\(n)}\n".data(using: .utf8)!)
    busy = false
  }
}
RunLoop.main.add(tick, forMode: .common)

// ---------------------------------------------------------------- commands
func handle(_ c: [String: Any]) {
  let id = c["id"]
  if let u = c["load"] as? String {
    view.load(URLRequest(url: URL(string: u)!))
    func wait() {
      if view.isLoading || view.url == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: wait) } else { reply(id) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: wait)
  } else if let js = c["js"] as? String {
    view.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { r in
      switch r {
      case .success(let v): reply(id, v)
      case .failure(let e): reply(id, "\((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? e)", ok: false)
      }
    }
  } else if let s = c["size"] as? [Double], s.count == 2 {
    (cssW, cssH) = (s[0], s[1])
    let r = CGRect(x: 0, y: 0, width: pixels(cssW), height: pixels(cssH))
    window.setContentSize(r.size)
    view.frame = r
    reply(id)
  } else if let d = c["dark"] as? Bool {
    view.appearance = NSAppearance(named: d ? .darkAqua : .aqua)
    reply(id)
  } else if let p = c["shot"] as? String {
    snap { rep in write(rep, p); reply(id) }
  } else if let on = c["rec"] as? Bool {
    recording = on
    if on { reply(id) } else { writing.notify(queue: .main) { reply(id, n) } }
  } else {
    reply(id, "what?", ok: false)
  }
}
Thread.detachNewThread {
  while let line = readLine() {
    let c = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
    DispatchQueue.main.async { handle(c ?? [:]) }
  }
  exit(0)   // the script is done, or gone
}
reply(0, "ready")
app.run()
