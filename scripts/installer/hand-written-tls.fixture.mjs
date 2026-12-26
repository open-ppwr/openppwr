// SPDX-License-Identifier: Apache-2.0
// Test fixture: the internal TLS of the release overlay written by hand into a release docker-compose.yml, with literal paths under the install root
// and one sidecar under a name of the host's own. This is the shape `upgrade` refuses and `tls-adopt` moves into the overlay.

const CA_MOUNT = './tls/ca.crt:/etc/ssl/internal-ca.crt:ro';
export const OWN_SIDECAR_NAME = 'clamd-terminator';
const client = ['PGSSLMODE: "require"', 'NODE_EXTRA_CA_CERTS: "/etc/ssl/internal-ca.crt"'];
const settings = {
  migrate: client,
  api: [...client, 'OPENPPWR_HOST: "127.0.0.1"'],
  worker: [...client, 'OPENPPWR_WORKER_HEALTH_HOST: "127.0.0.1"'],
  assessor: client,
  verifier: client,
  web: ['NODE_EXTRA_CA_CERTS: "/etc/ssl/internal-ca.crt"', 'OPENPPWR_API_ORIGIN: "https://api:3001"', 'OPENPPWR_WEB_HOST: "127.0.0.1"'],
  clamav: ['CLAMD_CONF_TCPAddr: "127.0.0.1"'],
};

function block(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`);
  if (start < 0) throw new Error(`service ${name} not found`);
  const rest = text.slice(start + 1);
  const next = /\n(?: {0,2}[a-z])/u.exec(rest);
  return [start + 1, next ? start + 1 + next.index + 1 : text.length];
}

export function handWrittenTls(compose, overlay) {
  let text = compose.replaceAll('\r\n', '\n');
  const source = overlay.replaceAll('\r\n', '\n');
  for (const [name, lines] of Object.entries(settings)) {
    const [from, to] = block(text, name);
    let service = text.slice(from, to);
    for (const line of lines) {
      const key = line.slice(0, line.indexOf(':'));
      service = service.replace(new RegExp(`\\n {6}${key}: .*`, 'u'), '');
      service = service.replace('\n    environment:\n', `\n    environment:\n      ${line}\n`);
    }
    if (name !== 'clamav') {
      service = service.includes('\n    volumes:\n')
        ? service.replace('\n    volumes:\n', `\n    volumes:\n      - ${CA_MOUNT}\n`)
        : service.replace('\n    environment:\n', `\n    volumes:\n      - ${CA_MOUNT}\n    environment:\n`);
    }
    if (name === 'web') service = service.replace(/\n {4}ports:\n(?: {6}.*\n)+/u, '\n    ports:\n      - "127.0.0.1:${OPENPPWR_WEB_TLS_PORT:-31124}:8443"\n');
    text = text.slice(0, from) + service + text.slice(to);
  }
  const sidecars = ['openppwr-api-tls', 'openppwr-web-tls', 'openppwr-clamd-tls', 'openppwr-clamd-client'].map((name) => {
    const [from, to] = block(source, name);
    return `\n${source.slice(from, to).trimEnd()}\n`
      .replaceAll('${OPENPPWR_TLS_DIR:-./tls}', './tls')
      .replace('\n  openppwr-clamd-tls:\n', `\n  ${OWN_SIDECAR_NAME}:\n`);
  }).join('');
  const top = text.search(/\n(?:networks|volumes):\n/u);
  return `${text.slice(0, top)}\n${sidecars}${text.slice(top)}`;
}
