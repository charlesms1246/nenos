// The WebKit that comes with macOS, the engine of Safari, in a window outside the screen. Takes one JSON command a line and answers with one.
// Clicks and keys are real events, so the page sees them as a person's. Accepts any certificate, for 127.0.0.1 only.
import AppKit
import WebKit

/// Says that it is in front, because macOS drops clicks on a window that is not, and we do not take the focus from the person at this Mac.
final class Window: NSWindow { override var canBecomeKey: Bool { true }; override var isKeyWindow: Bool { true }; override var isMainWindow: Bool { true } }
final class Local: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  var said: [String] = []
  func webView(_: WKWebView, didReceive c: URLAuthenticationChallenge, completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    if c.protectionSpace.host == "127.0.0.1", let trust = c.protectionSpace.serverTrust { done(.useCredential, URLCredential(trust: trust)) } else { done(.performDefaultHandling, nil) }
  }
  func userContentController(_: WKUserContentController, didReceive m: WKScriptMessage) { said.append("\(m.body)") }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let local = Local(), settings = WKWebViewConfiguration()
settings.websiteDataStore = .nonPersistent()
settings.userContentController.add(local, name: "said")
settings.userContentController.addUserScript(WKUserScript(source: """
  for (const kind of ['error', 'warn']) { const old = console[kind]; console[kind] = (...a) => { webkit.messageHandlers.said.postMessage(kind + ': ' + a.map((x) => x?.stack ? x + ' ' + x.stack : x).join(' ')); old(...a); }; }
  addEventListener('error', (e) => webkit.messageHandlers.said.postMessage('uncaught: ' + e.message + ' ' + e.error?.stack + ' on ' + location.pathname));
  addEventListener('unhandledrejection', (e) => webkit.messageHandlers.said.postMessage('rejected: ' + e.reason + ' ' + e.reason?.stack));
  addEventListener('securitypolicyviolation', (e) => webkit.messageHandlers.said.postMessage('policy: ' + e.violatedDirective + ' ' + e.blockedURI));
  """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
let size = NSSize(width: 390, height: 664) // what Safari leaves of an iPhone screen
let window = Window(contentRect: NSRect(origin: NSPoint(x: -3000, y: 0), size: size), styleMask: .borderless, backing: .buffered, defer: false)
let view = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: settings)
// macOS may call a window outside the screen hidden, and WebKit gives no clicks to a hidden page.
let ignoreCover = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
if view.responds(to: ignoreCover) { unsafeBitCast(view.method(for: ignoreCover), to: (@convention(c) (NSObject, Selector, Bool) -> Void).self)(view, ignoreCover, false) }
view.navigationDelegate = local
window.contentView = view
window.makeKeyAndOrderFront(nil)
window.makeFirstResponder(view)

/// Straight to the page: macOS may hold back what is sent to a window outside the screen.
@MainActor func mouse(_ type: NSEvent.EventType, _ at: NSPoint) {
  let event = NSEvent.mouseEvent(with: type, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  type == .leftMouseDown ? view.mouseDown(with: event) : view.mouseUp(with: event)
}
@MainActor func run(_ c: [String: Any]) async throws -> Any {
  switch c["do"] as! String {
  case "load": view.load(URLRequest(url: URL(string: c["url"] as! String)!)); return true
  case "back": return view.goBack() != nil
  case "js": return try await view.callAsyncJavaScript(c["code"] as! String, arguments: c["args"] as? [String: Any] ?? [:], contentWorld: .page) ?? NSNull()
  case "click":
    let at = NSPoint(x: c["x"] as! Double, y: view.frame.height - (c["y"] as! Double))
    mouse(.leftMouseDown, at); try await Task.sleep(for: .milliseconds(40)); mouse(.leftMouseUp, at); return true
  case "type":
    for ch in c["text"] as! String {
      for type in [NSEvent.EventType.keyDown, .keyUp] {
        window.sendEvent(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, characters: String(ch), charactersIgnoringModifiers: String(ch), isARepeat: false, keyCode: ch == "\r" ? 36 : ch == "\u{1b}" ? 53 : 0)!)
      }
      try await Task.sleep(for: .milliseconds(30))
    }
    return true
  case "size":
let size = NSSize(width: c["width"] as! Double, height: c["height"] as! Double)
    window.setContentSize(size); view.frame.size = size; return true
  case "shot":
    let image = try await view.takeSnapshot(configuration: nil)
    try NSBitmapImageRep(data: image.tiffRepresentation!)!.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: c["path"] as! String)); return true
  case "said": defer { local.said = [] }; return local.said
  default: return NSNull()
  }
}
Task { @MainActor in
  for try await line in FileHandle.standardInput.bytes.lines {
    var answer: [String: Any]
    do { answer = ["ok": try await run(JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any])] } catch { answer = ["error": "\(error)"] }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: answer) + Data("\n".utf8))
  }
  exit(0)
}
app.run()
