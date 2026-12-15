#!/usr/bin/env bash
# Make the Cove backup USB auto-mount on access and keep it writable by the
# login user. Run as root:  sudo ./scripts/make-backup-automount.sh
# Non-destructive: does not format or delete anything.
set -euo pipefail

MOUNT="/mnt/cove-backup"
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo: sudo $0" >&2; exit 1; }
TARGET_USER="${SUDO_USER:-sz}"
TARGET_GROUP="$(id -gn "$TARGET_USER")"

DEV="$(findmnt -no SOURCE "$MOUNT" 2>/dev/null || true)"
if [ -z "$DEV" ]; then
  DEV="$(blkid -L COVE_BACKUP || true)"
fi
[ -n "$DEV" ] || { echo "Cannot find the COVE_BACKUP filesystem" >&2; exit 1; }
UUID="$(blkid -s UUID -o value "$DEV")"
[ -n "$UUID" ] || { echo "No UUID for $DEV" >&2; exit 1; }

if mountpoint -q "$MOUNT"; then
  chown "$TARGET_USER:$TARGET_GROUP" "$MOUNT"
  umount "$MOUNT"
fi
mkdir -p "$MOUNT"
chown "$TARGET_USER:$TARGET_GROUP" "$MOUNT"
chmod 700 "$MOUNT"

FSTAB=/etc/fstab
TMP="$(mktemp)"
grep -v "/mnt/cove-backup" "$FSTAB" | grep -v "$UUID" > "$TMP" || true
echo "UUID=$UUID  $MOUNT  ext4  defaults,nofail,noatime,x-systemd.device-timeout=10,x-systemd.automount,x-systemd.idle-timeout=10min  0  2" >> "$TMP"
install -m 644 "$TMP" "$FSTAB"
rm -f "$TMP"
systemctl daemon-reload
AUTO="$(systemd-escape -p --suffix=automount "$MOUNT")"
systemctl start "$AUTO"

UNIT="/home/$TARGET_USER/.config/systemd/user/fileshare-backup.service"
if [ -f "$UNIT" ]; then
  sed -i '/^ConditionPathIsMountPoint=/d' "$UNIT"
  chown "$TARGET_USER:$TARGET_GROUP" "$UNIT" 2>/dev/null || true
  UID_NUM="$(id -u "$TARGET_USER")"
  runuser -u "$TARGET_USER" -- env XDG_RUNTIME_DIR="/run/user/$UID_NUM" systemctl --user daemon-reload 2>/dev/null || true
fi

ls "$MOUNT" >/dev/null
mountpoint -q "$MOUNT" || { echo "Automount test failed" >&2; exit 1; }
echo "Auto-mount enabled for $MOUNT, owned by $TARGET_USER:$TARGET_GROUP."
echo "Test: sudo umount $MOUNT && ls $MOUNT"
