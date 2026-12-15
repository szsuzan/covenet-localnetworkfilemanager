#!/usr/bin/env bash
# DESTRUCTIVE: erase a USB pendrive and prepare it as the Cove backup disk.
# Run as root:  sudo ./scripts/setup-backup-drive.sh [--yes] [/dev/sdX]
# It wipes the whole device, creates an ext4 partition labeled COVE_BACKUP,
# mounts it at /mnt/cove-backup (fstab nofail), and points the user backup unit
# there. Private files on it are NOT encrypted.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOUNT="/mnt/cove-backup"
AUTO=0
DEV=""
for arg in "$@"; do
  case "$arg" in
    --yes) AUTO=1 ;;
    --help|-h) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    /dev/*) DEV="$arg" ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo: sudo $0" >&2; exit 1; }
DEV="${DEV:-/dev/sda}"
[ -b "$DEV" ] || { echo "$DEV is not a block device" >&2; exit 1; }

TRAN="$(lsblk -ndo TRAN "$DEV" | head -1 | tr -d ' ')"
MODEL="$(lsblk -ndo MODEL "$DEV" | head -1 | xargs)"
SIZE="$(lsblk -bdno SIZE "$DEV" | head -1)"
[ "$TRAN" = "usb" ] || { echo "Refusing: $DEV is not a USB device (TRAN=$TRAN)" >&2; exit 1; }
ROOT_SRC="$(findmnt -no SOURCE / | sed 's/\[.*\]//')"
case "$DEV" in
  /dev/sd*|/dev/mmcblk*) [ "$(lsblk -ndo TYPE "$DEV")" = "disk" ] || { echo "Not a whole disk" >&2; exit 1; } ;;
esac
for p in /dev/mapper/* /dev/nvme*; do
  src="$(realpath "$p" 2>/dev/null || echo "$p")"
  [ "$src" = "$DEV" ] && { echo "Refusing to erase a system disk" >&2; exit 1; }
done
echo "Device: $DEV  |  $MODEL  |  $((SIZE/1024/1024/1024)) GB  |  transport=$TRAN"
if [ "$AUTO" != "1" ]; then
  echo "This ERASES ALL DATA on $DEV (including any installer ISO)."
  read -r -p "Type ERASE to continue: " answer
  [ "$answer" = "ERASE" ] || { echo "Cancelled."; exit 0; }
fi

TARGET_USER="${SUDO_USER:-sz}"
TARGET_GROUP="$(id -gn "$TARGET_USER")"

for part in $(lsblk -nrpo NAME "$DEV" | tail -n +2); do
  umount "$part" 2>/dev/null || true
done
wipefs -a "$DEV" >/dev/null
parted -s "$DEV" mklabel gpt mkpart primary ext4 1MiB 100%
partprobe "$DEV" 2>/dev/null || true
udevadm settle 2>/dev/null || true
PART="$(lsblk -nrpo NAME "$DEV" | tail -n 1)"
[ -b "$PART" ] || { echo "Partition was not created" >&2; exit 1; }
mkfs.ext4 -q -F -L COVE_BACKUP -m 0 "$PART"
UUID="$(blkid -s UUID -o value "$PART")"
mkdir -p "$MOUNT"
if mountpoint -q "$MOUNT"; then umount "$MOUNT"; fi
mount UUID="$UUID" "$MOUNT"
chown "$TARGET_USER:$TARGET_GROUP" "$MOUNT"
chmod 700 "$MOUNT"

FSTAB="/etc/fstab"
TMP="$(mktemp)"
grep -v "/mnt/cove-backup" "$FSTAB" | grep -v "$UUID" > "$TMP" || true
echo "UUID=$UUID  $MOUNT  ext4  defaults,nofail,noatime,x-systemd.device-timeout=10  0  2" >> "$TMP"
install -m 644 "$TMP" "$FSTAB"
rm -f "$TMP"
systemctl daemon-reload

UNIT_DIR="/home/$TARGET_USER/.config/systemd/user"
UNIT="$UNIT_DIR/fileshare-backup.service"
if [ -f "$UNIT" ]; then
  sed -i "s|^Environment=BACKUP_DEST=.*|Environment=BACKUP_DEST=$MOUNT/Cove|" "$UNIT"
  sed -i '/^ConditionPathIsMountPoint=/d' "$UNIT"
  grep -q '^ConditionPathIsMountPoint=' "$UNIT" || sed -i "/^\[Unit\]/a ConditionPathIsMountPoint=$MOUNT" "$UNIT"
  grep -q '^Environment=BACKUP_REQUIRE_MOUNT=' "$UNIT" || sed -i "/^\[Service\]/a Environment=BACKUP_REQUIRE_MOUNT=1\nEnvironment=BACKUP_MOUNT=$MOUNT" "$UNIT"
  chown -R "$TARGET_USER:$TARGET_GROUP" "$UNIT" 2>/dev/null || true
fi
HEALTH="$UNIT_DIR/fileshare-health.service"
if [ -f "$HEALTH" ]; then
  grep -q '^Environment=COVE_BACKUP_STAMP=' "$HEALTH" || sed -i "/^\[Service\]/a Environment=COVE_BACKUP_STAMP=$MOUNT/Cove/last-backup.txt" "$HEALTH"
  chown -R "$TARGET_USER:$TARGET_GROUP" "$HEALTH" 2>/dev/null || true
fi
UID_NUM="$(id -u "$TARGET_USER")"
runuser -u "$TARGET_USER" -- env XDG_RUNTIME_DIR="/run/user/$UID_NUM" systemctl --user daemon-reload 2>/dev/null || true

echo "Formatted $PART (UUID $UUID), mounted at $MOUNT."
echo "Next: as $TARGET_USER copy old backups and run a fresh one:"
echo "  rsync -aH /home/$TARGET_USER/Backups/Cove/ $MOUNT/Cove/"
echo "  BACKUP_DEST=$MOUNT/Cove BACKUP_REQUIRE_MOUNT=1 BACKUP_MOUNT=$MOUNT $APP_DIR/scripts/backup.sh"
