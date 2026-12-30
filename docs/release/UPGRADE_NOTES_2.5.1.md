# Upgrade notes - 2.5.1

- The path is 2.5.0 to 2.5.1; no migration, no new password, service or setting. From an earlier release read the upgrade notes of the releases between.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Steps

```sh
cd openppwr-2.5.1
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```
