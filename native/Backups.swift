import CryptoKit
import Foundation

/// A restore point belongs to one resolved path and the exact bytes PlainDesk last wrote there.
/// A changed or reused path cannot silently inherit a different document's restore point.
struct BackupStore {
    let folder: URL
    private let limit: Int
    private static let lock = NSLock()
    private let fm = FileManager.default

    init(
        folder: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlainDesk/Backups", isDirectory: true), limit: Int = 20
    ) {
        self.folder = folder
        self.limit = max(1, limit)
    }

    private struct Version: Codable {
        let saved: String
        let original: String
        let ext: String
        let reversed: Bool
    }

    enum Change {
        case save  // Retain the first original across subsequent edits.
        case saveAs  // Protect the destination exactly as it was just before replacement.
        case revert  // Keep the saved version so the user can reverse the revert.
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
    private func key(_ url: URL) -> String { digest(Data(url.path.utf8)) }
    private func index(_ key: String) -> URL { folder.appendingPathComponent(key + ".json") }
    private func validDigest(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    private func body(_ key: String, _ version: Version) -> URL {
        folder.appendingPathComponent(key + "-" + version.original + "." + version.ext)
    }
    private func versions(_ key: String) -> [Version] {
        let url = index(key)
        guard let info = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
            info.isRegularFile == true, let size = info.fileSize, size < 4096,
            let data = try? Data(contentsOf: url),
            let list = try? JSONDecoder().decode([Version].self, from: data), list.count <= 2,
            list.allSatisfy({
                validDigest($0.original) && validDigest($0.saved)
                    && (LocalFiles.modern + LocalFiles.legacy).contains($0.ext)
            })
        else { return [] }
        return list
    }
    private func put(_ list: [Version], _ key: String) throws {
        try JSONEncoder().encode(list).write(to: index(key), options: .atomic)
    }

    func available(_ url: URL, snapshot: Data) -> Bool {
        let id = key(url)
        let records = versions(id)
        guard !records.isEmpty else { return false }
        let saved = digest(snapshot)
        return records.contains {
            $0.saved == saved && $0.ext == url.pathExtension.lowercased() && $0.original != saved
                && fm.fileExists(atPath: body(id, $0).path)
        }
    }

    private func read(_ id: String, _ version: Version) throws -> Data {
        guard let data = try? LocalFiles.read(body(id, version)), digest(data) == version.original else {
            throw DeskError("The original backup is missing or damaged. Use Save As to keep your edits.")
        }
        return data
    }

    func original(_ url: URL, snapshot: Data) throws -> Data {
        let id = key(url)
        let saved = digest(snapshot)
        guard
            let record = versions(id).first(where: {
                $0.saved == saved && $0.ext == url.pathExtension.lowercased()
            }),
            record.original != saved
        else { throw DeskError("No matching original backup is available.") }
        return try read(id, record)
    }

    /// Stage the backup and both possible disk states before replacing the user's file.
    /// If interrupted, the on-disk checksum selects the right record on the next open.
    func protect(_ url: URL, before: Data, after: Data, change: Change, replace: () throws -> Void) throws
        -> Bool
    {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let id = key(url)
        let ext = url.pathExtension.lowercased()
        let saved = digest(before)
        let next = digest(after)
        let records = versions(id)
        let current = records.first { $0.saved == saved && $0.ext == ext }
        if change == .revert {
            guard let current, current.original == next, try read(id, current) == after else {
                throw DeskError("The original backup changed. Reopen this document before reverting.")
            }
        }
        let keep = change == .save && current?.reversed == false
        let record = Version(
            saved: next, original: keep ? (current?.original ?? saved) : saved, ext: ext,
            reversed: change == .revert && current?.reversed == false)
        let staged = [record] + (current.map { [$0] } ?? [])
        let backup = body(id, record)
        let newCopy = !keep && !fm.fileExists(atPath: backup.path)
        do {
            try fm.createDirectory(
                at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            if !keep {
                try before.write(to: backup, options: .atomic)
            }
            _ = try read(id, record)
            try put(staged, id)
        } catch {
            if newCopy { removeFile(backup) }
            throw DeskError("Could not protect the original. Use Save As to choose a new file.")
        }
        do {
            try replace()
        } catch {
            // If metadata rollback fails, the staged index still includes the previous state.
            if records.isEmpty { removeFile(index(id)) } else { try? put(records, id) }
            if newCopy { removeFile(backup) }
            throw error
        }
        // The save succeeded. Maintenance must never turn a committed write into a reported failure.
        try? put([record], id)
        for old in records where old.original != record.original {
            removeFile(body(id, old))
        }
        prune(keeping: id)
        return record.original != next
    }

    private func removeFile(_ url: URL) {
        guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return }
        try? fm.removeItem(at: url)
    }

    private func prune(keeping id: String) {
        guard
            let urls = try? fm.contentsOfDirectory(
                at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
        else { return }
        var entries = [(String, Date)]()
        for url in urls where url.pathExtension == "json" {
            let name = url.deletingPathExtension().lastPathComponent
            guard name != id, validDigest(name),
                let date = try? url.resourceValues(forKeys: [.contentModificationDateKey])
                    .contentModificationDate
            else { continue }
            entries.append((name, date))
        }
        for (old, _) in entries.sorted(by: { $0.1 > $1.1 }).dropFirst(limit - 1) {
            let list = versions(old)
            if list.isEmpty { continue }
            for entry in list { removeFile(body(old, entry)) }
            removeFile(index(old))
        }
    }
}
