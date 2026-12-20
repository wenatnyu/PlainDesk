import Foundation

/// Only native code holds the URL. Each opened or successfully saved document gets a new handle.
struct DocumentFile {
    let id = UUID().uuidString
    let url: URL
    private let snapshot: Data
    private let backups: BackupStore
    let canRevert: Bool
    private var preparedFor: String?
    var ext: String { url.pathExtension.lowercased() }
    var editorType: String { LocalFiles.legacy.contains(ext) ? ext + "x" : ext }
    var descriptor: [String: Any] { ["fileID": id, "name": url.lastPathComponent, "canRevert": canRevert] }

    private func payload() throws -> [String: Any] {
        var item = try LocalFiles.load(name: url.lastPathComponent, data: snapshot)
        item.merge(descriptor) { _, new in new }
        item["editorType"] = editorType
        return item
    }

    static func open(_ selected: URL, backups: BackupStore = BackupStore()) throws -> (
        DocumentFile, [String: Any]
    ) {
        let url = selected.resolvingSymlinksInPath()
        let raw = try LocalFiles.read(url)
        let file = DocumentFile(
            url: url, snapshot: raw, backups: backups, canRevert: backups.available(url, snapshot: raw))
        return (file, try file.payload())
    }

    private static var conflict: DeskError {
        DeskError("The file changed or moved. Use Save As to keep your edits.")
    }

    /// Take a snapshot of existing Save As targets too, before potentially slow legacy conversion.
    static func save(
        _ package: Data, to target: URL, replacing original: DocumentFile?,
        backups: BackupStore = BackupStore()
    ) throws -> DocumentFile {
        let url = target.resolvingSymlinksInPath()
        if let original, original.url != url { throw conflict }
        let store = original?.backups ?? backups
        var expected = original?.snapshot
        if original == nil && FileManager.default.fileExists(atPath: url.path) {
            expected = try LocalFiles.read(url)
        }
        let converted = try LocalFiles.output(package, for: url.pathExtension.lowercased())
        let canRevert = try replace(
            url, expected: expected, with: converted, backups: store,
            change: original == nil ? .saveAs : .save)
        return DocumentFile(url: url, snapshot: converted, backups: store, canRevert: canRevert)
    }

    /// Load and validate before committing. A legacy backup is imported for display only.
    /// The actual bytes restored to disk never go through an Office conversion.
    func prepareRevert() throws -> (DocumentFile, [String: Any]) {
        let raw = try backups.original(url, snapshot: snapshot)
        var candidate = DocumentFile(url: url, snapshot: raw, backups: backups, canRevert: true)
        candidate.preparedFor = id
        let item = try candidate.payload()
        let parts = ["docx": "word/document.xml", "xlsx": "xl/workbook.xml", "pptx": "ppt/presentation.xml"]
        let data = ext == editorType ? raw : (item["data"] as? String).flatMap { Data(base64Encoded: $0) }
        guard let part = parts[editorType], let data, data.starts(with: [0x50, 0x4b, 3, 4]),
            data.range(of: Data("[Content_Types].xml".utf8), options: .backwards) != nil,
            data.range(of: Data(part.utf8), options: .backwards) != nil
        else {
            throw DeskError("The original backup could not be opened. The file is unchanged.")
        }
        return (candidate, item)
    }

    func commitRevert(_ candidate: DocumentFile) throws {
        guard candidate.preparedFor == id, candidate.url == url else { throw Self.conflict }
        _ = try Self.replace(
            url, expected: snapshot, with: candidate.snapshot, backups: backups, change: .revert)
    }

    func revert() throws -> (DocumentFile, [String: Any]) {
        let pair = try prepareRevert()
        try commitRevert(pair.0)
        return pair
    }

    private static func replace(
        _ url: URL, expected: Data?, with bytes: Data,
        backups: BackupStore, change: BackupStore.Change
    ) throws -> Bool {
        guard !url.path.hasPrefix(backups.folder.resolvingSymlinksInPath().path + "/") else {
            throw DeskError("Local backups are read-only. Use Save As to choose a different folder.")
        }
        var coordinationError: NSError?
        var result: Result<Bool, Error>?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordinationError)
        { destination in
            result = Result {
                func checkTarget() throws {
                    guard destination.resolvingSymlinksInPath().path == url.path else { throw conflict }
                    if let expected {
                        guard let disk = try? LocalFiles.read(destination), disk == expected else {
                            throw conflict
                        }
                        guard FileManager.default.isWritableFile(atPath: destination.path) else {
                            throw DeskError("This file is read-only. Use Save As to keep your edits.")
                        }
                    } else if FileManager.default.fileExists(atPath: destination.path) {
                        throw conflict
                    }
                }
                try checkTarget()
                guard let expected else {
                    try bytes.write(to: destination, options: .atomic)
                    return false
                }
                if expected == bytes { return backups.available(url, snapshot: bytes) }
                return try backups.protect(url, before: expected, after: bytes, change: change) {
                    try checkTarget()
                    try bytes.write(to: destination, options: .atomic)
                }
            }
        }
        if let result { return try result.get() }
        throw coordinationError ?? NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError)
    }
}
