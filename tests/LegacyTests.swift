import Cocoa

extension DesktopTests {
    // Exercise both kinds of document where the editor must never silently write to the original.
    @MainActor static func protectedDocuments(legacyOnly: Bool) async throws {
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
        prefs.set(true, forKey: "AutoSaveToOriginal")
        let app = Desktop(
            defaults: prefs, drafts: store, page: root.appendingPathComponent("build/web/index.html"))
        let available = LocalFiles.converter != nil
        if !available {
            if legacyOnly { throw DeskError("Install LibreOffice to run legacy tests.") }
            print("Skipping DOC, XLS and PPT conversions. LibreOffice is not installed.")
        }
        let formats = (legacyOnly ? [] : LocalFiles.modern) + (available ? LocalFiles.legacy : [])
        var samples: [(String, URL, Data, DeskWindow)] = []
        for ext in formats {
            let destination = folder.appendingPathComponent("Test." + ext)
            let bytes: Data
            if LocalFiles.modern.contains(ext) {
                bytes = try Data(contentsOf: root.appendingPathComponent("build/field." + ext))
            } else {
                let raw = try Data(contentsOf: root.appendingPathComponent("templates/blank." + ext + "x"))
                bytes = try LocalFiles.output(raw, for: ext)
            }
            try bytes.write(to: destination)
            let desk = app.create(url: destination)
            samples.append((ext, destination, bytes, desk))
        }
        try await wait("Protected documents did not load") { samples.allSatisfy { $0.3.opened } }
        for (ext, _, _, desk) in samples {
            _ = try await js(
                desk,
                """
                const el=document.querySelector('.pd-page p, .ps-fx, .pd-stage .pd-layer div')
                if (el.matches('input')) el.value='Test \(ext)'
                else el.textContent='Test \(ext)'
                el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))
                await window.checkpoint()
                if (await window.desk('autosave')) throw Error('Automatic overwrite allowed')
                const save=window.desk('save')
                const warning=document.getElementById('compatibility')
                if (!warning.open) throw Error('Missing compatibility warning')
                warning.querySelector('button[value=cancel]').click()
                if (await save) throw Error('Cancellation ignored')
                """)
        }
        try check(store.rows().count == samples.count, "Missing protected drafts")
        for (ext, url, bytes, desk) in samples {
            try check(try Data(contentsOf: url) == bytes, "Protected file overwritten")
            _ = try await js(
                desk,
                """
                const save=window.desk('save')
                document.querySelector('#compatibility button[value=save]').click()
                if (!await save) throw Error(document.getElementById('notice').textContent)
                """)
            try check(desk.canRevert, "Missing restore point for " + ext)
            if desk === app.windows.last, let file = NSApp.mainMenu?.item(withTitle: "File")?.submenu {
                try check(file.item(withTitle: "Revert to Original…") != nil, "Missing revert menu")
            }
            let saved = try Data(contentsOf: url)
            try check(saved != bytes, "Save did not change file")
            desk.window.close()
            let again = app.create(url: url)
            try await wait("Reopening " + ext) { again.opened }
            let text = try await js(
                again,
                "const el=document.querySelector('.pd-page p, .ps-fx, .pd-stage .pd-layer div');return el.value || el.textContent"
            )
            try check(text.contains("Test " + ext), "Missing edit in " + ext)
            _ = try await js(
                again,
                """
                const dialog=document.getElementById('revert')
                const cancelled=window.desk('revert')
                dialog.querySelector('button[value=cancel]').click()
                if (await cancelled) throw Error('Revert ignored cancellation')
                const restore=window.desk('revert')
                dialog.querySelector('button[value=revert]').click()
                if (!await restore) throw Error(document.getElementById('notice').textContent)
                """)
            try check(try Data(contentsOf: url) == bytes, "Restore did not put back the original bytes")
            _ = try await js(
                again,
                """
                const restore=window.desk('revert')
                document.getElementById('revert').close('revert')
                if (!await restore) throw Error('Second restore failed')
                """)
            try check(try Data(contentsOf: url) == saved, "Restore could not be reversed")
            again.window.close()
            print(ext.uppercased(), "draft, warning, save, reopen and reversible restore OK")
        }
        try check(store.rows().isEmpty, "Protected document drafts not cleared")
    }
}
