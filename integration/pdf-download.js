'use strict';

const dns = require('node:dns/promises');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { LibraryError, MAX_PDF } = require('./library-fs');

const MAX_REDIRECTS = 3;
const blocked = new net.BlockList();
const publicV6 = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blocked.addSubnet(address, bits, 'ipv6');
}
publicV6.addSubnet('2000::', 3, 'ipv6');

function publicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) return !blocked.check(address, 'ipv4');
  return version === 6 && !address.includes('%') && publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}
function checkUrl(value, base) {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > 4096 || /[\u0000-\u001f\u007f\\]/.test(value)) {
    throw new LibraryError('IMPORT_URL_INVALID');
  }
  let url;
  try { url = new URL(value, base); }
  catch { throw new LibraryError('IMPORT_URL_INVALID'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || !url.hostname
    || base?.protocol === 'https:' && url.protocol !== 'https:') throw new LibraryError('IMPORT_URL_INVALID');
  url.hash = '';
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (net.isIP(host) ? !publicAddress(host)
    : !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|home\.arpa|lan|intranet)$/.test(host)) {
    throw new LibraryError('IMPORT_ADDRESS_DENIED');
  }
  return { url, host };
}
async function resolvePinned(host, resolve, signal) {
  if (net.isIP(host)) return [{ address: host, family: net.isIP(host) }];
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new LibraryError('IMPORT_DOWNLOAD_FAILED')), 10000);
    });
    const answers = await Promise.race([resolve(host, { all: true, verbatim: true }), deadline]);
    signal.throwIfAborted();
    if (!Array.isArray(answers) || !answers.length || answers.length > 64) throw new LibraryError('IMPORT_DOWNLOAD_FAILED');
    if (answers.some(answer => !publicAddress(answer.address) || net.isIP(answer.address) !== answer.family)) {
      throw new LibraryError('IMPORT_ADDRESS_DENIED');
    }
    return answers;
  } catch (error) {
    throw error instanceof LibraryError ? error : new LibraryError('IMPORT_DOWNLOAD_FAILED');
  } finally { clearTimeout(timer); }
}
function request(url, options) {
  return new Promise((resolve, reject) => {
    const network = url.protocol === 'https:' ? https : http;
    const agent = new network.Agent({ keepAlive: false });
    const req = network.get(url, { ...options, agent }, resolve);
    req.once('error', reject);
  });
}
function createPdfDownloader({ resolve = dns.lookup, send = request } = {}) {
  return async function downloadPublicPdf(sourceUrl, { maxBytes = MAX_PDF, timeoutMs = 30000, check = () => {} } = {}) {
    const signal = AbortSignal.timeout(timeoutMs);
    let target = checkUrl(sourceUrl);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      check();
      const addresses = await resolvePinned(target.host, resolve, signal);
      const lookup = (_host, options, callback) => {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      };
      let response;
      try {
        response = await send(target.url, { signal, lookup, headers: {
          'User-Agent': 'prt-pdf-import/1', Accept: 'application/pdf,*/*;q=0.8', 'Accept-Encoding': 'identity',
        } });
      } catch { throw new LibraryError('IMPORT_DOWNLOAD_FAILED'); }
      try {
        const status = response.statusCode;
        if (status >= 300 && status < 400) {
          if (redirects === MAX_REDIRECTS || typeof response.headers.location !== 'string') throw new LibraryError('IMPORT_REDIRECT_INVALID');
          target = checkUrl(response.headers.location, target.url);
          continue;
        }
        if (status < 200 || status >= 300 || response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
          throw new LibraryError('IMPORT_DOWNLOAD_FAILED');
        }
        const advertised = Number(response.headers['content-length'] || 0);
        if (advertised > maxBytes) throw new LibraryError('FILE_TOO_LARGE');
        const chunks = [];
        let total = 0;
        try {
          for await (const chunk of response) {
            total += chunk.length;
            if (total > maxBytes) throw new LibraryError('FILE_TOO_LARGE');
            chunks.push(chunk);
          }
        } catch (error) { throw error instanceof LibraryError ? error : new LibraryError('IMPORT_DOWNLOAD_FAILED'); }
        check();
        const bytes = Buffer.concat(chunks, total);
        if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new LibraryError('INVALID_PDF');
        return { bytes, sourceHost: target.host, finalUrl: target.url.href,
          disposition: typeof response.headers['content-disposition'] === 'string' ? response.headers['content-disposition'] : '' };
      } finally { response.destroy(); }
    }
    throw new LibraryError('IMPORT_REDIRECT_INVALID');
  };
}

module.exports = { downloadPublicPdf: createPdfDownloader(), createPdfDownloader, publicAddress, MAX_REDIRECTS };
