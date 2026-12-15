#!/usr/bin/env bash
# DESTRUCTIVE: erase a USB pendrive and prepare it as the Cove backup disk.
# Run as root:  sudo ./scripts/setup-backup-drive.sh [--yes] [/dev/sdX]
# It wipes the whole device, creates an ext4 partition labeled COVE_BACKUP, then
# configures udisks to mount it under /run/media for the login user.
# Private files on it are NOT encrypted.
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
mkdir -p "$MOUNT"  # use-udisks-backup removes any legacy /mnt mount
"$APP_DIR/scripts/use-udisks-backup.sh"
MNT="$(findmnt -rn -S "UUID=$UUID" -o TARGET | head -1)"
[ -n "$MNT" ] || { echo "Drive was formatted but could not be mounted by udisks." >&2; exit 1; }

echo "Formatted $PART (UUID $UUID), mounted at $MNT."
echo "Backup destination: $MNT/Cove"
echo "Next: as $TARGET_USER copy old backups and run a fresh one:"
echo "  rsync -aH /home/$TARGET_USER/Backups/Cove/ $MNT/Cove/"
echo "  BACKUP_DEST=$MNT/Cove BACKUP_REQUIRE_MOUNT=1 BACKUP_MOUNT=$MNT $APP_DIR/scripts/backup.sh"
