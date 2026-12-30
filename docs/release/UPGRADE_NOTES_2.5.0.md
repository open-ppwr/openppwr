# Upgrade notes - 2.5.0

- The path is 2.4.1 to 2.5.0; from 2.3.0 or 2.4.0 as well. From `134` or `135` the database moves to `136`. No new password, service or setting.
- A review about an operator, frozen after the upgrade, needs the verifier of 2.5.0 or later. Reviews made before stay as they are.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Steps

```sh
cd openppwr-2.5.0
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```
