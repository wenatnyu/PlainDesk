import Foundation

@main
struct BackupTests {
    static func check(_ ok: Bool, _ message: String) throws {
        if !ok { throw DeskError(message) }
    }

    static func mustFail(_ label: String, _ operation: () throws -> Void) throws {
        do { try operation() } catch { return }
        throw DeskError("Unexpected success: " + label)
    }

    // Give the template a one-byte ZIP comment. This changes the saved bytes without
    // changing any Office content or requiring an external application.
    static func version(_ data: Data, _ marker: UInt8) -> Data {
        var copy = data
        copy[copy.endIndex - 2] = 1
        copy.append(marker)
        return copy
    }

    static func main() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        let folder = root.appendingPathComponent("Backups")
        let store = BackupStore(folder: folder)
        for ext in LocalFiles.modern {
            let url = root.appendingPathComponent("Example." + ext)
            let data = try Data(contentsOf: URL(fileURLWithPath: "templates/blank." + ext))
            let one = version(data, 65)
            let two = version(data, 66)
            let first = try DocumentFile.save(data, to: url, replacing: nil, backups: store)
            try check(!first.canRevert, "A new file has no original.")
            let edit = try DocumentFile.save(one, to: url, replacing: first)
            try check(edit.canRevert, "First overwrite missing backup.")
            let reopened = try DocumentFile.open(url, backups: BackupStore(folder: folder)).0
            let updated = try DocumentFile.save(two, to: url, replacing: reopened)
            let (candidate, payload) = try updated.prepareRevert()
            try check(try Data(contentsOf: url) == two, "Preview must not overwrite.")
            try check(
                payload["data"] as? String == data.base64EncodedString(), "Preview changed the original.")
            try mustFail("stale file handle") { try edit.commitRevert(candidate) }
            try updated.commitRevert(candidate)
            try check(try Data(contentsOf: url) == data, "Original lost after multiple writes.")
            let undo = try DocumentFile.open(url, backups: store).0.revert().0
            try check(try Data(contentsOf: url) == two, "Revert could not be undone.")
            let again = try undo.revert().0
            let newEdit = try DocumentFile.save(one, to: url, replacing: again)
            try check(
                try store.original(url.resolvingSymlinksInPath(), snapshot: one) == data,
                "New save after revert lost original.")
            let staged = try newEdit.prepareRevert().0
            try two.write(to: url, options: .atomic)
            try mustFail("external edit after preview") { try newEdit.commitRevert(staged) }
            try mustFail("external edit before save") {
                _ = try DocumentFile.save(data, to: url, replacing: newEdit)
            }
            try check(try Data(contentsOf: url) == two, "External edit was lost.")
            try check(
                try !DocumentFile.open(url, backups: store).0.canRevert,
                "Stale backup offered for changed file.")
            let replaced = try DocumentFile.save(one, to: url, replacing: nil, backups: store)
            _ = try replaced.revert()
            try check(try Data(contentsOf: url) == two, "Existing Save As target was lost.")
            let secondReplacement = try DocumentFile.save(data, to: url, replacing: nil, backups: store)
            _ = try secondReplacement.revert()
            try check(try Data(contentsOf: url) == two, "Save As used an older version of its target.")
        }
        print("Originals, reopen, repeated saves, reversible restore, external changes and Save As OK")

        let data = try Data(contentsOf: URL(fileURLWithPath: "templates/blank.docx"))
        let next = version(data, 70)
        let url = root.appendingPathComponent("Untouched.docx")
        try data.write(to: url)
        let blocked = BackupStore(folder: root.appendingPathComponent("File instead of folder"))
        try Data().write(to: blocked.folder)
        try mustFail("unavailable backup folder") {
            _ = try DocumentFile.save(next, to: url, replacing: nil, backups: blocked)
        }
        try check(try Data(contentsOf: url) == data, "Failed protection overwrote document.")
        let limited = BackupStore(folder: root.appendingPathComponent("Limited"), limit: 1)
        let file = try DocumentFile.save(next, to: url, replacing: nil, backups: limited)
        let planned = try file.prepareRevert().0
        try mustFail("write failure") {
            _ = try limited.protect(file.url, before: next, after: data, change: .revert) {
                throw DeskError("Simulated failed write.")
            }
        }
        try check(
            try limited.original(file.url, snapshot: next) == data, "Failed write damaged previous backup.")
        let items = try fm.contentsOfDirectory(at: limited.folder, includingPropertiesForKeys: nil)
        try check(items.count == 2, "Failed write left an extra backup.")
        guard let copy = items.first(where: { $0.pathExtension == "docx" }) else {
            throw DeskError("Missing raw backup.")
        }
        try mustFail("editing backup directly") {
            _ = try DocumentFile.save(next, to: copy, replacing: nil, backups: limited)
        }
        try next.write(to: copy, options: .atomic)
        try mustFail("damaged backup") { _ = try file.revert() }
        try mustFail("damaged backup after preview") { try file.commitRevert(planned) }
        try check(try Data(contentsOf: url) == next, "Corrupt backup replaced the original.")
        let other = root.appendingPathComponent("Other.docx")
        try data.write(to: other)
        _ = try DocumentFile.save(next, to: other, replacing: nil, backups: limited)
        let remaining = try fm.contentsOfDirectory(at: limited.folder, includingPropertiesForKeys: nil)
        try check(remaining.count == 2 && !fm.fileExists(atPath: copy.path), "Backup limit exceeded.")
        try check(try DocumentFile.open(other, backups: limited).0.canRevert, "Newest backup pruned.")
        print("Backup failure, damaged original detection and retention OK")
    }
}
