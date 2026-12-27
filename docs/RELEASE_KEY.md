# The release key tool

`tools/release-key.mjs` makes a release key, lists the finished packages, seals the list and checks the seal. The products accept a list only when it carries the right seal; see [application packages](APP_PACKAGES.md).

**Status, 27 December 2026:** tested with practice keys only. The automated tests also use it in a real terminal on macOS and Linux, typing the password; Windows has no such test yet. No real key exists, no list has been published, and no product carries a public key yet. Making the real keys and publishing a release are decisions for the project owner.

## Rules

- Use the tool on the owner's own computer. Never use it in GitHub Actions or on a shared computer.
- Keep the `.private.json` file on a USB stick. Never put it in a repository, an installer, an email or a chat. The same goes for its password.
- Make two keys, a main one and a spare, with different names. Keep the sticks in different places.
- Nobody can recover a lost key file or a forgotten password. That is what the spare is for.
- Give a practice key a name that starts with `practice`. The tool then warns when it seals a list.

The tool uses no network. It asks for the password in the terminal, never as part of a command. It refuses to make a key inside a Git project or in a folder it recognises as synced (iCloud Drive, OneDrive, Dropbox or Google Drive). It cannot recognise every sync program.

## Practise first

You need Node.js 26.14.0 and a copy of this repository. Run the commands from the repository's folder. Replace `<stick>` with the folder on the USB stick, and `<release>` with the folder that holds the finished packages.

1. Make a practice key. Type a password twice; nothing shows while you type.

   ```
   node tools/release-key.mjs make-key <stick> --name practice-main
   ```

2. List the packages. Every app needs all six files. To list only some apps, add `--apps pages,sheets`; other apps that are already in the list stay as they are.

   ```
   node tools/release-key.mjs make-list <release> --version 0.1.0
   ```

3. Seal the list. Only the first list ever needs `--number 1`.

   ```
   node tools/release-key.mjs seal <release> --key <stick>/practice-main.private.json --number 1
   ```

4. Check the seal and every file.

   ```
   node tools/release-key.mjs check <release> --public <stick>/practice-main.public.json
   ```

5. Delete the practice key and the practice list.

## The files

| File | What it is | Share it? |
| --- | --- | --- |
| `<name>.private.json` | The secret half, locked with the password | Never |
| `<name>.public.json` | The public half, for the products | Yes |
| `brightdesk-packages.json` | The list before it is sealed | Not needed |
| `brightdesk-list.json` | The sealed list | Yes, with its seal |
| `brightdesk-list.json.sig` | The seal | Yes, with the list |

The secret half is locked with AES-256-GCM, using a key made from the password with scrypt.

## Each later list

- Each list needs a higher number than the last one, or the products refuse it. The tool adds one to the `brightdesk-list.json` in the release folder, so copy the last published list there first.
- A seal lasts at most 90 days. Seal the list again before the date the tool shows. Packages that were already saved can still be checked offline after that date.

## Still to do before a real release

1. Practise on the owner's own computer, with a USB stick.
2. Put both public halves in every product, and test that each product accepts a list from either key.
3. Decide where the sealed list is published.
4. Decide what to do if a key is lost or stolen. A product that trusts a stolen key keeps trusting it until the product is updated.
5. Make the real keys.
