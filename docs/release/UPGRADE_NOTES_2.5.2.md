# Upgrade notes - 2.5.2

- The path is 2.5.1 to 2.5.2; no migration, no new password or setting. From an earlier release read the upgrade notes of the releases between.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Steps

```sh
cd openppwr-2.5.2
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```

## Only with the internal TLS overlay: stop the sidecars running as root

The upgrade leaves your overlay as it is.

1. Give the private keys to uid 101 (`3000101` when Docker remaps user ids by 3000000): `chown 101:101` on every `*.key` in your TLS directory.
2. In every file that defines the four sidecars add `user: "101:101"` and remove `cap_add`.
3. Recreate the four sidecars (`docker compose ... up -d --no-deps openppwr-api-tls openppwr-web-tls openppwr-clamd-tls openppwr-clamd-client`)
   and check that they are healthy.

To undo, restore the files and the key ownership together: a sidecar that runs as root without `cap_add`, or as 101 with keys of root, does
not start. A tool that writes your keys again must give them to uid 101.
