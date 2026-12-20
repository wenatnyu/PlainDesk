import Cocoa
import WebKit

// Use actual app windows and an isolated on-disk library, without presenting desktop UI.
@main
struct DesktopTests {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                let legacyOnly = CommandLine.arguments.contains("--legacy")
                if !legacyOnly { try await exercise() }
                try await protectedDocuments(legacyOnly: legacyOnly)
                print("Desktop tests OK")
                exit(0)
            } catch {
                print("Desktop test failed", error)
                exit(1)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 180) {
            print("Desktop test timed out")
            exit(2)
        }
        app.run()
    }
    static func check(_ value: Bool, _ message: String) throws {
        if !value { throw DeskError(message) }
    }
    @MainActor static func js(_ desk: DeskWindow, _ code: String) async throws -> String {
        let web = desk.window.contentView as! WKWebView
        return try await withCheckedThrowingContinuation { continuation in
            web.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
                continuation.resume(with: result.map { $0 as? String ?? "" })
            }
        }
    }
    @MainActor static func wait(_ message: String, _ test: () -> Bool) async throws {
        for _ in 0..<150 {
            if test() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw DeskError(message)
    }
    @MainActor static func exercise() async throws {
        let fm = FileManager.default
        let folder = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let root = URL(fileURLWithPath: fm.currentDirectoryPath)
        let suite = "PlainDesk.tests." + UUID().uuidString
        let prefs = UserDefaults(suiteName: suite)!
        let store = DraftStore(folder: folder.appendingPathComponent("Recovery"))
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        defer {
            try? fm.removeItem(at: folder)
            prefs.removePersistentDomain(forName: suite)
        }
        let page = root.appendingPathComponent("build/web/index.html")
        let app = Desktop(defaults: prefs, drafts: store, page: page)
        app.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
        let home = app.windows[0]
        try await wait("home screen") { home.available }
        guard
            let menu = NSApp.mainMenu?.item(withTitle: "View")?.submenu?.item(withTitle: "Appearance")?
                .submenu
        else {
            throw DeskError("Appearance menu missing")
        }
        for name in ["Dark", "Light", "System"] {
            menu.performActionForItem(at: menu.indexOfItem(withTitle: name))
            try check(prefs.string(forKey: "Appearance") == name, "appearance preference")
            if name == "System" { continue }
            var matched = false
            for _ in 0..<20 {
                try await Task.sleep(nanoseconds: 100_000_000)
                let color = try await js(
                    home, "return matchMedia('(prefers-color-scheme: dark)').matches ? 'Dark' : 'Light'")
                if color == name {
                    matched = true
                    break
                }
            }
            try check(matched, "WebKit did not switch appearance to " + name)
        }
        home.window.close()
        print("Appearance menu and WebKit colors OK")
        let one = folder.appendingPathComponent("One.docx")
        let two = folder.appendingPathComponent("Two.xlsx")
        try fm.copyItem(at: root.appendingPathComponent("templates/blank.docx"), to: one)
        try fm.copyItem(at: root.appendingPathComponent("templates/blank.xlsx"), to: two)
        let original = try Data(contentsOf: one)
        let word = app.create(url: one)
        let sheet = app.create(url: two)
        let slide = app.create("pptx")
        try await wait("three editors did not load") { word.opened && sheet.opened && slide.opened }
        app.open(one)
        try check(app.windows.count == 3 && app.history.files.count == 2, "deduplicate windows")
        try check(History(prefs).files.first?.url.lastPathComponent == "One.docx", "persistent history")
        let edit = """
            let el=document.querySelector('.pd-page p, .ps-fx, .pd-stage .pd-layer div')
            if(el.matches('input')) el.value='Cell draft'
            else el.textContent='Typing test'
            el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))
            """
        for d in [word, sheet, slide] { _ = try await js(d, edit) }
        try await wait("missing draft") { store.rows().count == 3 }
        try check(store.rows(excluding: app.heldDrafts).isEmpty, "active draft listed as crashed")
        try check(try Data(contentsOf: one) == original, "draft changed original")
        print("Independent windows, recent files and three autosaved drafts OK")
        // Simulate relaunch by reopening the on-disk recovery store under a new controller.
        let other = Desktop(defaults: prefs, drafts: store, page: page)
        for id in [word.draftID, sheet.draftID, slide.draftID] {
            let recovered = other.create()
            try await wait("recovery home") { recovered.available }
            let text = try await js(
                recovered,
                """
                  await window.refreshLibrary()
                  if (!document.querySelector('#recovery li')) throw new Error('No recovery list')
                  if (!await window.desk('restore','\(id.uuidString)')) throw new Error('Restore failed')
                  const el=document.querySelector('.pd-page p, .ps-fx, .pd-stage .pd-layer div')
                  return el.value || el.textContent
                """)
            try check(
                text.contains(id == sheet.draftID ? "Cell draft" : "Typing test"),
                "unexpected recovered text \(text)")
            try check(recovered.fileURL == nil, "recovery must open separately")
            _ = try await js(
                recovered,
                """
                    const leaving=window.desk('home')
                    document.getElementById('ask').close('discard')
                    await leaving
                """)
            try check(
                !store.rows().contains { $0["id"] as? String == id.uuidString }, "discarded draft retained")
            recovered.window.close()
        }
        print("Recovery after restart and explicit discard OK")
        prefs.set(true, forKey: "AutoSaveToOriginal")
        word.setAutoWrite(true)
        _ = try await js(word, edit.replacingOccurrences(of: "Typing test", with: "Auto write test"))
        try await wait("automatic write") {
            (try? Data(contentsOf: one)) != original && !word.window.isDocumentEdited
        }
        try check(
            try Data(contentsOf: two)
                == Data(contentsOf: root.appendingPathComponent("templates/blank.xlsx")), "cross-window write"
        )
        try check(store.rows().isEmpty, "draft left after automatic write")
        try check(word.canRevert, "Automatic save did not protect the original")
        let automatic = try Data(contentsOf: one)
        _ = try await js(word, edit.replacingOccurrences(of: "Typing test", with: "Unsaved edit"))
        _ = try await js(
            word,
            """
                const cancel=window.desk('revert')
                document.querySelector('#revert button[value=cancel]').click()
                if (await cancel || document.querySelector('.pd-page p').textContent!=='Unsaved edit') throw Error('Cancel lost changes')
                const confirm=window.desk('revert')
                document.querySelector('#revert button[value=revert]').click()
                if (!await confirm) throw Error('Revert failed')
            """)
        try check(
            try Data(contentsOf: one) == original && !word.window.isDocumentEdited, "Incorrect revert result")
        try check(store.rows().isEmpty, "Discarded edits left a draft")
        _ = try await js(
            word, "const p=window.desk('revert');document.getElementById('revert').close('revert');await p")
        try check(try Data(contentsOf: one) == automatic, "Automatic save could not be restored")
        print("Reverting unsaved changes, cancellation and restoration OK")
        let second = app.create("pptx")
        try await wait("second untitled file") { second.opened }
        try check(second.window.title != slide.window.title, "duplicate untitled names")
        _ = try await js(second, edit + "; window.leaving = window.desk('close')")
        try await wait("missing draft while closing") { store.rows().count == 1 }
        _ = try await js(
            second,
            "document.getElementById('ask').close('cancel'); if(await window.leaving) throw Error('unexpected close')"
        )
        try check(second.window.isDocumentEdited, "cancelled close lost edits")
        _ = try await js(
            second, "const p=window.desk('home'); document.getElementById('ask').close('discard'); await p")
        try check(store.rows().isEmpty, "discard after cancellation")
        app.clearRecent()
        try check(History(prefs).files.isEmpty && fm.fileExists(atPath: one.path), "clear recent files")
        print("Optional in-place autosave, file isolation and history clearing OK")
        for d in app.windows { d.window.close() }
    }
}
