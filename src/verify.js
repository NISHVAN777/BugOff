import dns from 'node:dns/promises';

export const VERIFY_PATH = '/.well-known/bugoff-verify.txt';

export function isLocalHost(hostname) {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname) || hostname.endsWith('.localhost');
}

/**
 * Proves the user controls the target, so BugOff can't be pointed at someone else's site.
 * Accepts either:
 *   - a file at <origin>/.well-known/bugoff-verify.txt containing the token, or
 *   - a DNS TXT record "bugoff-verify=<token>" on the app's hostname.
 */
export async function verifyOwnership(baseUrl, token, { allowLocalhost }) {
  const url = new URL(baseUrl);
  if (isLocalHost(url.hostname)) {
    return allowLocalhost
      ? { ok: true, method: 'localhost' }
      : { ok: false, reason: 'Localhost targets are disabled on this server.' };
  }
  try {
    const res = await fetch(new URL(VERIFY_PATH, url.origin), { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (res.ok && (await res.text()).trim() === token) return { ok: true, method: 'file' };
  } catch { /* fall through to DNS */ }
  try {
    const records = (await dns.resolveTxt(url.hostname)).map((r) => r.join(''));
    if (records.includes(`bugoff-verify=${token}`)) return { ok: true, method: 'dns' };
  } catch { /* no TXT records */ }
  return {
    ok: false,
    reason: `Token not found. Serve it at ${url.origin}${VERIFY_PATH} or add TXT "bugoff-verify=${token}" on ${url.hostname}.`,
  };
}
