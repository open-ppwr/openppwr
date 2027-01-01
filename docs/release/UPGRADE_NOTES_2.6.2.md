# Upgrade notes - 2.6.2

- The path is 2.6.1 to 2.6.2; from an earlier release read the upgrade notes of the releases between. No migration, no new password or service.
- Visit counting stays off unless you set `OPENPPWR_WEB_ANALYTICS_SITE_ID` in the environment file.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Steps

```sh
cd openppwr-2.6.2
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```
