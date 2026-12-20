import Cocoa
import UniformTypeIdentifiers
import WebKit

typealias Reply = (Any?, String?) -> Void

// Intercept Finder file URLs before WebKit reduces drops to anonymous byte streams.
final class EditorView: WKWebView {
    var openFile: ((URL) -> Void)?
    private func droppedFiles(_ info: NSDraggingInfo) -> [URL] {
        info.draggingPasteboard.readObjects(
            forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard !droppedFiles(sender).isEmpty else { return super.draggingEntered(sender) }
        evaluateJavaScript("document.getElementById('drop').hidden=false")
        return .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        droppedFiles(sender).isEmpty ? super.draggingUpdated(sender) : .copy
    }
    override func draggingExited(_ sender: NSDraggingInfo?) {
        evaluateJavaScript("document.getElementById('drop').hidden=true")
        super.draggingExited(sender)
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        !droppedFiles(sender).isEmpty || super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let files = droppedFiles(sender)
        guard !files.isEmpty else { return super.performDragOperation(sender) }
        evaluateJavaScript("document.getElementById('drop').hidden=true")
        for file in files { openFile?(file) }
        return true
    }
}

final class DeskWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    unowned let owner: Desktop
    let window: NSWindow
    private let web: EditorView
    private var ready = false
    private var closing = false
    private var loading = false
    private var pending: URL?
    private var initialAction: String?
    private var current: DocumentFile?
    private var preparedRevert: DocumentFile?
    var canRevert: Bool { opened && !writing && current?.canRevert == true }
    private var staged: DocumentFile?
    private var stagedRecovery: UUID?
    private(set) var draftID = UUID()
    private(set) var savingURL: URL?
    var writing: Bool { savingURL != nil }
    private(set) var opened = false
    private var initialPage: URL { owner.page }
    var reservedDrafts: [UUID] { [draftID] + (stagedRecovery.map { [$0] } ?? []) }
    var fileURL: URL? { current?.url ?? staged?.url ?? pending }
    var available: Bool {
        ready && !opened && !loading && !closing && pending == nil && window.attachedSheet == nil
    }

