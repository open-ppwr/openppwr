# Upgrade notes - 2.6.0

- The path is 2.5.2 to 2.6.0; from an earlier release read the upgrade notes of the releases between. The database moves to `137`. No new password or service.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Before the upgrade

Tell whoever verifies your dossiers that reviews frozen after the upgrade need the verifier of 2.6.0 or later. Do not request a review while the
upgrade runs: the verifier of the earlier release can take it during the migration, the database refuses it, and it has to be requested again.

## Steps

```sh
cd openppwr-2.6.0
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```
