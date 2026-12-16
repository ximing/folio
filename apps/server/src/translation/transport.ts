import { lookup } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch as dispatch } from 'undici';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function isPublicAddress(address: string) {
  if (!isIP(address)) return false;
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3));
}

// Validate the DNS answer inside the socket lookup, so no second lookup can
// change the address between validation and the TLS connection.
export const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { all: true }, (error, records) => {
    if (error || !records[0] || records.some((r) => !isPublicAddress(r.address))) {
      done(new Error('Invalid model address'), '');
      return;
    }
    if (options.all) done(null, records);
    else done(null, records[0].address, records[0].family);
  });
};

export function normalizeBaseUrl(raw: string) {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !host || host === 'localhost' || host.endsWith('.localhost') ||
      (isIP(host) ? !isPublicAddress(host) : !host.includes('.'))) {
    throw new Error('Invalid model endpoint');
  }
  return url.href.replace(/\/+$/, '');
}

export function modelFetch(baseUrl: string): typeof globalThis.fetch {
  const { origin } = new URL(normalizeBaseUrl(baseUrl));
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin !== origin || url.username || url.password) throw new Error('Invalid model origin');

    const dispatcher = new Agent({ connect: { lookup: publicLookup }, maxResponseSize: MAX_RESPONSE_BYTES });
    try {
      const options = { ...init, dispatcher, redirect: 'error' as const };
      // Node's ambient fetch types use a different undici version. Keep dispatcher and fetch paired.
      const fetchImpl = dispatch as unknown as (url: URL, init: typeof options) => Promise<Response>;
      const response = await fetchImpl(url, options);
      if (!response.body) return response;
      // Bound decompressed bytes as well. Model generation uses a single JSON response.
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error('Model response too large');
        }
        chunks.push(value);
      }
      return new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers });
    } finally {
      await dispatcher.destroy();
    }
  };
}
