# Vishn OS

This is the reproducible live-build definition for the founder's bootable Vishn environment.

## Build

The supported build is automated by GitHub Actions:

1. Open **Actions → Build Vishn OS ISO**.
2. Run the workflow on the `foundation/bootable-vishn-os` branch.
3. Download the `vishn-os-amd64-iso` artifact.
4. Write the ISO to a USB drive with a trusted imaging tool, or boot it in a VM.

The workflow builds a Debian live ISO with XFCE, NetworkManager, Chromium, Firefox ESR, developer utilities and a Vishn Founder Workspace launcher. The launcher opens the existing private founder web application at `https://vishn.pages.dev`.

## Important operating boundary

This is a bootable personal operating environment, not a new kernel or a fully offline copy of Vishn intelligence. Conversation, persistent memory, research execution and remote work require network access and the existing authenticated Cloudflare runtime. The founder enters the existing access token at the application login; no production credentials are embedded in the ISO.

The live session is ephemeral by default. Do not store irreplaceable research on the live desktop. Use the application's persistent remote records or an encrypted persistent storage device.

## Safety and installation

- Boot the ISO in live mode first.
- The ISO does not install to or overwrite Windows.
- Do not run an installer unless you intentionally choose to install Debian.
- The image contains no private keys, API tokens or founder credentials.
- The application remains protected by its existing authentication.

## Local build

On Debian with live-build installed:

```sh
sudo apt-get update
sudo apt-get install -y live-build
cd os
sudo lb config --distribution trixie --architectures amd64 --binary-images iso-hybrid --bootloaders "syslinux grub-efi" --debian-installer false --archive-areas "main contrib non-free-firmware"
sudo lb build
```

The resulting ISO is generated in the build directory. The Actions artifact is the preferred reproducible handover path.


Build definition revision: Debian live-build defaults select the BIOS and EFI bootloader pair for amd64 hybrid ISO output; the CI validates the El Torito boot catalogue before publishing the artifact.
