#!/bin/bash
# Starts the built stick in a virtual PC with Secure Boot on, with a made-up Windows drive beside it,
# and checks what Portal Monitor found, that it never wrote to that drive, and that the memory test starts.
set -euo pipefail
tree=$PWD/dist/usb/tree
work=$PWD/dist/boot-test
rm -rf "$work" && mkdir -p "$work" && cd "$work"
ovmf=/usr/share/OVMF

make_stick() {   # image, extra grub line
  truncate -s 3G "$1"
  echo 'start=2048, type=c, bootable' | sfdisk -q "$1"
  mkfs.vfat -F 32 -n PORTALPC --offset 2048 "$1" $(( (3 * 1024 * 1024) - 1024 )) >/dev/null
  mcopy -s -i "$1"@@1M "$tree"/* "$tree"/.disk ::/
}

make_stick stick.img
sed -e 's/loglevel=3/loglevel=3 console=tty0 console=ttyS0/' -e 's/timeout=5/timeout=1/' "$tree"/boot/grub/grub.cfg > grub.cfg
mcopy -o -i stick.img@@1M grub.cfg ::/boot/grub/grub.cfg
echo test > pm-selftest && mcopy -i stick.img@@1M pm-selftest ::/

# A Windows drive with one blue screen dump on it: stop code 0x1A.
truncate -s 96M part.ntfs && mkfs.ntfs -q -F part.ntfs
mkdir -p mnt && sudo mount -o loop part.ntfs mnt
sudo mkdir -p mnt/Windows/Minidump
python3 -c 'import struct,sys; b=bytearray(8192); b[0:8]=b"PAGEDU64"; b[0x38:0x3c]=struct.pack("<I",0x1a); sys.stdout.buffer.write(b)' | sudo tee mnt/Windows/Minidump/123026-1.dmp >/dev/null
sudo umount mnt
truncate -s 100M windows.img && echo 'start=2048, type=7' | sfdisk -q windows.img
dd if=part.ntfs of=windows.img bs=1M seek=1 conv=notrunc status=none
before=$(sha256sum windows.img)

machine() {   # firmware code, firmware variables, stick, more arguments
  local code=$1 vars=$2 stick=$3; shift 3
  cp "$ovmf/$vars" vars.fd && chmod u+w vars.fd
  sudo qemu-system-x86_64 -enable-kvm -cpu host -smp 4 -m 4096 -machine q35,smm=on \
    -global driver=cfi.pflash01,property=secure,value=on \
    -drive if=pflash,format=raw,unit=0,file="$ovmf/$code",readonly=on -drive if=pflash,format=raw,unit=1,file=vars.fd \
    -device qemu-xhci -drive if=none,id=stick,format=raw,file="$stick" -device usb-storage,drive=stick,bootindex=0,removable=on \
    -drive if=none,id=win,format=raw,file=windows.img -device nvme,serial=PMTESTDRIVE,drive=win \
    -nic none -vga std -display none -no-reboot "$@"
}

echo '--- Secure Boot on ---'
timeout 900 bash -c "$(declare -f machine); ovmf=$ovmf; machine OVMF_CODE_4M.secboot.fd OVMF_VARS_4M.ms.fd stick.img -serial file:serial.log" || true
mcopy -s -i stick.img@@1M ::/reports . || true
grep -a PMTEST serial.log || { echo 'Portal Monitor never started'; tail -c 6000 serial.log; exit 1; }
python3 - <<'PY'
import json, re
log = open('serial.log', errors='replace').read()
got = lambda key: json.loads(re.search(r'PMTEST ' + key + r' (.*)', log).group(1).strip())
assert 'PMTEST finished' in log, 'the check did not finish'
parts, results, dumps, full = got('parts'), got('results'), got('dumps'), got('full')
assert parts['bios']['secureBoot'] is True, 'Secure Boot was not on'
assert parts['cpu'] and parts['drives'], 'parts were not read'
assert [d['code'] for d in dumps] == [26], 'the blue screen file was not read'
assert results['crashes']['status'] == 'fail' and 'MEMORY_MANAGEMENT' in results['crashes']['detail']
assert results['cpu']['status'] == 'none' and 'no wrong answers' in results['cpu']['detail'], results['cpu']
assert results['ram']['status'] == 'none' and 'No errors' in results['ram']['detail'], results['ram']
assert full['status'] == 'pass' and 'every block read' in full['detail'], full
assert parts['boardSerial'] is not None and results['crashes']['status'] == 'fail'
print('boot test passed')
PY
[ "$before" = "$(sha256sum windows.img)" ] || { echo 'The Windows drive was changed'; exit 1; }
echo 'The Windows drive is byte for byte as it was'
ls reports/*/ && cp reports/*/screen.png reports/*/report.html . 

echo '--- Secure Boot off: the overnight memory test ---'
# The request the app leaves for GRUB, then one pass instead of four: the memory test should save its
# report to the stick and restart by itself, which ends the virtual PC.
make_stick memtest.img
sed -e 's/timeout=5/timeout=1/' -e 's/pmpasses=4/pmpasses=1/' "$tree"/boot/grub/grub.cfg > grub.cfg
mcopy -o -i memtest.img@@1M grub.cfg ::/boot/grub/grub.cfg
node -e 'process.stdout.write(require(process.argv[1]).grubenv("memtest-night"))' "$OLDPWD"/src/core/overnight.js > grubenv
mcopy -o -i memtest.img@@1M grubenv ::/boot/grub/grubenv
mkfifo monitor
trap '' PIPE
timeout 1200 bash -c "$(declare -f machine); ovmf=$ovmf; machine OVMF_CODE_4M.fd OVMF_VARS_4M.fd memtest.img -m 256 -monitor stdio" <monitor >/dev/null &
running=$!
exec 3>monitor
sleep 100
echo 'screendump memtest.ppm' >&3 || true
wait $running || true
exec 3>&-
[ -f memtest.ppm ] && sudo chmod a+r memtest.ppm && python3 -c 'from PIL import Image; Image.open("memtest.ppm").save("memtest.png")'
mcopy -i memtest.img@@1M ::/PMMEM_01.TXT memtest.log || { echo 'The memory test saved no report'; exit 1; }
cat memtest.log
node -e 'const m=require(process.argv[1]); const r=m.parse(require("fs").readFileSync("memtest.log","latin1")); if(!r||r.passes<1||r.errors) throw new Error(JSON.stringify(r)); console.log("memory test report read:", m.judge(r).detail)' "$OLDPWD"/src/core/memtest.js
mcopy -i memtest.img@@1M ::/boot/grub/grubenv grubenv.after
grep -q 'memtest-night' grubenv.after && { echo 'GRUB did not clear the one-off choice'; exit 1; }
rm -f stick.img memtest.img windows.img part.ntfs vars.fd

# Small copies of the screens in the log, where they can be read without downloading anything.
for shot in screen memtest; do
  python3 -c 'import base64,io,sys; from PIL import Image; i=Image.open(sys.argv[1]).convert("RGB"); i.thumbnail((1000,700)); b=io.BytesIO(); i.save(b,"JPEG",quality=60); print("SHOT", sys.argv[2], base64.b64encode(b.getvalue()).decode())' "$shot.png" "$shot" || true
done
