// SPDX-License-Identifier: Apache-2.0
//
// Where the browser of the browser-driven checks is. They drive the browser that is already installed (Edge or Chrome) and download
// none. The checks named one Windows path, so no browser stage could run anywhere else, a hosted Linux runner included.
import { existsSync } from 'node:fs';

const CANDIDATES = Object.freeze({
  win32: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
  linux: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/google-chrome', '/usr/bin/chromium'],
  darwin: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
});

export function browserPath({ platform = process.platform, override = process.env.OPENPPWR_BROWSER_PATH, exists = existsSync } = {}) {
  // A named browser that is not there is an error, never a reason to use another one quietly.
  if (override) {
    if (!exists(override)) throw new Error(`OPENPPWR_BROWSER_PATH names a file that does not exist: ${override}`);
    return override;
  }
  const candidates = CANDIDATES[platform] ?? [];
  const found = candidates.find((path) => exists(path));
  if (!found) throw new Error(`No browser found for ${platform}. Looked for: ${candidates.join(', ') || 'none'}. Set OPENPPWR_BROWSER_PATH.`);
  return found;
}
