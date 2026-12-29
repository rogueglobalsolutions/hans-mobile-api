# Nightly backup (VPS → encrypted Google Drive)

Every night at 03:00 Manila time, `hans-backup.timer` runs `hans-backup.sh` as root. It:

1. dumps `myapp_db` with `pg_dump -Fc` and checks the dump with `pg_restore --list`;
2. archives the API `.env`, the store `.env.production`, `/etc/nginx/conf.d` and the `hans-*` systemd units;
3. uploads both to `gcrypt:daily/<stamp>/` (kept 30 days; the server keeps 7 nights in `/var/backups/hans`);
4. mirrors `/srv/hans-mobile-api/uploads` and `/public` to `gcrypt:files/`; anything the mirror replaces or deletes is moved to `gcrypt:files-changed/<stamp>/` (kept 30 days);
5. emails `ALERT_TO` when a step fails, and once a week (Monday) when it works. It uses the API's SMTP settings.

`gcrypt:` is an rclone crypt remote over `gdrive:hans-backups`, in root's rclone config
(`/root/.config/rclone/rclone.conf`). File and folder names and contents are encrypted on Drive.
**The two crypt passwords are kept outside the server. Without them the backups cannot be read.**

Log: `/var/log/hans-backup.log`.

## Install or update on the server

From the PC, in this repo:

```bash
scp scripts/backup/hans-backup.sh scripts/backup/hans-backup.service scripts/backup/hans-backup.timer adieflores@162.222.203.144:~/
```

On the server:

```bash
sudo install -o root -g root -m 700 ~/hans-backup.sh /usr/local/sbin/hans-backup.sh
sudo install -o root -g root -m 644 ~/hans-backup.service ~/hans-backup.timer /etc/systemd/system/
sudo restorecon -v /usr/local/sbin/hans-backup.sh /etc/systemd/system/hans-backup.service /etc/systemd/system/hans-backup.timer
rm ~/hans-backup.sh ~/hans-backup.service ~/hans-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now hans-backup.timer
```

Check: `systemctl list-timers hans-backup.timer`, run now with `sudo systemctl start hans-backup.service`,
send a test alert with `sudo /usr/local/sbin/hans-backup.sh --test-email`.

## Restore

List what is on Drive:

```bash
sudo rclone lsf gcrypt:daily/
```

Database, into a scratch database first (never straight over `myapp_db`):

```bash
sudo rclone copy gcrypt:daily/<stamp>/myapp_db.dump /tmp/restore/
sudo -u postgres createdb hans_restore_test
sudo -u postgres pg_restore --no-owner -d hans_restore_test /tmp/restore/myapp_db.dump
```

Config files: `sudo rclone copy gcrypt:daily/<stamp>/config.tar.gz /tmp/restore/` then `tar -tzf` to list and `tar -xzf` to extract.

Uploads: `sudo rclone copy --links gcrypt:files/uploads /srv/hans-mobile-api/uploads` (and `public`; `--links` turns the saved `.rclonelink` files back into symlinks), then
`sudo chown -R ramoj745: /srv/hans-mobile-api/uploads /srv/hans-mobile-api/public`.

On a new server: install rclone, recreate the `gdrive` remote (same OAuth client, `drive.file` scope,
same Google account) and the `gcrypt` remote over `gdrive:hans-backups` with the **same two passwords**.
