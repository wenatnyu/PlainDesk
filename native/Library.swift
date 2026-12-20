import Foundation

struct Recent: Codable {
    let id: String
    let path: String
    var url: URL { URL(fileURLWithPath: path) }
    var row: [String: String] {
        [
            "id": id, "name": url.lastPathComponent,
            "folder": url.deletingLastPathComponent().lastPathComponent,
        ]
    }
}

final class History {
    private let defaults: UserDefaults
    private let key = "recentFiles"
    private(set) var files: [Recent]
    init(_ defaults: UserDefaults = .standard) {
        self.defaults = defaults
        files = (try? JSONDecoder().decode([Recent].self, from: defaults.data(forKey: key) ?? Data())) ?? []
    }
    private func persist() { defaults.set(try? JSONEncoder().encode(files), forKey: key) }
    func record(_ url: URL) {
        let path = url.standardizedFileURL.path
        let item = files.first { $0.path == path } ?? Recent(id: UUID().uuidString, path: path)
        files.removeAll { $0.path == path }
        files.insert(item, at: 0)
        files = Array(files.prefix(10))
        persist()
    }
    func remove(_ id: String) {
        files.removeAll { $0.id == id }
        persist()
    }
    func clear() {
        files = []
        defaults.removeObject(forKey: key)
    }
}

// Store each checkpoint as one atomic file. The first line is small enough to
// list drafts without decoding the document itself. Only native code sees paths.
struct DraftStore {
    let folder: URL
    init(
        folder: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlainDesk/Recovery", isDirectory: true)
    ) {
        self.folder = folder
    }
    struct Header: Codable {
        let name: String
        let ext: String
        let timestamp: Double
    }
    private func file(_ id: UUID) -> URL { folder.appendingPathComponent(id.uuidString + ".pdraft") }
    func write(_ bytes: Data, id: UUID, name: String, ext: String) throws {
        guard LocalFiles.modern.contains(ext), bytes.starts(with: [80, 75]),
            bytes.count <= LocalFiles.maximum,
            name == (name as NSString).lastPathComponent, name.utf8.count <= 1024
        else {
            throw DeskError("Unable to save a recovery draft.")
        }
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var data = try JSONEncoder().encode(
            Header(name: name, ext: ext, timestamp: Date().timeIntervalSince1970))
        data.append(10)
        data.append(bytes)
        try data.write(to: file(id), options: .atomic)
    }
    private func header(_ data: Data) throws -> Header {
        guard let end = data.firstIndex(of: 10) else { throw DeskError("Incomplete draft.") }
        return try JSONDecoder().decode(Header.self, from: data.prefix(upTo: end))
    }
    func rows(excluding active: Set<UUID> = []) -> [[String: Any]] {
        let files =
            (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        var found: [(UUID, Header)] = []
        for path in files where path.pathExtension == "pdraft" {
            guard let id = UUID(uuidString: path.deletingPathExtension().lastPathComponent),
                !active.contains(id),
                let handle = try? FileHandle(forReadingFrom: path)
            else { continue }
            defer { try? handle.close() }
            if let bytes = try? handle.read(upToCount: 8192), let meta = try? header(bytes) {
                found.append((id, meta))
            }
        }
        return found.sorted { $0.1.timestamp > $1.1.timestamp }.map { (id, h) in
            ["id": id.uuidString, "name": h.name, "timestamp": h.timestamp]
        }
    }
    func read(_ id: UUID) throws -> [String: Any] {
        let data = try Data(contentsOf: file(id))
        let meta = try header(data)
        guard let end = data.firstIndex(of: 10), LocalFiles.modern.contains(meta.ext) else {
            throw DeskError("Invalid draft.")
        }
        let stem = (meta.name as NSString).deletingPathExtension
        let name = (stem.hasSuffix(" (Recovered)") ? stem : stem + " (Recovered)") + "." + meta.ext
        return [
            "name": name, "editorType": meta.ext, "recovery": id.uuidString,
            "data": data.dropFirst(end + 1).base64EncodedString(),
        ]
    }
    func remove(_ id: UUID) throws {
        if FileManager.default.fileExists(atPath: file(id).path) {
            try FileManager.default.removeItem(at: file(id))
        }
    }
}
