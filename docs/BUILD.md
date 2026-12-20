# Local builds

Use macOS 13 or later with a recent Xcode or Command Line Tools installation, the macOS 14 SDK or newer, Node.js 20 or later, and npm. Use the project root as your working directory. The WebKit tests need a logged-in macOS session.

```sh
npm ci
npm test
npm run build
open build/PlainDesk.app
```

The default build targets the architecture reported by `uname -m`. The deployment target comes from `native/Info.plist`. When changing the version, keep `CFBundleShortVersionString`, `package.json`, and `package-lock.json` in sync and increment `CFBundleVersion`.

## Package a preview

Choose one command. Each rebuilds the app, checks the executable architectures, verifies the extracted ZIP signature, and writes a SHA-256 checksum alongside the ZIP.

| Command | Output under `build/` |
| --- | --- |
| `npm run package -- arm64` | `PlainDesk-Mac-arm64.zip` |
| `npm run package -- x86_64` | `PlainDesk-Mac-x86_64.zip` |
| `npm run package -- universal` | `PlainDesk-Mac-universal.zip` |

The same targets work with `npm run build -- universal` and the other two build variants. Each build replaces `build/PlainDesk.app`. The ZIP contains the app, its MIT license, and third-party notices. LibreOffice is a separate installation for DOC, XLS, and PPT.

To inspect a universal build and check the ZIP locally, run

```sh
cd build
lipo -archs PlainDesk.app/Contents/MacOS/PlainDesk
codesign --verify --strict --all-architectures PlainDesk.app
shasum -a 256 -c PlainDesk-Mac-universal.zip.sha256
```

## Signing and automation

By default, local previews use an ad hoc signature. To test a signing identity already installed in your keychain, set `PLAINDESK_SIGN_IDENTITY` to its name for a single build. The script enables the hardened runtime in that mode and omits the network timestamp. Keep credentials out of the repository.

The build stays local. Before distributing a download beyond local testing, review [Apple’s notarization guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) for Developer ID signing, secure timestamps, notarization, and ticket stapling.

The optional [macOS workflow](../.github/workflows/macos.yml) runs tests on Apple silicon and Intel runners and verifies preview packages. Its repository permissions are read-only. It does not upload packages or create releases.
