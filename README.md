# PlainDesk

**One app. Three editors. Zero clutter.**

PlainDesk is a local document, spreadsheet and presentation editor for macOS. Open a file, make a quick change and save it in place. No account, subscription or cloud service is required.

**[Download v0.2.1 for Mac](https://github.com/wenatnyu/PlainDesk/releases/tag/v0.2.1)** · Early Preview · macOS 13+ · Apple silicon and Intel · [MIT](LICENSE)

Use copies of important files while testing. Complex formatting, formulas and older Office formats can change when saved. Review the [format limits](#format-limits) before editing an original.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/home.png" alt="Home with Document, Spreadsheet and Presentation shortcuts" width="800">
</picture>

## Start here

Download [**PlainDesk-Mac-universal.zip**](https://github.com/wenatnyu/PlainDesk/releases/download/v0.2.1/PlainDesk-Mac-universal.zip) for Apple silicon or Intel. Unzip it, drag **PlainDesk.app** to **Applications**, then double-click it.

**If macOS can’t verify PlainDesk**

This preview isn’t notarized by Apple. Only continue if you trust the source and [verify the download](#verify-a-download).

1. Dismiss the alert and open **System Settings → Privacy & Security**.
2. Scroll to **Security**, click **Open Anyway** for PlainDesk, then confirm.

If macOS says the app is damaged or will harm your Mac, **don’t open it**. [Apple’s guide](https://support.apple.com/en-us/102445)

[Release notes and checksums](https://github.com/wenatnyu/PlainDesk/releases/tag/v0.2.1) · [Build from source](#build-from-source) · [macOS build status](https://github.com/wenatnyu/PlainDesk/actions/workflows/macos.yml) · [Report a bug](https://github.com/wenatnyu/PlainDesk/issues/new/choose)

| Action | Shortcut or menu |
| --- | --- |
| New window | ⌘N |
| Open one or more files | ⌘O or drop them on a window |
| Save to the current file | ⌘S |
| Save As and continue in the new file | ⇧⌘S |
| Restore the protected version | File → Revert to Original… |
| Recent files | Home or File → Open Recent |
| Change appearance | View → Appearance → System, Light or Dark |
| Close this window | ⌘W |

Each file opens in its own window. Opening the same path again brings its window forward. New and recovered documents ask for a location on the first save. Canceling Save As keeps the current destination. The back arrow returns to Home.

## Protecting your work

**Drafts** save automatically about 1.5 seconds after a pause. During continuous typing, PlainDesk attempts a checkpoint every 12 seconds. After an unexpected exit, select a file under **Recover Drafts** on Home. A recovered draft opens separately in its modern format. Save it to keep it. Choosing **Don’t Save** discards its draft. Work since the last successful checkpoint can be lost.

**Backups** protect the original when you overwrite an existing file, including a file you replace using Save As. PlainDesk retains the first version across repeated saves and reopens while the path and last saved contents match. **File → Revert to Original…** asks for confirmation, checks the backup in the editor and restores its exact bytes. This discards unsaved edits. Revert again to get the previous saved version back. Saving new edits after reverting starts a new backup. If the file changed outside PlainDesk or the backup cannot be verified, keep your edits with Save As.

**File → Auto Save to Original** is off by default. Enable it to save eligible files after about eight seconds of inactivity. Finish a spreadsheet entry with Return or Tab. Older formats and files flagged for limited preview only receive recovery drafts. On the first manual overwrite, review the warning and choose Save, Save As or Cancel. Detection covers common features and cannot identify every incompatibility.

### Local data

| Location | Contents |
| --- | --- |
| `~/Library/Application Support/PlainDesk/Recovery/` | Unsaved recovery drafts |
| `~/Library/Application Support/PlainDesk/Backups/` | Original files under hashed names for up to 20 recently overwritten paths |
| macOS preferences | Appearance, Auto Save setting and up to ten recent paths |

Drafts and backups contain document data. PlainDesk does not encrypt them. Clearing Recent Files only clears history. To remove stored copies, recover any drafts you want to keep, quit PlainDesk, then remove the corresponding folders in Finder. Keep separate backups for important work. Files in a sync folder may be uploaded by the folder’s sync provider.

## Format limits

| Format | What works | What to check |
| --- | --- | --- |
| DOCX | Paragraphs, text styles, lists, alignment and table cells | Pages appear continuously. Pagination, fields, revisions, headers, floating objects and embedded images have limited support. |
| XLSX | Cells, ranges, sheets, merged cells, number formats and basic formulas | Complex or cross-sheet formulas may show stale cached values. Charts have no preview. Protected sheets and shared or array formulas are read-only. |
| PPTX | Slide navigation, text, tables, moving text boxes and adding slides | Formatting applies to the whole text box. Masters, grouped shapes, charts, animations and video may look different or be missing. |
| DOC, XLS, PPT | Local conversion through LibreOffice on open and save | Conversion may change layout, formulas or embedded features. Choose a modern extension in Save As to avoid converting back. |

Spreadsheet calculations cover basic arithmetic, same-sheet references, ranges, `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT` and `ROUND`. Verify important results in a full spreadsheet application. Use the cell address field to jump to a cell such as B12. Double-click to edit a value. On slides, double-click empty space to add a text box and drag the handle above it to move it.

The file size limit is 64 MiB, with up to 180 MiB of unpacked data. Encrypted files, macros and digital signatures are unsupported. XLS workbooks exceeding 65,536 rows or 256 columns require XLSX.

### Verify a download

Keep the ZIP and [SHA256SUMS.txt](https://github.com/wenatnyu/PlainDesk/releases/download/v0.2.1/SHA256SUMS.txt) from the same release in one folder. In Terminal, run this command there. For the smaller Apple silicon ZIP, replace `universal` with `arm64`. Continue only if the ZIP shows `OK`.

```sh
grep '  PlainDesk-Mac-universal.zip$' SHA256SUMS.txt | shasum -a 256 -c -
```

### Older formats

For DOC, XLS and PPT, install [LibreOffice](https://www.libreoffice.org/download/download-libreoffice/) in `/Applications` or `~/Applications`. A separately provisioned converter can also live in `~/Library/Application Support/PlainDesk/Converters/LibreOffice.app`. PlainDesk checks those locations in that order. Each conversion uses an isolated temporary profile with macros disabled. LibreOffice is optional and distributed separately. DOCX, XLSX and PPTX work without it.

## Build from source

Use a recent macOS SDK, Xcode Command Line Tools, Node.js 20 or later and npm. Run the following commands from the project root in a logged-in macOS session.

```sh
npm ci
npm test
npm run build
open build/PlainDesk.app
```

The suite uses temporary files and isolated app preferences. Legacy tests run when LibreOffice is detected. To require them, run `npm run test:legacy`. For a universal local archive, run `npm run package -- universal`. See [build and signing notes](docs/BUILD.md).

## Project

The Swift shell lives in `native/`. The local WebKit interface and three editors live in `src/`. Blank OOXML files in `templates/` were generated with python-docx, openpyxl and python-pptx. The editor uses fflate and Lucide. See [third-party notices](THIRD_PARTY_NOTICES.txt).

[Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Reporting security issues](SECURITY.md) · [License](LICENSE)
