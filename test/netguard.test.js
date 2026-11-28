// ROADMAP 4 §6.8: images by link, without reaching the server's own network (SSRF).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateIp, checkUrl } from '../server/netguard.js';

test('private, local and reserved addresses are recognised (IPv4 and IPv6, mapped too); public ones pass', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', '::ffff:7f00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::192.168.0.1', 'not-an-ip']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPrivateIp(ip), false, ip);
});

test('links: http(s) only, usual ports, no credentials, no local names or private literal addresses', () => {
  assert.equal(checkUrl('https://example.com/map.png').hostname, 'example.com');
  assert.equal(checkUrl('http://example.com:8080/a.png').port, '8080');
  for (const bad of ['file:///etc/passwd', 'ftp://example.com/a.png', 'http://127.0.0.1/a.png', 'http://[::1]/a.png', 'http://[::ffff:127.0.0.1]/a.png', 'http://[::ffff:a00:1]/', 'http://10.0.0.5/x', 'http://169.254.169.254/latest/meta-data',
    'http://localhost/a.png', 'http://nas.local/a.png', 'http://user:pw@example.com/a.png', 'http://example.com:22/a.png', 'http://example.com:6379/', 'not a url', 'javascript:alert(1)']) {
    assert.throws(() => checkUrl(bad), undefined, bad);
  }
});
