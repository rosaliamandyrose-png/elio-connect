# ELIO Connect auto-updater setup (one time)

The updater uses Tauri's signed updater artifacts and the GitHub Releases endpoint configured in `src-tauri/tauri.conf.json`.

## Generate the signing keypair

From the repository root in Windows PowerShell, run:

```powershell
npm run tauri -- signer generate -w "$env:USERPROFILE\.tauri\elio-connect.key"
```

Choose and securely save a strong password when prompted. The command creates the private key file and prints the corresponding public key.

1. Copy the **public key** printed by the command into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`, replacing `REPLACE_WITH_TAURI_SIGNING_PUBLIC_KEY`.
2. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**.
3. Create `TAURI_SIGNING_PRIVATE_KEY` with the complete contents of the generated `elio-connect.key` private-key file.
4. Create `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` with the password chosen during key generation.

Keep the private key and password out of Git. Do not commit the key file.

## Release behavior

Every push to `main` builds a uniquely versioned Windows release, publishes NSIS and MSI installers plus signed updater artifacts, and updates the GitHub Releases latest.json manifest. The app's **Check for updates** button reads that manifest, then **Download & Restart** installs the signed update and relaunches ELIO Connect.

The signing keypair is generated once and reused for future releases. Replacing it requires updating both the GitHub secrets and the public key in the app configuration.
