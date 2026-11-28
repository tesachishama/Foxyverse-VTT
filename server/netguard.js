// Downloading an image from a link (ROADMAP 4 §6.8) without letting anybody reach the server's own network (SSRF).
// Every address a host name resolves to is checked, and the connection goes to that checked address (no second lookup, so a
// name cannot point somewhere else between the check and the request); redirects are checked again.
import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';

/** Loopback, private, link-local, carrier-grade NAT, multicast, reserved... anything that is not a public Internet address. */
export function isPrivateIp(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const s = ip.toLowerCase().replace(/^\[|\]$/g, '');
    const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s) ?? /^::(\d+\.\d+\.\d+\.\d+)$/.exec(s) ?? /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]);
    const hex = /^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s); // the same, as URL writes it: ::ffff:7f00:1
    if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16); return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    if (s.startsWith('::')) return true; // unspecified, loopback, old IPv4-compatible forms
    const head = parseInt(s.split(':')[0] || '0', 16);
    return (head & 0xfe00) === 0xfc00 /* fc00::/7 unique local */ || (head & 0xffc0) === 0xfe80 /* link-local */ || (head & 0xff00) === 0xff00 /* multicast */
      || (head & 0xffc0) === 0xfec0 /* site-local */ || s.startsWith('2001:db8') || s.startsWith('100::');
  }
  return true; // not an address at all
}

export const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
/** A link we accept to download: http or https, a usual web port, no user:password. Returns the URL, or throws. */
export function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '').trim()); } catch { throw new Error('Not a valid link'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https links');
  if (u.username || u.password) throw new Error('Links with a user name or password are refused');
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!ALLOWED_PORTS.has(port)) throw new Error('Only the usual web ports (80, 443, 8080, 8443)');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isPrivateIp(host)) throw new Error('Local and private addresses are refused');
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new Error('Local and private addresses are refused');
  return u;
}

/** dns.lookup that only answers with public addresses (allowPrivate: for the tests, which serve from 127.0.0.1). */
const guardedLookup = (allowPrivate) => (host, opts, cb) => {
  dnsLookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || (!allowPrivate && addrs.some((a) => isPrivateIp(a.address)))) return cb(Object.assign(new Error('Local and private addresses are refused'), { code: 'EPRIVATE' }));
    if (opts?.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
};

/**
 * Download a link into memory: { buf, type } (type: the Content-Type without parameters). At most maxBytes, 3 redirects, 20 s.
 * allowPrivate: only for tests.
 */
export async function fetchGuarded(raw, { maxBytes, allowPrivate = false, accept = 'image/*', redirects = 3, timeout = 20_000 } = {}) {
  let url = allowPrivate ? new URL(String(raw)) : checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await new Promise((resolve, reject) => {
      const mod = url.protocol === 'https:' ? https : http;
      const req = mod.get(url, { lookup: guardedLookup(allowPrivate), timeout, headers: { Accept: accept, 'User-Agent': 'foxyverse-vtt' } }, resolve);
      req.on('timeout', () => req.destroy(new Error('The link took too long to answer')));
      req.on('error', (e) => reject(e.code === 'EPRIVATE' ? e : new Error(`Could not download: ${e.message}`)));
    });
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.resume();
      if (hop >= redirects) throw new Error('Too many redirects');
      const next = new URL(res.headers.location, url);
      url = allowPrivate ? next : checkUrl(next.href);
      continue;
    }
    if (res.statusCode !== 200) { res.resume(); throw new Error(`The link answered ${res.statusCode}`); }
    const declared = Number(res.headers['content-length']);
    if (declared > maxBytes) { res.destroy(); throw new Error(`Too big (max ${Math.round(maxBytes / 1048576)} MB)`); }
    const parts = []; let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > maxBytes) { res.destroy(); throw new Error(`Too big (max ${Math.round(maxBytes / 1048576)} MB)`); }
      parts.push(chunk);
    }
    return { buf: Buffer.concat(parts), type: String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() };
  }
}
