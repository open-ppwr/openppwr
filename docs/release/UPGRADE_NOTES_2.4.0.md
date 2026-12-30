# Upgrade notes - 2.4.0

For an operator of a self-hosted deployment. Read `RELEASE_NOTES_2.4.0.md` first.

## The short version

- The path is 2.3.0 to 2.4.0. From an earlier release read the upgrade notes of the releases between as well.
- The database moves from `134` to `135`. No existing data is rewritten. No new password, no new service, no new setting.
- Tell whoever verifies your dossiers that a review with operator records, frozen after the upgrade, needs the verifier of 2.4.0 or later.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took. Entries and reviews made after the upgrade are not in that backup.

## Steps

Work from the release tree of 2.4.0, not from the installed copy of the installer.

```sh
cd openppwr-2.4.0
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```

If you wrote TLS settings into `docker-compose.yml`, `upgrade` refuses (exit code 99). Run `openppwr-installer tls-adopt` from the tree of 2.4.0 first.

## After the upgrade

1. `GET /v2/version` reports `2.4.0` and migration level `135`.
2. `GET /v2/audit/verify` passes.
3. Every service is healthy (`openppwr-installer status`).
4. With the internal TLS overlay: the nginx pin of the overlay on your host does not change by itself (`deploy/community/docker-compose.internal-tls.yml`).
5. Reviews and dossiers made before the upgrade stay as they are. Freeze a new review when a dossier is to name the records.
