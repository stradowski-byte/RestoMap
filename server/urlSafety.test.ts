import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateOrReservedIp, normalizeInputUrl } from './urlSafety';

test('normalizeInputUrl accepts valid http/https and bare domains', () => {
  assert.equal(normalizeInputUrl('https://example.com/menu#top')?.toString(), 'https://example.com/menu');
  assert.equal(normalizeInputUrl('pizzeria.pl/karta')?.toString(), 'https://pizzeria.pl/karta');
});

test('normalizeInputUrl blocks dangerous schemes, credentials, and localhost', () => {
  assert.equal(normalizeInputUrl('javascript:alert(1)'), null);
  assert.equal(normalizeInputUrl('file:///etc/passwd'), null);
  assert.equal(normalizeInputUrl('data:text/html,hi'), null);
  assert.equal(normalizeInputUrl('http://localhost:3000/api'), null);
  assert.equal(normalizeInputUrl('https://user:pass@example.com'), null);
  assert.equal(normalizeInputUrl('http://metadata.google.internal/computeMetadata/v1/'), null);
});

test('isPrivateOrReservedIp blocks loopback, private, and link-local addresses', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.4.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
});
