# Remove Seira completely

Uninstalling the app usually removes the program and keeps your data: your
bots, chats, memory, files and settings stay on this computer, so a later
install picks up where you left off. Some uninstall commands below delete the
package's own data too, such as the Flatpak's with `--delete-data`. To remove Seira's data as well, uninstall the app
and then delete the folders listed for your platform below. This file is the
source of [Remove Seira completely](https://docs.seira.bot/docs/getting-started/remove-seira)
on the docs site.

Deleting these folders cannot be undone. Check each path before you delete it,
and delete only folders that belong to Seira.

## Before you start

1. **Keep a copy if you may want it back.** Open
   **Settings → Import & export → Take things out → Export full backup** and
   save the file outside the folders below. A backup holds the workspace that is
   open, so open each other workspace you want to keep and export it too. Saved
   sign-ins and connections are not in it; see
   [Data and backups](https://docs.seira.bot/docs/self-hosting/data-and-backups).
2. **Note any local environment you added.** Each uses `~/.seira-<name>` or the
   folder you chose for it, and the list of them is in the settings folder you
   are about to delete.
3. **Remove the Sentinel schedule, if you set one up.** On macOS and Linux,
   run `seira service uninstall --sentinel` with the same command you set it
   up with, then run the commands it prints as the user who set it up. On
   Windows, delete the `Seira Sentinel` task in Task Scheduler. See
   [Sentinel](sentinel.md#installing-it).

   On Linux, after the first printed command disables and stops the timer,
   run `systemctl --user stop seira-sentinel.service`. Check that
   `systemctl --user is-active seira-sentinel.service` prints `inactive` or
   `failed` before running the remaining commands or deleting the Sentinel
   output folder.

   If you also have a Sentinel schedule from before the rename, check its
   files and confirm they belong to your old Sentinel installation before
   removing it. Run the cleanup as the user who installed that schedule.

   - On macOS, if `~/Library/LaunchAgents/com.openmausbot.sentinel.plist` is
     yours, run `launchctl bootout gui/$(id -u)/com.openmausbot.sentinel` if
     it is loaded, then delete the plist once the agent is unloaded.
   - On Linux, check the `openmausbot-sentinel.timer` and
     `openmausbot-sentinel.service` files in `~/.config/systemd/user`. For
     that schedule, run
     `systemctl --user disable --now openmausbot-sentinel.timer`. If its
     service is still running, stop it with
     `systemctl --user stop openmausbot-sentinel.service`. Once it is
     stopped, delete only the legacy files you verified and run
     `systemctl --user daemon-reload`.
4. **Quit Seira.** Choose **Quit Seira** from its icon in the menu bar or the
   system tray, so nothing still writes to these folders.

## Windows

| Installed with | Uninstall | Then delete |
|---|---|---|
| Installer (`Seira-setup.exe`) | **Windows Settings → Apps → Installed apps**, then **Seira → Uninstall** | `%USERPROFILE%\.seira` and `%APPDATA%\Seira` |
| Microsoft Store | **Windows Settings → Apps → Installed apps**, then **Seira → Uninstall** | `%USERPROFILE%\.seira`, and `%APPDATA%\Seira` if it exists |

The installer's uninstaller removes the program only; both folders stay until
you delete them. Paste a path such as `%APPDATA%\Seira` into the address bar of
File Explorer to open it, and delete `%APPDATA%\Seira` only once you have
checked that it is the Seira app's settings folder, not another app's.

## macOS

These steps are for the Seira desktop app from the disk image. The Seira
companion from the Mac App Store does not run bots on the Mac.

1. Drag **Seira** from **Applications** to the Trash.
2. In Finder, choose **Go → Go to Folder** and delete each of these:
   - `~/.seira`
   - `~/Library/Application Support/Seira`
   - `~/Library/Logs/Seira`
3. In **Keychain Access**, search for Seira. The app may have left an item that
   holds the key to its saved sign-ins, often named `Seira Safe Storage`. A
   name alone does not prove whose it is: delete an item only once you have
   checked it is the Seira app's, and leave any you are not sure of.

## Linux

| Installed with | Uninstall |
|---|---|
| Debian package (`.deb`) | `sudo apt purge seira` |
| pacman package you built | `sudo pacman -R seira` |
| Snap | `sudo snap remove --purge seira` |
| Flatpak | `flatpak uninstall --user --delete-data bot.seira.Seira` (`--system` instead of `--user` if you installed it system-wide). Leave out `--delete-data` to keep its settings. |
| AppImage | Delete the `.AppImage` file. If you added it to the app menu as in [Linux desktop](linux-desktop.md#add-the-appimage-to-your-launcher), also delete `~/.local/share/applications/seira.desktop` and `~/.local/share/icons/hicolor/scalable/apps/seira.svg`. |

Removing the Debian or pacman package also removes the AppArmor profile it
installed for the bot browser. For the Snap, check `snap saved` for copies of
Seira's data an earlier removal kept; `sudo snap forget <set-id> seira` deletes
one. Delete `~/snap/seira` too if it is still there.

Then delete, whichever way you installed:

- `~/.seira`. The Flatpak uses this folder outside its sandbox, so
  `--delete-data` does not remove it.
- `~/.config/Seira`. The Flatpak keeps this folder in its app data,
  `~/.var/app/bot.seira.Seira`, which `--delete-data` removes if it exists.
- `~/.config/autostart/seira.desktop`, if it exists. It starts Seira at login.
- In your keyring (**Passwords and Keys** or **KWallet Manager**), the item
  that holds the key to Seira's saved sign-ins, often named
  `Seira Safe Storage`, if there is one. Depending on the desktop, Seira may not
  have used the keyring at all; delete an item only once you have checked it is
  the Seira app's.

If you set `XDG_CONFIG_HOME`, the two `~/.config` paths are under it instead.

## Other folders Seira may have made

These exist only if you used the feature. Delete them too to remove everything:

| Folder | What it holds |
|---|---|
| `~/.seira-clean` and `~/.seira-profiles` | More workspaces of this computer's own, such as the ones you added on the rail. |
| `~/.seira-<name>`, or the folder you chose | A local environment you added. |
| `~/.seira-meet` | Speech-to-text for meeting notes, installed on first use. |
| `~/.seira-companion` | The pairing with your phone. If you set `SEIRA_COMPANION_DIR`, it is that folder. |
| `Documents/Seira` | What Cloud bots made, brought down to this computer. These are your files: keep any you need. |

On Windows, `~` is `%USERPROFILE%`.

If you started Seira with `SEIRA_DATA_DIR` set, its data is in that folder
instead of `~/.seira`, and the workspaces sit beside it as `<folder>-clean` and
`<folder>-profiles`.

If you ran Sentinel, what it found is in a folder of its own, outside the data:
`seira-sentinel` in `~/Library/Application Support` on macOS; on Linux in
`$XDG_STATE_HOME` if it is an absolute path, otherwise in `~/.local/state`; on
Windows in `%LOCALAPPDATA%`, or in `%USERPROFILE%\AppData\Local` if
`LOCALAPPDATA` is empty or not set; or the folder you gave it with `--out`.
In the default folder, a data folder other than `~/.seira` has a
`data-<hash>` folder of its own; a folder given with `--out` is used as it is.
Delete only what you have checked is Sentinel's and you no longer need.

Files you saved from Seira are wherever you saved them; Downloads is the first
place it offers. These are your files too.

## What stays

- **Other tools' folders.** `~/.claude`, `~/.codex`, `~/.gemini` and `~/.grok`
  belong to those command-line tools and their own sign-ins. Seira does not
  remove them; other apps may use them.
- **Your Seira Cloud account.** Deleting the folders above removes only this
  computer's copy. Your account and your bots, chats and files on Seira Cloud
  stay. To
  remove this computer from your account, remove it on your Plan page. To have
  the account itself deleted, email the address in the
  [privacy policy](https://seira.bot/privacy).
- **Folders you gave a bot.** A bot that worked in a folder of yours leaves that
  folder where it is.

## A server

Uninstalling a server keeps its data. To remove the data too, stop the server
first, then delete only what belongs to that install. If an update is running,
let it finish first, because an update can start the server again.

The update runner's units have the same names for any install on the server,
so first check whose they are: `systemctl cat seira-update.service` shows
`SEIRA_INSTALL_DIR=` with the install folder for Docker, or
`SEIRA_SERVICE_UNIT=` with the service's name (`seira` by default) for Node.
If it finds no files, or names another install, leave the runner alone and skip
these steps. If it names this install, take the runner away before you stop the
server, in this order:

1. Run `sudo systemctl stop seira-update.path`, so no new update can start,
   and check that `systemctl is-active seira-update.path` says `inactive`.
2. Wait until `systemctl is-active seira-update.service` says `inactive` or
   `failed` and `systemctl list-jobs` lists no `seira-update` job: an update
   that had already started or was waiting to start is then over.
3. Remove the runner: `sudo ./update-runner.sh --remove` in the install or
   Compose folder, or `sudo seira-service-update --remove` for the Node
   service.
4. Check that `systemctl is-active seira-update.path seira-update.service`
   prints only `inactive` or `failed`, and that
   `systemctl cat seira-update.path seira-update.service` finds no files for
   them. An error such as `Failed to connect to bus` means the check did not
   reach systemd; fix that before you go on.

### One-command install with Docker

1. If the update runner is this install's, take it away first, in the order
   above, with `sudo /opt/seira/update-runner.sh --remove` (or the one in
   your own folder) as step 3: `--uninstall` stops the server before it tries
   to remove the runner, and goes on if that fails.
2. Run the install command again with `--uninstall`, and with the same `--dir`
   or `SEIRA_INSTALL_DIR` you installed with, if any. It stops the server and
   prints where the data is.
3. Once it says Seira is stopped, delete the install folder: `/opt/seira` by
   default, with the data in `/opt/seira/data`. If you chose another folder,
   delete it whole only once you have checked it holds nothing but this
   install; otherwise delete only what the installer put there (`data`,
   `.env`, the compose and Caddy files, `box`, `caddy`, `update.sh` and
   `update-runner.sh`).
4. The installer also says what it left: the sandbox's two profiles under
   `/etc`, and whether the server is still connected to Seira. To disconnect
   it, run the uninstall command Seira shows for the connector.

See [Deploy on a VPS](deploy-vps.md#quick-start-one-command-on-your-own-domain).

### Docker Compose by hand

From the folder you started it in (`seira/deploy` in
[Path B](deploy-vps.md#path-b-your-own-domain-with-docker)), with the same
project name and options. If the update runner is this install's, take it
away first, as above; its `--remove` also deletes the override file it added.

- `docker compose down` stops the server and keeps its data.
- `docker compose down --volumes` also deletes the volumes this project
  made: the data (`deploy_data` by default) and Caddy's certificates. It leaves
  data you mounted from a folder on the host or from an external volume. If
  that folder or volume is shared, delete only this install's Seira data in it;
  delete it whole only once you have checked it holds nothing else.

### Podman

The installer removes the service even if it did not stop, so do these in
order, as the user who installed it:

1. Run the installer with `--uninstall`. It removes the service and prints
   where the data stays and the `podman unshare rm -rf …` command that
   deletes it.
2. Check that `systemctl --user is-active seira` prints `inactive` or
   `failed`, that `systemctl --user cat seira` finds no files for it, and
   that `podman ps` runs without an error and lists no `seira` container.
   If any of them still shows Seira, run `systemctl --user stop seira`,
   `systemctl --user daemon-reload` and `podman stop seira`, then check
   again.
3. Look at what the folder holds. If it holds only this install, run the
   printed command, which deletes the whole folder. If you chose a folder with
   `--dir` that holds anything else, do not run it: delete only the files you
   have checked are this install's.

By default the folder is
`$XDG_DATA_HOME/seira`, or `~/.local/share/seira` if `XDG_DATA_HOME` is not
set, unless you gave `--dir`. Its update copies are that user's volumes; see
[Copies an update kept](#copies-an-update-kept). See also
[Podman (rootless, as a service)](self-hosting.md#podman-rootless-as-a-service).

### Node, as a service

The service is a systemd unit on Linux and a launchd agent on macOS.

On Linux:

1. Find the service's unit: `systemctl cat seira.service`, or
   `systemctl cat NAME.service` for a service with another name. Its first
   line is the unit's file; look in it for `--data-dir` or `SEIRA_DATA_DIR`.
   Without them, the data is in `~/.seira` of the user the service runs as.
2. If the update runner is this service's, take it away first, as above.
3. If the unit's file is `/etc/systemd/system/seira.service`, run
   `seira service uninstall` (`npx @seira-bot/seira service uninstall` if you
   set the service up with `npx`) and then the commands it prints, which stop
   and remove the service. For any other unit, even a `seira.service` in
   another folder, run `sudo systemctl disable --now NAME.service`, check
   that `systemctl is-active NAME.service` prints `inactive` or `failed`,
   delete the unit's file once you have checked it is this install's, and run
   `sudo systemctl daemon-reload`.

On macOS, as the user who set it up:

1. Look in `~/Library/LaunchAgents/com.seira.serve.plist` for `--data-dir` or
   `SEIRA_DATA_DIR`. Without them, the data is in `~/.seira`.
2. Run `seira service uninstall` (`npx @seira-bot/seira service uninstall` if
   you set the service up with `npx`) and then the commands it prints, which
   stop the agent and remove its file.

Then, on either:

1. Once the service is stopped and removed, delete the data folder. If the
   service named a folder of your own, delete it whole only once you have
   checked it holds nothing but Seira's data.
2. If you installed the CLI globally with npm, run
   `npm uninstall -g @seira-bot/seira` as the user who installed it. If you
   installed it with `--prefix`, pass the same option and path when you
   uninstall. For the VPS setup, run
   `npm uninstall -g --prefix "$HOME/.local" @seira-bot/seira` from the
   `seira` account. A service set up with `npx` runs a copy kept in the data
   folder's `app` folder, so step 1 removes it too.

The update runner's copies of the data stay, as
`seira-data-….tar.gz` archives in `/var/backups/seira-update`, or in
`SEIRA_UPDATE_BACKUP_DIR` if you set it. Delete only archives you have checked
belong to this install; see
[Deploy on a VPS](deploy-vps.md#paths-a-and-c-npm-with-the-service-above-one-command-with-a-way-back).

### Copies an update kept

`update.sh` keeps copies of the data as volumes, and removing the server
leaves them. Run these as the user that ran the server (with `sudo` if Docker
needs it); for Podman, write `podman` in place of `docker`:

```sh
docker volume ls --filter label=com.seira.role=update-backup
docker volume inspect --format '{{ index .Labels "com.seira.data" }}' <name>
docker volume rm <name>
```

Delete a copy only if its `com.seira.data` label names this install's data:
its folder on the host, or its volume name for Compose. Copies made before the
rename carry other labels; see [Left by earlier versions](#left-by-earlier-versions).

## Left by earlier versions

Earlier versions used another name. Seira renames their folders on its first start where it can, and copies the old settings folder without deleting it. Delete any of these that remain and belong to Seira: `~/.openmausbot` and folders that start with `~/.openmausbot-`, `~/.mausbot-meet`, the settings folder `openmausbot` next to `Seira` (`%APPDATA%\openmausbot`, `~/Library/Application Support/openmausbot`, `~/.config/openmausbot`), `openmausbot.desktop` next to `seira.desktop` in the autostart folder on Linux, and a keychain or keyring item such as `openmausbot Safe Storage`. A computer that already had `Documents/MausBot` keeps using it in place of `Documents/Seira`: those are your files, as above. On a server, copies an update made before the rename carry the labels `com.mausbot.role=update-backup` and `com.mausbot.data`.
