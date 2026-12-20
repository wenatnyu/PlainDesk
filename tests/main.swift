import Cocoa
import WebKit

// Run the bundled editor against real temporary files. Simulate only the native file pickers.
let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
func finish(_ code: Int32) -> Never {
    try? FileManager.default.removeItem(at: folder)
    exit(code)
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let scripts = try ["roundtrip", "formulas"].map { name in
    let source = try String(contentsOf: root.appendingPathComponent("tests/\(name).js"), encoding: .utf8)
    return "await (async()=>{\n" + source + "\n})()"
}
let script = "return [\(scripts.joined(separator: ", "))].join(', ')"
let page = root.appendingPathComponent("build/web/index.html")
final class Probe: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    let backups = BackupStore(folder: folder.appendingPathComponent("Backups"))
    var location: URL?
    var active: DocumentFile?
    var cancelNext = false
    var picks = 0
    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler reply: @escaping (Any?, String?) -> Void
    ) {
        guard let object = message.body as? [String: Any], let action = object["action"] as? String else {
            reply(nil, "Missing data")
            return
        }
        do {
            switch action {
            case "save":
                let choose = object["choose"] as! Bool
                guard active?.id == object["fileID"] as? String else { throw DeskError("Stale destination") }
                if choose {
                    picks += 1
                    if cancelNext {
                        cancelNext = false
                        reply(nil, nil)
                        return
                    }
                }
                let url = choose ? folder.appendingPathComponent(object["name"] as! String) : active!.url
                let data = Data(base64Encoded: object["data"] as! String)!
                let file = try DocumentFile.save(
                    data, to: url, replacing: choose ? nil : active, backups: backups)
                active = file
                location = file.url
                reply(file.descriptor, nil)
            case "open":
                let (file, payload) = try DocumentFile.open(location!, backups: backups)
                active = file
                reply(payload, nil)
            case "state":
                if !(object["fileID"] is String) { active = nil }
                reply(true, nil)
            case "cancelNext":
                cancelNext = true
                reply(true, nil)
            case "count": reply(picks, nil)
            case "conflict":
                try Data("external edit".utf8).write(to: active!.url)
                reply(true, nil)
            case "verifyConflict":
                let disk = try LocalFiles.read(active!.url)
                reply(disk == Data("external edit".utf8), nil)
            default: reply(nil, "Unexpected operation")
            }
        } catch { reply(nil, error.localizedDescription) }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let data):
                print(data)
                finish(0)
            case .failure(let error):
                print(error)
                finish(1)
            }
        }
    }
}
let probe = Probe()
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.addScriptMessageHandler(probe, contentWorld: .page, name: "desk")
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1040, height: 700), configuration: config)
view.navigationDelegate = probe
view.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
    print("WebKit timeout")
    finish(2)
}
app.run()
