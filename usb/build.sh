#!/bin/bash
# Builds the USB system inside a Debian container: a folder of files that goes on a FAT32 stick.
# Also collects the source of every Debian package in it, which their licences ask to be offered.
# Expects the Linux copy of the app in dist/linux-unpacked. Leaves everything in dist/usb.
set -euo pipefail
src=/src
out=$src/dist/usb
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq live-build gcc libc6-dev xorriso mtools dosfstools zip dpkg-dev >/dev/null

mkdir -p /build "$out" && cd /build
lb config --distribution trixie --archive-areas "main non-free-firmware" \
  --binary-images iso-hybrid --bootloaders grub-efi --uefi-secure-boot enable --debian-installer none \
  --apt-recommends false --firmware-binary false --firmware-chroot false --memtest none

cat > config/package-lists/portal.list.chroot <<'LIST'
live-boot
systemd-sysv
xserver-xorg
xserver-xorg-video-all
xinit
x11-xserver-utils
fonts-dejavu-core
libgtk-3-0t64
libnss3
libasound2t64
libgbm1
libxss1
libxtst6
alsa-utils
mesa-vulkan-drivers
smartmontools
dmidecode
pciutils
memtest86+
shim-signed
grub-efi-amd64-signed
firmware-linux-free
firmware-misc-nonfree
firmware-amd-graphics
firmware-intel-graphics
firmware-nvidia-graphics
LIST

app=config/includes.chroot/opt/portal-monitor
mkdir -p "$app" config/includes.chroot/etc/systemd/system config/hooks/normal
cp -a "$src"/dist/linux-unpacked/. "$app"/
gcc -O2 -pthread -o "$app"/resources/pmtest "$src"/usb/pmtest.c
cp "$src"/usb/start.sh "$app"/start.sh
chmod 755 "$app"/start.sh "$app"/portal-monitor "$app"/resources/pmtest
cp "$src"/usb/portal-monitor.service config/includes.chroot/etc/systemd/system/
cat > config/hooks/normal/0500-portal.hook.chroot <<'HOOK'
#!/bin/sh
set -e
systemctl enable portal-monitor.service
# Nothing else gets the screen, and nothing needs a network or a swap file.
systemctl mask getty@tty1.service systemd-networkd.service swap.target
HOOK
chmod 755 config/hooks/normal/0500-portal.hook.chroot

lb build > "$out"/build.log 2>&1 || { tail -60 "$out"/build.log; exit 1; }

tree=$out/tree
rm -rf "$tree" && mkdir -p "$tree"
xorriso -osirrox on -indev ./*.hybrid.iso -extract / "$tree" >/dev/null 2>&1
chmod -R u+w "$tree"
# The signed boot loader lives in a little disk image on the ISO; on a stick it is just files.
mcopy -s -n -i "$tree"/boot/grub/efi.img ::/EFI "$tree"/
cp "$tree"/live/vmlinuz* /tmp/vmlinuz
cp "$tree"/live/initrd* /tmp/initrd.img
rm -rf "$tree"/live/vmlinuz* "$tree"/live/initrd* "$tree"/isolinux "$tree"/boot/grub/efi.img "$tree"/md5sum.txt "$tree"/sha256sum.txt
cp /tmp/vmlinuz "$tree"/live/vmlinuz
cp /tmp/initrd.img "$tree"/live/initrd.img
cp chroot/boot/memtest86+x64.efi "$tree"/live/memtest.efi
cp "$src"/usb/grub.cfg "$tree"/boot/grub/grub.cfg
find "$tree" -type l -delete
find "$tree" -type f | sed "s|$tree/||" | sort

(cd "$tree" && zip -q -r "$out"/PortalMonitorUSB.zip .)
(cd "$out" && sha256sum PortalMonitorUSB.zip > PortalMonitorUSB.zip.sha256)
ls -l "$out"

# ---------- source code ----------
chroot chroot dpkg-query -W -f='${source:Package}=${source:Version}\n' | sort -u > "$out"/USB-SOURCES.txt
sed 's/^Types: deb$/Types: deb deb-src/' -i /etc/apt/sources.list.d/debian.sources
printf 'Types: deb-src\nURIs: http://deb.debian.org/debian http://deb.debian.org/debian-security\nSuites: trixie trixie-updates\nComponents: main non-free-firmware\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n' > /etc/apt/sources.list.d/src.sources
printf 'Types: deb-src\nURIs: http://deb.debian.org/debian-security\nSuites: trixie-security\nComponents: main non-free-firmware\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n' > /etc/apt/sources.list.d/security-src.sources
apt-get update -qq || true
mkdir -p /sources && cd /sources
missing=0
while read -r one; do
  apt-get source --download-only -qq "$one" >/dev/null 2>&1 || { echo "No source for $one"; missing=$((missing + 1)); }
done < "$out"/USB-SOURCES.txt
[ "$missing" = 0 ] || { echo "$missing sources missing"; exit 1; }
tar -cf - . | split -b 1900m - "$out"/usb-sources.tar.part-
ls -l "$out"
