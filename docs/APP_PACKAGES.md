# Application packages

`src/app-packages.mjs` gets and checks the desktop installers of the Brightdesk Office Suite and the ten applications. It does not run them.

## The 66 packages

There are 11 targets: `suite`, `pages`, `sheets`, `decks`, `notes`, `database`, `forms`, `lists`, `planner`, `to-do` and `workspace`. Each has six packages, named `app/<target>/<format>` in the signed list.

| Format | Platform | File name for Pages 0.1.0 |
| --- | --- | --- |
| `nsis` | Windows | `Brightdesk-Pages-0.1.0-x64.exe` |
| `dmg` | macOS | `Brightdesk-Pages-0.1.0-universal.dmg` |
| `pkg` | macOS | `Brightdesk-Pages-0.1.0-universal.pkg` |
| `zip` | macOS | `Brightdesk-Pages-0.1.0-universal.zip` |
| `appimage` | Linux | `brightdesk-pages-0.1.0-x86_64.AppImage` |
| `deb` | Linux | `brightdesk-pages-0.1.0-amd64.deb` |

These are the names electron-builder makes. On Linux the ending is `x86_64` or `amd64`, never `x64`.

## Making the list for a release

1. Put the finished packages in one folder and call `describeAppPackages({ directory, version, releaseUrl })`. It returns `resources` with the size and SHA-256 of each file, and `missing` with the names that are not there. Do not release while `missing` has entries.
2. Put `resources` in a [signed manifest](SIGNED_MANIFESTS.md). Sign it with a key kept outside every repository. Use a manifest that holds application packages only, because any other entry is refused.
3. Publish the list and its signature with the release.

The packages come from Brightdesk releases on GitHub (`github.com/conz20/Brightdesk-*/releases/download/`). Any other address is refused.

## Using the list

- `verifyAppManifest(options)` takes the options of `verifySignedManifest`, checks the signature and every entry, and returns `packages` and `missing`.
- `planAppUpdates(list, { platform, installed })` says `install`, `update`, `up-to-date` or `installed-is-newer` for each application. It never suggests an older version.
- `downloadAppPackage(list, id, { destination, signal, onProgress })` gets one package. GitHub sends a release download on to its file storage once. That one step is followed, to `release-assets.githubusercontent.com` or `objects.githubusercontent.com` only. A file that is already in the folder is reused if it is right, and kept and reported if it is not. An interrupted download starts again from the beginning.
- `verifyAppPackageFolder({ directory, ...options })` checks saved packages without a connection. Each one is `verified`, `damaged`, `missing` or `unreadable`. An expired list still works here, and `expired` says so: the date limits what is fetched as new, not the use of files a person already has.

A person needs the packages, the list and its signature to install offline. The Suite and the applications are separate packages, so neither needs the other.

## What the product does

- Ask before downloading, show progress, and let the person cancel.
- Open only a package whose check has just passed, from a folder other users cannot change. A file could be swapped between the check and the opening.
- Leave installing, updating, repairing and uninstalling to the package's own installer. It keeps the person's documents.
- Keep working when none of this is available.

## Not done yet

- No Brightdesk release and no production signing key exist, so no real Brightdesk package has gone through this.
- No product uses it. The Suite opens its download page in the browser.
- Installing, updating, repairing and uninstalling the 66 packages must be tested on Windows, macOS and Linux in the product repositories.
