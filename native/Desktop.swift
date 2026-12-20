import Cocoa
import CoreServices

final class Desktop: NSObject, NSApplicationDelegate {
    let history: History
    let drafts: DraftStore
    let backups: BackupStore
    let defaults: UserDefaults
    let page: URL
    init(
        defaults: UserDefaults = .standard, drafts: DraftStore = DraftStore(),
        page: URL = Bundle.main.resourceURL!.appendingPathComponent("web/index.html")
    ) {
        self.defaults = defaults
        self.history = History(defaults)
        self.drafts = drafts
        self.backups = BackupStore(
            folder: drafts.folder.deletingLastPathComponent().appendingPathComponent(
                "Backups", isDirectory: true))
        self.page = page.absoluteURL.standardizedFileURL
        super.init()
    }
    let storage = DispatchQueue(label: "local.plaindesk.storage", qos: .utility)
    var heldDrafts: Set<UUID> { Set(windows.flatMap(\.reservedDrafts)) }
    private(set) var windows: [DeskWindow] = []
    private var untitledCounts: [String: Int] = [:]
    func untitledSuffix(_ ext: String) -> String {
        let number = (untitledCounts[ext] ?? 0) + 1
        untitledCounts[ext] = number
        return number == 1 ? "" : " " + String(number)
    }
    private var launched = false
    private var terminating = false
    private var startup: [URL] = []
    private var saveItems: [NSMenuItem] = []
    private let recentMenu = NSMenu(title: "Open Recent")
    private var lastPoint = NSPoint.zero
    private var autoItem: NSMenuItem!
    private var revertItem: NSMenuItem?
    var autoWrite: Bool { defaults.bool(forKey: "AutoSaveToOriginal") }
    private var front: DeskWindow? {
        windows.first { $0.window == NSApp.keyWindow } ?? windows.first { $0.window == NSApp.mainWindow }
            ?? windows.last
    }
    func applicationDidFinishLaunching(_ event: Notification) {
        setUpMenus()
        launched = true
        if startup.isEmpty || !drafts.rows().isEmpty { create() }
        for url in startup { open(url, allowHome: false) }
        startup.removeAll()
        if NSApp.activationPolicy() != .prohibited { NSApp.activate(ignoringOtherApps: true) }
    }
    func application(_ app: NSApplication, open urls: [URL]) {
        for url in urls where url.isFileURL {
            if launched { open(url) } else { startup.append(url) }
        }
    }
    @discardableResult
    func create(_ action: String? = nil, url: URL? = nil) -> DeskWindow {
        let desk = DeskWindow(owner: self)
        windows.append(desk)
        desk.start(action: action, url: url)
        if windows.count == 1 {
            desk.window.center()
            lastPoint = NSPoint(x: desk.window.frame.minX, y: desk.window.frame.maxY)
        }
        lastPoint = desk.window.cascadeTopLeft(from: lastPoint)
        desk.focus()
        return desk
    }
    func open(_ selected: URL, source: DeskWindow? = nil, allowHome: Bool = true) {
        let url = selected.resolvingSymlinksInPath()
        if let existing = windows.first(where: { $0.fileURL == url || $0.savingURL == url }) {
            existing.focus()
            if existing.opened && existing.fileURL == url { remember(url) }
            return
        }
        if allowHome, let desk = source ?? front, desk.available {
            desk.focus()
            desk.open(url)
        } else {
            create(url: url)
        }
    }
    func selectFile(from source: DeskWindow?) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.message = "Choose Word, Excel, or PowerPoint files."
        guard panel.runModal() == .OK else { return }
        for url in panel.urls { open(url, source: source) }
    }
    func occupied(_ url: URL, except desk: DeskWindow) -> Bool {
        let target = url.resolvingSymlinksInPath()
        return windows.contains { $0 !== desk && ($0.fileURL == target || $0.savingURL == target) }
    }
    func didClose(_ desk: DeskWindow) {
        windows.removeAll { $0 === desk }
        updateMenu()
        refreshHomes()
    }
    func remember(_ url: URL) {
        history.record(url)
        historyChanged()
    }
    func historyChanged() {
        recentMenu.removeAllItems()
        for item in history.files {
            let duplicate =
                history.files.filter { $0.url.lastPathComponent == item.url.lastPathComponent }.count > 1
            let title =
                item.url.lastPathComponent
                + (duplicate ? " — " + item.url.deletingLastPathComponent().lastPathComponent : "")
            let entry = recentMenu.addItem(
                withTitle: title, action: #selector(openRecent(_:)), keyEquivalent: "")
            entry.target = self
            entry.representedObject = item.id
        }
        if !history.files.isEmpty { recentMenu.addItem(.separator()) }
        let clear = recentMenu.addItem(
            withTitle: "Clear Menu", action: #selector(clearRecent), keyEquivalent: "")
        clear.target = self
        clear.isEnabled = !history.files.isEmpty
        refreshHomes()
    }
    func refreshHomes() { for desk in windows where desk.available { desk.refreshLibrary() } }
    func updateMenu() {
        saveItems.forEach { $0.isEnabled = front?.opened == true }
        revertItem?.isEnabled = front?.canRevert == true
        autoItem?.state = autoWrite ? .on : .off
    }
    @objc private func openRecent(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String,
            let file = history.files.first(where: { $0.id == id })
        else { return }
        open(file.url)
    }
    @objc func clearRecent() {
        history.clear()
        historyChanged()
    }
    @objc private func toggleAutoSave() {
        defaults.set(!autoWrite, forKey: "AutoSaveToOriginal")
        updateMenu()
        for desk in windows { desk.setAutoWrite(autoWrite) }
    }
    @objc private func chooseAppearance(_ item: NSMenuItem) {
        let mode = item.representedObject as? String ?? "System"
        defaults.set(mode, forKey: "Appearance")
        applyAppearance(mode)
    }
    private let appearanceMenu = NSMenu(title: "Appearance")
    private func applyAppearance(_ mode: String) {
        NSApp.appearance =
            mode == "Light"
            ? NSAppearance(named: .aqua) : mode == "Dark" ? NSAppearance(named: .darkAqua) : nil
        for item in appearanceMenu.items { item.state = item.title == mode ? .on : .off }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if windows.isEmpty { create() } else { front?.focus() }
        return true
    }
    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        guard !terminating else { return .terminateCancel }
        if windows.contains(where: { $0.writing || $0.window.attachedSheet != nil }) {
            NSSound.beep()
            return .terminateCancel
        }
        guard windows.contains(where: { $0.opened }) else { return .terminateNow }
        terminating = true
        DispatchQueue.main.async { self.reviewWindows() }
        return .terminateLater
    }
    private func reviewWindows() {
        guard let desk = windows.first(where: { $0.opened }) else {
            terminating = false
            NSApp.reply(toApplicationShouldTerminate: true)
            return
        }
        if desk.window.isDocumentEdited { desk.focus() }
        desk.requestClose { approved in
            if approved {
                self.reviewWindows()
            } else {
                self.terminating = false
                NSApp.reply(toApplicationShouldTerminate: false)
            }
        }
    }
    @objc private func actionItem(_ item: NSMenuItem) {
        guard let action = item.representedObject as? String else { return }
        switch action {
        case "new": create()
        case "docx", "xlsx", "pptx":
            if let desk = front, desk.available { desk.performAction(action) } else { create(action) }
        case "open": selectFile(from: front)
        default: front?.performAction(action)
        }
    }
    private func setUpMenus() {
        let bar = NSMenu()
        NSApp.mainMenu = bar
        func menu(_ title: String) -> NSMenu {
            let sub = NSMenu(title: title)
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            item.submenu = sub
            bar.addItem(item)
            return sub
        }
        let app = menu("PlainDesk")
        app.addItem(
            withTitle: "About PlainDesk", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(
            withTitle: "Hide PlainDesk", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(
            withTitle: "Quit PlainDesk", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = menu("File")
        file.autoenablesItems = false
        func add(_ title: String, _ action: String, _ key: String = "") {
            let item = file.addItem(withTitle: title, action: #selector(actionItem(_:)), keyEquivalent: key)
            item.target = self
            item.representedObject = action
            if action.hasPrefix("save") {
                item.isEnabled = false
                saveItems.append(item)
            }
        }
        add("New Window", "new", "n")
        add("New Document", "docx")
        add("New Spreadsheet", "xlsx")
        add("New Presentation", "pptx")
        file.addItem(.separator())
        add("Open…", "open", "o")
        recentMenu.autoenablesItems = false
        file.addItem(withTitle: "Open Recent", action: nil, keyEquivalent: "").submenu = recentMenu
        historyChanged()
        file.addItem(.separator())
        add("Save", "save", "s")
        add("Save As…", "saveAs", "S")
        add("Revert to Original…", "revert")
        revertItem = file.items.last
        autoItem = file.addItem(
            withTitle: "Auto Save to Original", action: #selector(toggleAutoSave), keyEquivalent: "")
        autoItem.target = self
        autoItem.toolTip =
            "Automatically save supported DOCX, XLSX and PPTX files. Other files use local recovery drafts."
        updateMenu()
        file.addItem(.separator())
        file.addItem(
            withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let view = menu("View")
        view.addItem(withTitle: "Appearance", action: nil, keyEquivalent: "").submenu = appearanceMenu
        for mode in ["System", "Light", "Dark"] {
            let item = appearanceMenu.addItem(
                withTitle: mode, action: #selector(chooseAppearance(_:)), keyEquivalent: "")
            item.representedObject = mode
            item.target = self
        }
        applyAppearance(defaults.string(forKey: "Appearance") ?? "System")
        let win = menu("Window")
        win.addItem(
            withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = win
    }
}
