# Upgrade notes - 2.3.0

For an operator of a self-hosted deployment. Read `RELEASE_NOTES_2.3.0.md` first.

## The short version

- The path is 2.1.0 to 2.3.0. From 2.0.0 or 1.4.0 read the upgrade notes of the releases between as well.
- The database moves from `129` to `134` (migrations 130 to 134). No existing data is rewritten. No new password, no new service.
- 2.2.0 was not published. An installation built from its source has the schema of 2.1.0 (`129`) and `upgrade-check` reports it as `2.1.0`.
- Tell whoever verifies your dossiers that a review with operator records needs the verifier of 2.3.0 or later.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took. Entries and reviews made after the upgrade are not in that backup.

## From 2.1.0: check these before the upgrade

These changes were prepared as 2.2.0, which was not published; they reach a published release with 2.3.0.

### 1. Browser origins (`OPENPPWR_CORS_ALLOWED_ORIGINS`)

Until 2.1.0 an installation without this setting answered the hostnames of this project (`https://openppwr.eu` and its `app`, `demo`,
`docs`, `api`, `status` and `community` subdomains). From 2.3.0 no origin is built in.

You need to do nothing when your front end is the shipped `web` service and the proxy in front of it passes the `Host` header unchanged and
sends `X-Forwarded-Proto: https`: those requests are same-origin.

Set the variable in `openppwr.env` when one of these holds:

- another front end, on another origin, calls the API from a browser;
- the proxy in front of `web` changes the `Host` header, or does not send `X-Forwarded-Proto` while the browser uses HTTPS. The sign-in then answers 403 `origin_not_allowed`;
- your installation serves the hostnames of the list above and you want the answers of 2.1.0 pinned, whatever the proxy does. For openppwr.eu:

```text
OPENPPWR_CORS_ALLOWED_ORIGINS=https://openppwr.eu,https://app.openppwr.eu,https://demo.openppwr.eu,https://docs.openppwr.eu,https://api.openppwr.eu,https://status.openppwr.eu,https://community.openppwr.eu
```

The Compose file of 2.1.0 already passes the variable to the API, so it can be set before the upgrade.

### 2. Readiness through the web port (`OPENPPWR_WEB_PUBLIC_READINESS`)

If a load balancer, a monitor or a script asks `/health/ready` through the web port, it gets 404. Point it at `/health/live`, or add
`OPENPPWR_WEB_PUBLIC_READINESS=true` to `openppwr.env`. With `true` the route is public again: restrict it at your proxy.

### 3. TLS written by hand

If you wrote TLS settings into `docker-compose.yml`, `upgrade` refuses (exit code 99). Run `openppwr-installer tls-adopt` from the tree of 2.3.0 first
(`deploy/community/docker-compose.internal-tls.yml`).

## Steps

Work from the release tree of 2.3.0, not from the installed copy of the installer.

```sh
cd openppwr-2.3.0
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```

## After the upgrade

1. `GET /v2/version` reports `2.3.0` and migration level `134`.
2. `GET /v2/audit/verify` passes.
3. Every service is healthy (`openppwr-installer status`).
4. Sign in through the browser: this shows that the origin setting fits your proxy.
5. With the internal TLS overlay: the nginx pin of the overlay on your host does not change by itself (`deploy/community/docker-compose.internal-tls.yml`).
6. Reviews and dossiers made before the upgrade stay as they are. Freeze a new review when a dossier is to hold the operator records.
7. A demonstration installation that exists already gets the new register examples only when you run the script (`docs/demo/DEMO_RESET.md`).
