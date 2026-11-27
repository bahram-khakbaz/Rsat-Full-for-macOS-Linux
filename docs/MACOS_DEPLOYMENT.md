# macOS deployment

## Initial installation

Install Git and Docker Compose (Docker Desktop, Rancher Desktop or Colima). Clone the repository, run `./scripts/macos-bootstrap.sh`, and open http://localhost:8080. The bootstrap generates `.env` with private secrets and an administrator password, builds the services and binds the web interface to localhost. Keep the repository, `.env` and PostgreSQL volume.

Configure the direct domain connection in Settings as described in [Direct Mac connection](direct-mac.md). A reachable company network/VPN, company DNS and trusted LDAPS certificate are required. Optional Windows worker setup is described in [Windows Worker](WINDOWS_WORKER.md); do not manually copy worker secrets.

## Native one-click app

The native launcher requires macOS 13+, Xcode Command Line Tools, Docker CLI and the existing default Colima profile. Complete the initial Compose build using the Colima context before building the app; its startup helper never downloads or rebuilds images.

```bash
python3 scripts/build-macos-app.py
open .macos-build
```

Move the generated **RSAT.app** to Applications using Finder, open it, then choose **Options → Keep in Dock**. The builder embeds the local clone location into the generated app only. Rebuild the app if the repository moves. Generated apps, logs and local configuration are excluded from Git.

Version 1.3.0 includes native file/folder selection and a download save dialog for
the integrated SFTP client, plus standard Edit shortcuts. A healthy local panel
opens directly; the Docker/Colima startup helper is used when the health probe
fails. Updating containers alone does not update an older native launcher:
rebuild/reinstall RSAT.app to receive these native features. Existing database
volumes, encrypted credentials and the Docker profile are reused.

Version 1.4.0 adds **Console & Transfer**. The macOS app opens USB serial
devices available in `/dev/cu.*`. The tab uses the native file chooser for
XMODEM, XMODEM-1K, YMODEM and ZMODEM send/receive. Install Homebrew
`lrzsz` for those transfers. Serial access requires an administrator or
network account. Close any other terminal using the device before connecting.
Default settings are 9600 baud, 8 data bits, no parity, one stop bit, and no
flow control. To transfer files, use 8 data bits and disable software flow
control. Select a protocol supported by the remote device and start the
corresponding operation there. Receive one file at a time. Sender size is
limited to 64 MiB and reduced further at low baud rates. Some XMODEM
receivers retain the protocol's trailing block padding.

For serial terminals, RSAT highlights plain-text IOS prompts, echoed commands,
errors and warnings while keeping switch-provided ANSI colors. Multiline paste
is sent in small blocks paced for the selected baud rate, displays progress and
can be stopped. When RSAT recognizes an interactive prompt, it stops the rest
of the paste so the operator can respond. Review the device output before
saving. Consider file transfer for a complete configuration backup.

For upgrades, build the new web image and recreate only the `web` service,
then build and install the new macOS app. Keep the previous app and web
image for rollback. Both versions use the same Compose project and database.
Run `python3 macos/tests/test_serial_console.py` on a Mac with lrzsz to test
protocol transfers against a local peer. The test does not write to a switch.

Opening RSAT starts the existing Colima profile when necessary, starts the same Compose project without removing data, checks service health and loads the panel in a native window. Closing the window leaves the services running. After a Mac restart, open the app again. Startup errors offer Retry and a private log in `~/Library/Logs/RSAT/`. The app does not bypass panel login or start automatically at OS login. An expired session requires login again. Company network/VPN access is still needed for live management.

## Appearance

In **Settings → Appearance**, select **Classic** or **Matrix**. Your choice is
saved for your panel account on this device. Matrix includes window-wide code
rain and an optional intro. Turn off **Cinematic effects** to pause the rain.
The app follows the system reduced-motion preference. In Console & Transfer,
use **Show activity** to bring back the collapsed activity panels.

## Panel password

The local panel account is separate from the AD and SSH accounts. To change its password, edit `ADMIN_PASSWORD` in the private `.env` file and reopen RSAT to apply the environment, or run `docker --context colima compose up -d`. Keep **JWT_SECRET unchanged**: it protects saved domain and switch credentials. Do not commit `.env` or password files.

Back up PostgreSQL together with the protected environment file. For shared access, add HTTPS and organizational SSO before exposing the service beyond localhost.

## Colima port forwarding

If all containers are healthy but localhost port 8080 does not respond, inspect
the routes inside the Colima VM. A leftover Docker bridge can route the same
subnet through an inactive interface. Set `RSAT_DOCKER_SUBNET` in the private
`.env` to an unused subnet that does not overlap the networks you administer.
Stop and recreate this Compose project's containers and network with
`docker --context colima compose down` followed by
`docker --context colima compose up -d`. Leave the named PostgreSQL volume in
place by omitting the `--volumes` flag. Verify `http://localhost:8080/api/health`
after startup.

## Verification

`python3 macos/tests/test_launcher.py` checks cold/warm startup and error handling with stub commands, without stopping the real VM or changing infrastructure. Building the app verifies its native compilation and signature. These checks do not simulate a physical Mac power cycle.
