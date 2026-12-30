# Upgrade notes - 2.4.1

For an operator of a self-hosted deployment. Read `RELEASE_NOTES_2.4.1.md` first.

## The short version

- The path is 2.3.0 or 2.4.0 to 2.4.1. From 2.3.0 the database moves from `134` to `135`; from 2.4.0 it stays at `135`.
- No new password, no new service, no new setting.
- From 2.3.0 also read `UPGRADE_NOTES_2.4.0.md`: a review with operator records frozen after the upgrade needs the verifier of 2.4.0 or later.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Steps

Work from the release tree of 2.4.1, not from the installed copy of the installer.

```sh
cd openppwr-2.4.1
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```

## After the upgrade

1. `GET /v2/version` reports `2.4.1` and migration level `135`.
2. `GET /v2/audit/verify` passes.
3. Every service is healthy (`openppwr-installer status`).
