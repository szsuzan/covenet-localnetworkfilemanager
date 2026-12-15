#!/usr/bin/env bash
# Switch the Cove backup drive from systemd/fstab automount to normal
# udisks/desktop automount (e.g. /run/media/USER/COVE_BACKUP).
# Non-destructive; run as root:  sudo ./scripts/use-udisks-backup.sh
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo: sudo $0" >&2; exit 1; }
TARGET_USER="${SUDO_USER:-sz}"
TARGET_GROUP="$(id -gn "$TARGET_USER")"
UID_NUM="$(id -u "$TARGET_USER")"
DEV="$(blkid -L COVE_BACKUP -o device || true)"
[ -n "$DEV" ] || { echo "Cannot find the COVE_BACKUP filesystem" >&2; exit 1; }
UUID="$(blkid -s UUID -o value "$DEV")"

# Stop the systemd automount/fstab mount and remove the fstab entry.
systemctl stop 'mnt-cove\x2dbackup.automount' 2>/dev/null || true
if mountpoint -q /mnt/cove-backup; then
  umount /mnt/cove-backup || {
    echo "Could not unmount /mnt/cove-backup. Close any file manager or shell using it, then retry." >&2
    exit 1
  }
fi
TMP="$(mktemp)"
grep -v '/mnt/cove-backup' /etc/fstab | grep -v "$UUID" > "$TMP" || true
install -m 644 "$TMP" /etc/fstab
rm -f "$TMP"
systemctl daemon-reload
rmdir /mnt/cove-backup 2>/dev/null || true

# Let the active desktop session mount it through udisks.
runuser -u "$TARGET_USER" -- env XDG_RUNTIME_DIR="/run/user/$UID_NUM" \
  udisksctl mount -b "/dev/disk/by-label/COVE_BACKUP" >/tmp/cove-udisks-mount.log 2>&1 || true
for _ in $(seq 1 20); do
  MNT="$(findmnt -rn -S "UUID=$UUID" -o TARGET | head -1 || true)"
  [ -n "$MNT" ] && break
  sleep 0.25
done
[ -n "${MNT:-}" ] || {
  echo "udisks did not mount the drive. Unplug/replug it, then run this again." >&2
  cat /tmp/cove-udisks-mount.log >&2 || true
  exit 1
}
chown "$TARGET_USER:$TARGET_GROUP" "$MNT"
chmod 700 "$MNT"
mkdir -p "$MNT/Cove"
chown "$TARGET_USER:$TARGET_GROUP" "$MNT/Cove"
chmod 700 "$MNT/Cove"
if [ -d "$MNT/lost+found" ]; then
  chown "$TARGET_USER:$TARGET_GROUP" "$MNT/lost+found"
  chmod 700 "$MNT/lost+found"
fi

# ext4 is deliberately UDISKS_AUTO=0 in udev, so the desktop will not mount it.
# A tiny user timer makes udisks mount it shortly after login/replug.
UDISKSCTL="$(command -v udisksctl || echo /usr/bin/udisksctl)"
USER_UNIT_DIR="/home/$TARGET_USER/.config/systemd/user"
mkdir -p "$USER_UNIT_DIR"
cat > "$USER_UNIT_DIR/cove-backup-mount.service" <<EOF
[Unit]
Description=Mount the Cove backup USB through udisks

[Service]
Type=oneshot
ExecStart=-/bin/sh -c 'test -e /dev/disk/by-label/COVE_BACKUP && exec $UDISKSCTL mount -b /dev/disk/by-label/COVE_BACKUP'
EOF
cat > "$USER_UNIT_DIR/cove-backup-mount.timer" <<'EOF'
[Unit]
Description=Keep the Cove backup USB mounted

[Timer]
OnBootSec=15s
OnUnitInactiveSec=30s

[Install]
WantedBy=timers.target
EOF
chown -R "$TARGET_USER:$TARGET_GROUP" "$USER_UNIT_DIR/cove-backup-mount."*

UNIT="/home/$TARGET_USER/.config/systemd/user/fileshare-backup.service"
if [ -f "$UNIT" ]; then
  sed -i "s|^Environment=BACKUP_DEST=.*|Environment=BACKUP_DEST=$MNT/Cove|" "$UNIT"
  sed -i "s|^Environment=BACKUP_MOUNT=.*|Environment=BACKUP_MOUNT=$MNT|" "$UNIT"
  sed -i '/^ConditionPathIsMountPoint=/d' "$UNIT"
  chown "$TARGET_USER:$TARGET_GROUP" "$UNIT" 2>/dev/null || true
fi
HEALTH="/home/$TARGET_USER/.config/systemd/user/fileshare-health.service"
if [ -f "$HEALTH" ]; then
  sed -i "s|^Environment=COVE_BACKUP_STAMP=.*|Environment=COVE_BACKUP_STAMP=$MNT/Cove/last-backup.txt|" "$HEALTH"
  chown "$TARGET_USER:$TARGET_GROUP" "$HEALTH" 2>/dev/null || true
fi
runuser -u "$TARGET_USER" -- env XDG_RUNTIME_DIR="/run/user/$UID_NUM" systemctl --user daemon-reload 2>/dev/null || true
runuser -u "$TARGET_USER" -- env XDG_RUNTIME_DIR="/run/user/$UID_NUM" systemctl --user enable --now cove-backup-mount.timer 2>/dev/null || true

echo "UdIsks mount: $MNT"
echo "Backup destination: $MNT/Cove"
echo "Unplug/replug the drive to verify the desktop mounts it automatically."