    init(owner: Desktop) {
        self.owner = owner
        let size = NSRect(x: 0, y: 0, width: 1040, height: 700)
        window = NSWindow(
            contentRect: size, styleMask: [.titled, .closable, .resizable, .miniaturizable],
            backing: .buffered, defer: false)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        // A minimized editor still needs to finish its pending autosave.
        if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        config.userContentController.addUserScript(
            WKUserScript(
                source: "window.isPlainDeskApp=true", injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        web = EditorView(frame: size, configuration: config)
        super.init()
        web.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: "desk")
        web.registerForDraggedTypes([.fileURL])
        web.openFile = { [weak self] url in
            guard let self else { return }
            self.owner.open(url, source: self)
        }
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        web.allowsBackForwardNavigationGestures = false
        window.delegate = self
        window.title = "PlainDesk"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = .windowBackgroundColor
        window.contentMinSize = NSSize(width: 700, height: 465)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.contentView = web
    }
    func start(action: String?, url: URL?) {
        pending = url
        initialAction = action
        web.loadFileURL(initialPage, allowingReadAccessTo: initialPage.deletingLastPathComponent())
    }
    func focus() {
        if NSApp.activationPolicy() == .prohibited { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        if window.firstResponder == nil { window.makeFirstResponder(web) }
    }
    func open(_ url: URL) {
        pending = url
        if ready {
            loading = true
            performAction("external") { [weak self] _ in
                self?.loading = false
                self?.pending = nil
                self?.staged = nil
                self?.refreshLibrary()
            }
        }
    }
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(
            action.request.url == initialPage && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        setAutoWrite(owner.autoWrite)
        if let url = pending {
            open(url)
        } else if let action = initialAction {
            initialAction = nil
            performAction(action)
        } else {
            refreshLibrary()
        }
    }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        ready = false
        opened = false
        loading = false
        closing = false
        current = nil
        staged = nil
        stagedRecovery = nil
        pending = nil
        preparedRevert = nil
        draftID = UUID()
        window.isDocumentEdited = false
        window.title = "PlainDesk"
        owner.updateMenu()
        view.loadFileURL(initialPage, allowingReadAccessTo: initialPage.deletingLastPathComponent())
    }
    func refreshLibrary() { if available { web.evaluateJavaScript("window.refreshLibrary()") } }
    func setAutoWrite(_ enabled: Bool) {
        if ready { web.evaluateJavaScript("window.setAutoWrite(" + (enabled ? "true" : "false") + ")") }
    }
    func windowDidBecomeKey(_ notification: Notification) {
        owner.updateMenu()
        refreshLibrary()
    }
    func windowDidResignKey(_ notification: Notification) {
        if ready && opened && window.isDocumentEdited { web.evaluateJavaScript("window.checkpoint()") }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        requestClose { _ in }
        return false
    }
    func requestClose(_ done: @escaping (Bool) -> Void) {
        guard !writing, !closing, window.attachedSheet == nil else {
            done(false)
            return
        }
        closing = true
        let finish: (Bool) -> Void = { [weak self] ok in
            guard let self else {
                done(false)
                return
            }
            self.closing = false
            if ok { self.window.close() }
            done(ok)
        }
        if ready && opened { performAction("close", completion: finish) } else { finish(true) }
    }
    func windowWillClose(_ notification: Notification) {
        ready = false
        web.configuration.userContentController.removeScriptMessageHandler(
            forName: "desk", contentWorld: .page)
        web.navigationDelegate = nil
        web.stopLoading()
        owner.didClose(self)
    }

    private func store(_ reply: @escaping Reply, work: @escaping (DraftStore) throws -> Any) {
        let drafts = owner.drafts
        owner.storage.async {
            let result = Result { try work(drafts) }
            DispatchQueue.main.async {
                switch result {
                case .success(let output): reply(output, nil)
                case .failure(let error): reply(nil, error.localizedDescription)
                }
            }
        }
    }

    // Only the selected file's contents and basename reach the editor. JavaScript cannot specify a disk path.
    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler reply: @escaping Reply
    ) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == initialPage,
            let body = message.body as? [String: Any], let op = body["action"] as? String
        else {
            reply(nil, "Invalid request.")
            return
        }
        switch op {
        case "state":
            let fileID = body["fileID"] as? String
            opened = body["opened"] as? Bool ?? false
            if let candidate = staged, candidate.id == fileID {
                current = candidate
                staged = nil
                owner.remember(candidate.url)
            }
            if fileID == nil { current = nil }
            if let stagedRecovery, body["recovery"] as? String == stagedRecovery.uuidString {
                draftID = stagedRecovery
                self.stagedRecovery = nil
                owner.refreshHomes()
            }
            if !opened {
                draftID = UUID()
                staged = nil
                stagedRecovery = nil
                preparedRevert = nil
            }
            window.title = (body["name"] as? String) ?? "PlainDesk"
            window.isDocumentEdited = body["modified"] as? Bool ?? false
            owner.updateMenu()
            reply(true, nil)
        case "releaseRecovery":
            stagedRecovery = nil
            owner.refreshHomes()
            reply(true, nil)
        case "untitled":
            guard let ext = body["ext"] as? String, LocalFiles.modern.contains(ext) else {
                reply(nil, "Unknown format.")
                return
            }
            reply(owner.untitledSuffix(ext), nil)
        case "newWindow":
            owner.create()
            reply(true, nil)
        case "openPicker":
            reply(true, nil)
            DispatchQueue.main.async { self.owner.selectFile(from: self) }
        case "library":
            let recent = owner.history.files.map(\.row)
            let active = owner.heldDrafts
            store(reply) { ["recent": recent, "drafts": $0.rows(excluding: active)] }
        case "recent", "removeRecent":
            guard let id = body["id"] as? String, let file = owner.history.files.first(where: { $0.id == id })
            else {
                reply(nil, "This file is no longer in Recents.")
                return
            }
            if op == "recent" {
                owner.open(file.url, source: self)
            } else {
                owner.history.remove(id)
                owner.historyChanged()
            }
            reply(true, nil)
        case "clearRecent":
            owner.clearRecent()
            reply(true, nil)
        case "draft":
            guard opened, body["fileID"] as? String == current?.id,
                let name = body["name"] as? String, let ext = body["ext"] as? String,
                let base64 = body["data"] as? String, base64.utf8.count <= LocalFiles.maximum * 4 / 3 + 4
            else {
                reply(nil, "Unable to autosave this document.")
                return
            }
            let id = draftID
            store(reply) { drafts in
                guard let data = Data(base64Encoded: base64) else { throw DeskError("Invalid draft data.") }
                try drafts.write(data, id: id, name: name, ext: ext)
                return true
            }
        case "forget":
            let id = draftID
            store(reply) { drafts in
                try drafts.remove(id)
                return true
            }
        case "restore", "discardRecovery":
            guard !opened, let str = body["id"] as? String, let id = UUID(uuidString: str),
                !owner.heldDrafts.contains(id)
            else {
                reply(nil, "Draft unavailable.")
                return
            }
            if op == "restore" {
                stagedRecovery = id
                store({ value, error in
                    if error != nil { self.stagedRecovery = nil }
                    reply(value, error)
                }) { try $0.read(id) }
            } else {
                store({ value, error in
                    reply(value, error)
                    self.owner.refreshHomes()
                }) { drafts in
                    try drafts.remove(id)
                    return true
                }
            }
        case "external":
            guard let url = pending else {
                reply(nil, nil)
                return
            }
            load(url, reply)
        case "prepareRevert":
            guard canRevert, let original = current, body["fileID"] as? String == original.id else {
                reply(nil, "No matching original is available.")
                return
            }
            prepareRevert(original, reply: reply)
        case "commitRevert":
            guard !writing, let original = current, body["fileID"] as? String == original.id,
                let restored = preparedRevert, body["candidate"] as? String == restored.id
            else {
                reply(nil, "The document changed. Try again.")
                return
            }
            preparedRevert = nil
            commitRevert(original, restored, reply: reply)
        case "cancelRevert":
            preparedRevert = nil
            reply(true, nil)
        case "save":
            guard !writing, let str = body["data"] as? String,
                str.utf8.count <= LocalFiles.maximum * 4 / 3 + 4,
                let data = Data(base64Encoded: str), data.count <= LocalFiles.maximum,
                let name = body["name"] as? String, name == (name as NSString).lastPathComponent,
                let ext = body["ext"] as? String, LocalFiles.modern.contains(ext),
                data.starts(with: [80, 75]), let choose = body["choose"] as? Bool
            else {
                reply(nil, "Invalid save request.")
                return
            }
            if body["automatic"] as? Bool == true
                && (!owner.autoWrite || choose || LocalFiles.legacy.contains(current?.ext ?? ""))
            {
                reply(nil, nil)
                return
            }
            let fileID = body["fileID"] as? String
            guard fileID == current?.id, current == nil || current?.editorType == ext else {
                reply(nil, "The active file changed. Reopen it before saving.")
                return
            }
            if !choose {
                guard let original = current else {
                    reply(nil, "Choose a location with Save As.")
                    return
                }
                write(data, to: original.url, replacing: original, reply: reply)
                return
            }
            let panel = NSSavePanel()
            let modernOnly = body["modernOnly"] as? Bool == true
            panel.nameFieldStringValue =
                modernOnly ? (name as NSString).deletingPathExtension + "." + ext : name
            panel.directoryURL = current?.url.deletingLastPathComponent()
            panel.canCreateDirectories = true
            let formats = current.map { modernOnly || $0.ext == ext ? [ext] : [$0.ext, ext] } ?? [ext]
            panel.allowedContentTypes = formats.compactMap { UTType(filenameExtension: $0) }
            panel.isExtensionHidden = false
            panel.beginSheetModal(for: window) { code in
                guard code == .OK, let url = panel.url else {
                    reply(nil, nil)
                    return
                }
                guard formats.contains(url.pathExtension.lowercased()) else {
                    reply(nil, "Choose a supported extension (" + formats.joined(separator: ", ") + ").")
                    return
                }
                guard !self.owner.occupied(url, except: self) else {
                    reply(nil, "This file is open in another window. Choose a different name.")
                    return
                }
                let original = url.resolvingSymlinksInPath() == self.current?.url ? self.current : nil
                self.write(data, to: url, replacing: original, reply: reply)
            }
        default: reply(nil, "Unknown action.")
        }
    }

    // Validate the backup in both the native reader and the actual editor before overwriting.
    private func prepareRevert(_ file: DocumentFile, reply: @escaping Reply) {
        preparedRevert = nil
        savingURL = file.url
        owner.updateMenu()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try file.prepareRevert() }
            DispatchQueue.main.async {
                self.savingURL = nil
                self.owner.updateMenu()
                guard self.current?.id == file.id else {
                    reply(nil, "The active file changed.")
                    return
                }
                switch result {
                case .success(let (candidate, payload)):
                    self.preparedRevert = candidate
                    reply(payload, nil)
                case .failure(let error): reply(nil, error.localizedDescription)
                }
            }
        }
    }

    private func commitRevert(_ file: DocumentFile, _ candidate: DocumentFile, reply: @escaping Reply) {
        savingURL = file.url
        owner.updateMenu()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try file.commitRevert(candidate) }
            DispatchQueue.main.async {
                self.savingURL = nil
                defer { self.owner.updateMenu() }
                switch result {
                case .success:
                    if self.current?.id == file.id { self.current = candidate }
                    reply(true, nil)
                case .failure(let error): reply(nil, error.localizedDescription)
                }
            }
        }
    }

    private func write(_ bytes: Data, to url: URL, replacing original: DocumentFile?, reply: @escaping Reply)
    {
        let backups = owner.backups
        preparedRevert = nil
        savingURL = url.resolvingSymlinksInPath()
        owner.updateMenu()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result {
                try DocumentFile.save(bytes, to: url, replacing: original, backups: backups)
            }
            DispatchQueue.main.async {
                self.savingURL = nil
                defer { self.owner.updateMenu() }
                switch result {
                case .success(let file):
                    self.current = file
                    self.owner.remember(file.url)
                    reply(file.descriptor, nil)
                case .failure(let error): reply(nil, error.localizedDescription)
                }
            }
        }
    }
    private func load(_ url: URL, _ reply: @escaping Reply) {
        staged = nil
        let backups = owner.backups
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try DocumentFile.open(url, backups: backups) }
            DispatchQueue.main.async {
                switch result {
                case .success(let (file, payload)):
                    self.staged = file
                    reply(payload, nil)
                case .failure(let error): reply(nil, error.localizedDescription)
                }
            }
        }
    }
    func performAction(_ action: String, completion: ((Bool) -> Void)? = nil) {
        guard ready else {
            completion?(false)
            return
        }
        web.callAsyncJavaScript(
            "return await window.desk(action)", arguments: ["action": action], in: nil, in: .page
        ) { result in
            if case .success(let value) = result {
                completion?(value as? Bool ?? false)
            } else {
                NSSound.beep()
                completion?(false)
            }
        }
    }
}
