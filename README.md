# ipa-downloader

A small macOS GUI for [`ipatool`](https://github.com/majd/ipatool) — search the App Store, sign in with your Apple ID, and download `.ipa` files for apps tied to your account.

Built with [Wails v2](https://wails.io/) (Go + a small vanilla-JS frontend).

## What it does

- **Search** the App Store and see results inline with bundle ID, version, and price
- **Sign in** to your Apple ID directly in the app, with 2FA handled in a follow-up prompt
- **Download** an `.ipa` to a folder of your choice — the row itself becomes a progress bar as the file streams in
- **Pick an older version** from a dropdown (most recent 25 versions of an app, with release dates)
- **Direct download by bundle ID or numeric App ID** for delisted apps that don't appear in search

All actual App Store work is delegated to `ipatool`; this is just a thin GUI on top.

## Requirements

- macOS (Apple Silicon — easy to extend to Intel by changing the `ipatool` path)
- [`ipatool`](https://github.com/majd/ipatool) installed at `/opt/homebrew/bin/ipatool`
  ```bash
  brew install ipatool
  ```
- An Apple ID with at least one app in its purchase history (free apps work fine)

## Building from source

You'll need:

- Go 1.21+
- Node.js 18+
- The Wails CLI:
  ```bash
  go install github.com/wailsapp/wails/v2/cmd/wails@latest
  ```

Then:

```bash
git clone https://github.com/jowtron/ipa-downloader.git
cd ipa-downloader
wails build
open build/bin/ipatool-gui.app
```

For development with hot reload:

```bash
wails dev
```

## Usage

1. Click the auth pill in the top-right to open the sign-in panel.
2. Enter your Apple ID email and password. If 2FA is required (it usually is), a code will be sent to your trusted devices — enter it in the code field that appears, and submit again.
3. Search for an app, or paste a bundle ID / numeric App ID into the **Direct** field for delisted apps.
4. Optionally click the version chip on a row (e.g. `v4.3.2 ▾`) to pick an older version.
5. Hit **Download**. The row turns into a progress bar; the IPA lands in your chosen folder.

## Limitations

- Downloads are limited to apps your Apple ID has purchased (or downloaded for free) at some point. ipatool can't bypass App Store entitlements.
- Search only finds apps currently live on the App Store. **Delisted apps require the bundle ID or App ID** — easiest sources are iMazing's app library, your Apple purchase history at <https://reportaproblem.apple.com>, or old Apple receipt emails.
- The app is unsigned. On a fresh Mac, Gatekeeper will refuse to open it on first launch — right-click the `.app` and choose **Open** to bypass once.
- Apple periodically invalidates the App Store auth token. If a download starts failing with "Sign In to the iTunes Store", click the auth pill and sign in again.
- `ipatool` only emits a single result line per command (no incremental progress on stdout), so the progress bar is driven by polling the output file size on disk against Apple's iTunes Search API for the expected total. If iTunes Search doesn't know the size, the bar uses an indeterminate animation that fills on completion.

## Credits

This is a frontend for [`ipatool`](https://github.com/majd/ipatool) by [@majd](https://github.com/majd) — that project does the real work.

## License

MIT — see [LICENSE](LICENSE).
