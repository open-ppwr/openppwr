# Upgrade notes - 2.6.1

- The path is 2.6.0 to 2.6.1; from an earlier release read the upgrade notes of the releases between. No migration, no new password or service.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Steps

```sh
cd openppwr-2.6.1
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```
