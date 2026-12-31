# Portal Monitor

A task manager and monitor for your Windows PC. See what is running, end what is playing up, watch usage
and temperatures, look back at what happened when it lagged, and test the PC's hardware.

**Download:** [PortalMonitorSetup.exe](https://github.com/Unknown-Guest/Portal-Monitor/releases/latest/download/PortalMonitorSetup.exe)

## What it installs

- The app, under Program Files.
- A service, **Portal Monitor Sensors**, which only reads: usage, temperatures, fan speeds, and Windows'
  own event traces for disk, network and frames per second. It accepts no commands.

CPU temperature, CPU power and motherboard fan speeds also need the [PawnIO](https://pawnio.eu) driver,
which Portal Monitor does not include. **Settings, PawnIO driver, Install** downloads its author's own signed
installer from GitHub, checks it is exactly the expected file, and runs it. Uninstalling Portal Monitor leaves
PawnIO in place; remove it from Windows' list of installed apps.

The overlay is an ordinary window kept on top. Nothing is ever injected into or hooked into a game, so it
does not show over exclusive fullscreen. Frames per second are counted for DirectX games only.

History stays on the PC. The only downloads are app updates from this repository, and PawnIO if you ask for it.

## Testing the hardware

The **PC health** tab runs a quick check, a full check, or one component at a time. A result is Pass only when the
whole of that test ran; anything partly tested says Not tested. Drives are only ever read. Load tests stop at
95 °C (processor) or 90 °C (graphics card), or lower if set in Settings, and when Stop is pressed or the app closes.

The tests run in a second copy of the helper, which asks for admin only for drives, the file system and crash
dumps. It takes a few fixed commands and nothing else.

## Testing from a USB stick

For a PC that will not start. **PC health > USB stick** downloads the USB system, checks its fingerprint and writes it
to a USB drive of 4 GB or more, erasing it. Start the other PC from the stick with its boot menu key. It opens
the same PC health page, only ever reads that PC's drives, and saves its report to the stick. **USB reports** opens
those reports on a working PC.

**Overnight check** runs the full check, then restarts into its own memory test (built on the free, open-source Memtest86+), which saves its report to the stick after
each pass and restarts after four. If the PC then starts Windows, start from the stick again to see the result.
The **Problem** buttons run only the tests that bear on that kind of trouble.

A part is **Suspected** when there are signs of a fault but no proof: a hardware error logged during a test, or a
drive that has had to move sectors aside. The stick joins no network. It switches a wired port on with addresses
and ARP off to see a cable, and only listens for Wi-Fi.

It needs a 64-bit UEFI PC. It starts with Secure Boot on; the overnight memory test needs Secure Boot off.

## If Task Manager will not open

This can only happen if "Open with Ctrl+Shift+Esc" was on and the app's folder was deleted by hand. Run
this in PowerShell as administrator:

    Remove-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe' -Name Debugger

## Development

    npm ci
    npm test
    npm start

Every push to `main` is tested, built into an installer on Windows and published as a release.
Changes to the USB system also build its image, boot it in a virtual PC with Secure Boot on, and publish it as
a separate `usb-` release, which the app downloads from.
