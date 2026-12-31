// Plays the start of the trial in the WebKit that comes with macOS, the engine of Safari, without a window.
//   swift dev/webkit.swift https://<address of the site>
// Accepts any certificate for 127.0.0.1 only, because WebKit keeps our cookie only over https.
import WebKit

let site = URL(string: CommandLine.arguments[1])!
final class Local: NSObject, WKNavigationDelegate {
  func webView(_: WKWebView, didReceive c: URLAuthenticationChallenge, completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    if c.protectionSpace.host == "127.0.0.1", let trust = c.protectionSpace.serverTrust { done(.useCredential, URLCredential(trust: trust)) } else { done(.performDefaultHandling, nil) }
  }
}
let settings = WKWebViewConfiguration()
settings.websiteDataStore = .nonPersistent()
let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: settings)
let local = Local()
view.navigationDelegate = local

/// Presses the button or link that starts with this text, or only waits for the text when `press` is false.
@MainActor func step(_ text: String, press: Bool = true, wait: Double = 60) async {
  let began = Date()
  let code = press
    ? "const b=[...document.querySelectorAll('button,a')].find(e=>e.innerText.trim().startsWith(t)&&!e.disabled); if(!b) return false; b.click(); return true"
    : "return document.body.innerText.includes(t)"
  while Date().timeIntervalSince(began) < wait {
    if let ok = try? await view.callAsyncJavaScript(code, arguments: ["t": text], contentWorld: .page) as? Bool, ok {
      return print(String(format: "%5.1f s  %@ %@", Date().timeIntervalSince(began), press ? "pressed" : "saw", text))
    }
    try? await Task.sleep(for: .milliseconds(200))
  }
  let page = try? await view.evaluateJavaScript("document.body.innerText") as? String
  print("NOT FOUND: \(text)\n\(page ?? "no page")")
  exit(1)
}
Task { @MainActor in
  view.load(URLRequest(url: site))
  await step("Fire a manager", press: false)
  print((try? await view.evaluateJavaScript("navigator.userAgent") as? String) ?? "")
  await step("Try it with test money")
  await step("Maya runs sales", press: false)
  await step("Open Maya's seat")
  await step("Remove Maya Lindqvist")
  await step("Sign and stop their loads")
  await step("Sign and empty the seat")
  await step("The seat was emptied", press: false)
  await step("Empty 1 seat")
  await step("Keep everyone listed and finish")
  await step("Open Sam's card as Sam")
  await step("Amount to put on the card", press: false)
  _ = try? await view.callAsyncJavaScript("const i=document.querySelector('.money input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'50'); i.dispatchEvent(new Event('input',{bubbles:true}))", arguments: [:], contentWorld: .page)
  await step("See the full price")
  await step("Sign and load")
  await step("Put Leo in Maya's old seat", press: false)
  await step("See it on Solana", press: false)
  print("WebKit plays the trial")
  exit(0)
}
RunLoop.main.run()
