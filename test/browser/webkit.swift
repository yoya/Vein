// macOS に標準で入っている WebKit で、ページを開くだけのプログラム。
import AppKit
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
// 画面に出していないページは、そのままでは休止させられる。
configuration.preferences.inactiveSchedulingPolicy = .none
// 試験では、誰も画面に触れない。
configuration.mediaTypesRequiringUserActionForPlayback = []
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
// 窓に入っていないページは、音を扱えない。画面の外に置く。
let window = NSWindow(contentRect: NSRect(x: -3000, y: -3000, width: 800, height: 600), styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = view
// 見えない窓だと分かると、タイマーを 1 秒に 1 回まで間引かれる。
view.setValue(false, forKey: "windowOcclusionDetectionEnabled")
window.orderBack(nil)
view.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
app.run()
