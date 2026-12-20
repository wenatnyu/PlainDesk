import Foundation

struct DeskError: LocalizedError {
    let message: String
    init(_ text: String) { message = text }
    var errorDescription: String? { message }
}

enum LocalFiles {
    static let modern = ["docx", "xlsx", "pptx"]
    static let legacy = ["doc", "xls", "ppt"]
    static let maximum = 64 * 1024 * 1024
    static func read(_ url: URL) throws -> Data {
        let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard values.isRegularFile == true else { throw DeskError("Choose a local file.") }
        guard let size = values.fileSize, size <= maximum else {
            throw DeskError("This file exceeds the 64 MB limit.")
        }
        let data = try Data(contentsOf: url)
        guard data.count <= maximum else { throw DeskError("This file exceeds the 64 MB limit.") }
        return data
    }

    static func load(name: String, data: Data) throws -> [String: Any] {
        let ext = (name as NSString).pathExtension.lowercased()
        if modern.contains(ext) { return ["name": name, "data": data.base64EncodedString()] }
        guard legacy.contains(ext) else { throw DeskError("Choose a Word, Excel, or PowerPoint file.") }
        let bytes = try convert(data, from: ext, to: ext + "x")
        return [
            "name": (name as NSString).deletingPathExtension + "." + ext + "x",
            "data": bytes.base64EncodedString(), "legacy": true,
        ]
    }

    // The editor always works with OOXML. Convert only when the destination is a legacy file.
    static func output(_ bytes: Data, for ext: String) throws -> Data {
        let target = ext.lowercased()
        guard bytes.count <= maximum else { throw DeskError("This file exceeds the 64 MB limit.") }
        if modern.contains(target) { return bytes }
        guard legacy.contains(target) else { throw DeskError("Unsupported file extension.") }
        let parts = ["doc": "word/document.xml", "xls": "xl/workbook.xml", "ppt": "ppt/presentation.xml"]
        guard let part = parts[target], bytes.starts(with: [0x50, 0x4b, 0x03, 0x04]),
            bytes.range(of: Data(part.utf8), options: .backwards) != nil
        else {
            throw DeskError("The document type does not match the original file.")
        }
        return try convert(bytes, from: target + "x", to: target)
    }

    // Modern files do not start any external program.
    static var converter: URL? {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let app = "Applications/LibreOffice.app/Contents/MacOS/soffice"
        let urls = [
            URL(fileURLWithPath: "/" + app),
            home.appendingPathComponent(app),
            // Optional, separately provisioned local converter. Never search the working directory.
            home.appendingPathComponent(
                "Library/Application Support/PlainDesk/Converters/LibreOffice.app/Contents/MacOS/soffice"),
        ]
        return urls.first { FileManager.default.isExecutableFile(atPath: $0.path) }
    }

    private static func convert(_ bytes: Data, from sourceExt: String, to targetExt: String) throws -> Data {
        guard let exe = converter else {
            throw DeskError("Install LibreOffice in Applications to open DOC, XLS or PPT files.")
        }
        let filters = ["doc": "doc:MS Word 97", "xls": "xls:MS Excel 97", "ppt": "ppt:MS PowerPoint 97"]
        let format = filters[targetExt] ?? targetExt
        let fm = FileManager.default
        let temp = fm.temporaryDirectory.appendingPathComponent(
            "PlainDesk-" + UUID().uuidString, isDirectory: true)
        let profile = temp.appendingPathComponent("profile", isDirectory: true)
        let user = profile.appendingPathComponent("user", isDirectory: true)
        try fm.createDirectory(
            at: temp, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: temp) }
        try fm.createDirectory(at: user, withIntermediateDirectories: true)
        let prefs = """
            <?xml version="1.0" encoding="UTF-8"?>
            <oor:items xmlns:oor="http://openoffice.org/2001/registry">
              <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
                <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
                <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
              </item>
            </oor:items>
            """
        try prefs.write(
            to: user.appendingPathComponent("registrymodifications.xcu"), atomically: true, encoding: .utf8)
        let source = temp.appendingPathComponent("source." + sourceExt)
        try bytes.write(to: source, options: .atomic)
        let process = Process()
        process.executableURL = exe
        process.currentDirectoryURL = temp
        process.arguments = [
            "-env:UserInstallation=" + profile.absoluteString, "--headless", "--nologo",
            "--norestore", "--nodefault", "--convert-to", format, "--outdir", temp.path, source.path,
        ]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        let deadline = Date(timeIntervalSinceNow: 55)
        while process.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.08) }
        if process.isRunning {
            process.terminate()
            throw DeskError("Conversion timed out. Check the original file in LibreOffice.")
        }
        let converted = temp.appendingPathComponent("source." + targetExt)
        guard process.terminationStatus == 0, fm.fileExists(atPath: converted.path) else {
            throw DeskError("Conversion failed. Check whether the file is password-protected or damaged.")
        }
        let result = try read(converted)
        if legacy.contains(targetExt) {
            // Check both the OLE container and its expected Office 97 stream before writing.
            let streams = ["doc": "WordDocument", "xls": "Workbook", "ppt": "PowerPoint Document"]
            guard let stream = streams[targetExt]?.data(using: .utf16LittleEndian),
                result.count >= 1536, result.count % 512 == 0,
                result.starts(with: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
                result.range(of: stream, options: .backwards) != nil
            else {
                throw DeskError(
                    "Conversion did not produce a valid Office file. Use Save As to keep your edits.")
            }
        } else if !result.starts(with: [0x50, 0x4b, 0x03, 0x04]) {
            throw DeskError("The converted file could not be opened.")
        }
        return result
    }
}
