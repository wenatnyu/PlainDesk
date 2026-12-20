# Contributing to PlainDesk

Keep the interface small, English-only and keyboard-friendly. Start with a real editing task. Prefer an existing menu or shortcut before adding another control. Keep document processing local.

## Reproduce a problem

Use a small, fictional document with the fewest elements that reproduce the issue. Include the file extension, macOS version, chip, PlainDesk version and steps. For a saving problem, compare the original with a copy after saving and reopening. For older formats, include your LibreOffice version.

Never attach personal documents, recovery drafts or backups. Removing visible text can leave author details, comments, hidden sheets, embedded files and revision history. See [security reporting](SECURITY.md) for sensitive issues.

## Make a change

1. Follow the [build guide](docs/BUILD.md) and run `npm ci`.
2. Change the smallest relevant part and add a regression test. Keep paths and disk writes in Swift. Keep the editor bridge limited to explicit operations.
3. Run `npm test` and `npm run build`. If your change affects conversions, install LibreOffice and run `npm run test:legacy`.
4. Check the feature in both appearances and in a second window. For edits to a file format, save twice, reopen, check unrelated parts and try reverting. Include a test of cancellation or failure where relevant.
5. Describe the behavior, tests and known limitations. Keep generated files, local identities and signing material out of changes.

The project uses the [MIT License](LICENSE). Keep third-party notices current when changing dependencies.
