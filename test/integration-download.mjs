import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import downloader from '../integration/pdf-download.js';

const { createPdfDownloader, publicAddress } = downloader;

const publicAnswer = { address: '8.8.4.4', family: 4 };
const pdf = Buffer.from('%PDF-1.7\nexact staged bytes');
const calls = [];
const resolvers = [];
const respond = (statusCode, headers = {}, bytes) => Object.assign(Readable.from(bytes ? [bytes] : []), { statusCode, headers });
const expectedPinnedAddress = ({ lookup }) => new Promise((resolve, reject) => {
  lookup('ignored-second-dns-host', { all: true }, (error, result) => error ? reject(error) : resolve(result));
});
const download = createPdfDownloader({
  resolve: async host => { resolvers.push(host); return [publicAnswer]; },
  send: async (url, options) => {
    calls.push(url.pathname);
    assert.deepEqual(await expectedPinnedAddress(options), [publicAnswer]);
    if (url.pathname === '/redirect') return respond(302, { location: '/papers/file.pdf?secret=example' });
    if (url.pathname === '/private') return respond(302, { location: 'https://localhost/hidden' });
    if (url.pathname === '/downgrade') return respond(302, { location: 'http://example.com/' });
    if (url.pathname === '/cycle') return respond(302, { location: '/cycle' });
    return respond(200, {}, pdf);
  },
});
assert.deepEqual((await download('https://example.com/redirect')).bytes, pdf);
assert.deepEqual(resolvers, ['example.com', 'example.com']);
assert.deepEqual(calls, ['/redirect', '/papers/file.pdf']);
await assert.rejects(download('https://example.com/private'), { code: 'IMPORT_ADDRESS_DENIED' });
await assert.rejects(download('https://example.com/downgrade'), { code: 'IMPORT_URL_INVALID' });
await assert.rejects(download('https://example.com/cycle'), { code: 'IMPORT_REDIRECT_INVALID' });
await assert.rejects(download('https://example.com/large', { maxBytes: 8 }), { code: 'FILE_TOO_LARGE' });
await assert.rejects(download('https://username:password@example.com/a'), { code: 'IMPORT_URL_INVALID' });
await assert.rejects(download('https://example.com:8080/a'), { code: 'IMPORT_URL_INVALID' });
await assert.rejects(download('http://0177.0.0.1/a'), { code: 'IMPORT_ADDRESS_DENIED' });
for (const address of ['127.0.0.1', '172.17.0.1', '169.254.169.254', '::ffff:127.0.0.1', 'fe90::1', '2001:db8::1', '2002:1234::1']) {
  assert.equal(publicAddress(address), false, address);
}
for (const address of ['1.1.1.1', '8.8.4.4', '2606:4700:4700::1111']) assert.equal(publicAddress(address), true, address);
const hostile = createPdfDownloader({
  resolve: async () => [publicAnswer, { address: '10.0.0.1', family: 4 }],
  send: () => assert.fail('A mixed public/private DNS answer must never connect'),
});
await assert.rejects(hostile('https://resolves-to-private.example.com/file'), { code: 'IMPORT_ADDRESS_DENIED' });
console.log('PASS initial URL rejection, DNS address pinning, per-hop redirect checks and bounded PDF bodies');
