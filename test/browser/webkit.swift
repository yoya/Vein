// macOS に標準で入っている WebKit で、ページを開くだけのプログラム。
import AppKit
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
// 画面に出していないページは、そのままでは休止させられる。
configuration.preferences.inactiveSchedulingPolicy = .none
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
view.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
app.run()
