import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import type { Request, Response } from 'express';

const MAX_REDIRECTS = 5;
const UPSTREAM_CONNECT_TIMEOUT_MS = 12_000;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024; // 5 MB cap for .m3u8 rewriting
const PROXY_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

class ProxyHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProxyHttpError';
  }
}

function setCorsHeaders(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Accept-Ranges, Content-Type',
  );
}

function stripBrackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;

  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isBlockedIpv4Number(num: number): boolean {
  const firstOctet = num >>> 24;
  if (firstOctet === 0) return true; // 0.0.0.0/8 (unspecified / this network)
  if (firstOctet === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (firstOctet === 127) return true; // 127.0.0.0/8 (loopback)
  if ((num & 0xffc0_0000) >>> 0 === 0x6440_0000) return true; // 100.64.0.0/10 (CGNAT)
  if ((num & 0xffff_0000) >>> 0 === 0xa9fe_0000) return true; // 169.254.0.0/16 (link-local & metadata)
  if ((num & 0xfff0_0000) >>> 0 === 0xac10_0000) return true; // 172.16.0.0/12 (RFC 1918)
  if ((num & 0xffff_0000) >>> 0 === 0xc0a8_0000) return true; // 192.168.0.0/16 (RFC 1918)
  if (firstOctet >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6(ip: string): bigint | null {
  // Any zone ID indicates link-local/interface-scoped address; treat as blocked.
  if (ip.includes('%')) return null;

  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (raw: string): number[] | null => {
    if (!raw) return [];
    const tokens = raw.split(':');
    const groups: number[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) return null;

      if (token.includes('.')) {
        // Dotted-quad IPv4 suffix is only valid as the final token
        if (i !== tokens.length - 1) return null;
        const ipv4Num = parseIpv4(token);
        if (ipv4Num === null) return null;
        groups.push((ipv4Num >>> 16) & 0xffff, ipv4Num & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  let allGroups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSegmentList(doubleColonParts[0]);
    const right = parseSegmentList(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    allGroups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const groups = parseSegmentList(lower);
    if (!groups || groups.length !== 8) return null;
    allGroups = groups;
  }

  let result = 0n;
  for (const group of allGroups) {
    result = (result << 16n) | BigInt(group);
  }
  return result;
}

function isBlockedIpv6(ip: string): boolean {
  const value = parseIpv6(ip);
  if (value === null) return true; // Fail closed

  if (value === 0n || value === 1n) return true; // :: and ::1
  if (value >> 121n === 0x7en) return true; // fc00::/7 (ULA)
  if (value >> 118n === 0x3fan) return true; // fe80::/10 (link-local)
  if (value >> 118n === 0x3fbn) return true; // fec0::/10 (deprecated site-local)
  if (value >> 120n === 0xffn) return true; // ff00::/8 (multicast)
  if (value >> 64n === 0x0100_0000_0000_0000n) return true; // 100::/64 (discard-only)
  if (value >> 96n === 0x2001_0db8n) return true; // 2001:db8::/32 (documentation)

  const upper96 = value >> 32n;
  const embeddedIpv4 = Number(value & 0xffff_ffffn);
  if (
    upper96 === 0xffffn || // ::ffff:0:0/96 (IPv4-mapped IPv6)
    upper96 === 0x0000_0000_0000_0000_ffff_0000n || // ::ffff:0:0:0/96 (IPv4-translated)
    upper96 === 0n || // ::/96 (IPv4-compatible IPv6)
    upper96 === 0x0064_ff9b_0000_0000_0000_0000n // 64:ff9b::/96 (NAT64)
  ) {
    return isBlockedIpv4Number(embeddedIpv4);
  }

  return false;
}

/**
 * Returns true when an IPv4 or IPv6 literal falls into loopback, private,
 * link-local, metadata, ULA, CGNAT, multicast, reserved, or unspecified space.
 */
export function isBlockedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const num = parseIpv4(ip);
    return num === null || isBlockedIpv4Number(num);
  }
  if (family === 6) {
    return isBlockedIpv6(ip);
  }
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  return (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  );
}

interface ValidatedTarget {
  url: URL;
  addresses: { address: string; family: 4 | 6 }[];
}

async function validateAndResolveUrl(rawUrl: string): Promise<ValidatedTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ProxyHttpError(400, 'Invalid target URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProxyHttpError(400, 'Only http: and https: URLs are permitted');
  }

  const host = stripBrackets(parsed.hostname);
  if (!host || isBlockedHostname(host)) {
    throw new ProxyHttpError(403, 'Blocked target hostname');
  }

  const ipFamily = net.isIP(host);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isBlockedIp(host)) {
      throw new ProxyHttpError(403, 'Blocked private or restricted IP address');
    }
    return {
      url: parsed,
      addresses: [{ address: host, family: ipFamily }],
    };
  }

  let resolved: { address: string; family: number }[];
  try {
    resolved = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ProxyHttpError(502, 'Failed to resolve upstream hostname');
  }

  if (resolved.length === 0) {
    throw new ProxyHttpError(502, 'Upstream hostname resolved to no addresses');
  }

  const safeAddresses: { address: string; family: 4 | 6 }[] = [];
  for (const entry of resolved) {
    if (isBlockedIp(entry.address)) {
      throw new ProxyHttpError(403, 'Blocked private or restricted resolved IP address');
    }
    if (entry.family === 4 || entry.family === 6) {
      safeAddresses.push({ address: entry.address, family: entry.family });
    }
  }

  if (safeAddresses.length === 0) {
    throw new ProxyHttpError(502, 'No supported IP addresses resolved for upstream');
  }

  return { url: parsed, addresses: safeAddresses };
}

function createPinnedLookup(
  addresses: readonly { address: string; family: 4 | 6 }[],
): net.LookupFunction {
  return (_hostname, options, callback) => {
    const filtered =
      options.family === 4 || options.family === 6
        ? addresses.filter((addr) => addr.family === options.family)
        : addresses;
    const candidates = filtered.length > 0 ? filtered : addresses;

    if (options.all) {
      callback(null, candidates.map((c) => ({ address: c.address, family: c.family })));
      return;
    }

    const first = candidates[0];
    callback(null, first.address, first.family);
  };
}

interface UpstreamResult {
  finalUrl: string;
  upstreamReq: http.ClientRequest;
  upstreamRes: http.IncomingMessage;
}

function requestSingleHop(
  target: ValidatedTarget,
  method: 'GET' | 'HEAD',
  rangeHeader: string | undefined,
  abortSignal: AbortSignal,
): Promise<UpstreamResult> {
  return new Promise((resolve, reject) => {
    if (abortSignal.aborted) {
      reject(new ProxyHttpError(499, 'Client aborted request'));
      return;
    }

    const transport = target.url.protocol === 'https:' ? https : http;
    const headers: http.OutgoingHttpHeaders = {
      'User-Agent': PROXY_USER_AGENT,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }

    const upstreamReq = transport.request(
      target.url,
      {
        method,
        headers,
        lookup: createPinnedLookup(target.addresses),
        timeout: UPSTREAM_CONNECT_TIMEOUT_MS,
      },
      (upstreamRes) => {
        abortSignal.removeEventListener('abort', onAbort);
        resolve({
          finalUrl: target.url.toString(),
          upstreamReq,
          upstreamRes,
        });
      },
    );

    const onAbort = () => {
      upstreamReq.destroy(new ProxyHttpError(499, 'Client closed connection'));
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new ProxyHttpError(504, 'Upstream request timed out'));
    });

    upstreamReq.on('error', (err) => {
      abortSignal.removeEventListener('abort', onAbort);
      if (err instanceof ProxyHttpError) {
        reject(err);
      } else {
        reject(new ProxyHttpError(502, `Upstream connection error: ${err.message}`));
      }
    });

    upstreamReq.end();
  });
}

async function fetchUpstreamWithRedirects(
  initialUrl: string,
  method: 'GET' | 'HEAD',
  rangeHeader: string | undefined,
  abortSignal: AbortSignal,
): Promise<UpstreamResult> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validated = await validateAndResolveUrl(currentUrl);
    const result = await requestSingleHop(validated, method, rangeHeader, abortSignal);
    const status = result.upstreamRes.statusCode ?? 502;

    if (REDIRECT_STATUS_CODES.has(status)) {
      const location = result.upstreamRes.headers.location;
      result.upstreamRes.resume();
      result.upstreamReq.destroy();

      if (!location || typeof location !== 'string') {
        throw new ProxyHttpError(502, 'Upstream redirect missing Location header');
      }
      if (hop === MAX_REDIRECTS) {
        throw new ProxyHttpError(502, 'Too many upstream redirects');
      }

      try {
        currentUrl = new URL(location, result.finalUrl).toString();
      } catch {
        throw new ProxyHttpError(502, 'Upstream returned invalid redirect URL');
      }
      continue;
    }

    return result;
  }

  throw new ProxyHttpError(502, 'Too many upstream redirects');
}

function isHlsManifestResponse(finalUrl: string, contentType: string | undefined): boolean {
  const lowerCt = (contentType ?? '').toLowerCase();
  if (lowerCt.includes('mpegurl')) {
    return true;
  }

  let pathname = '';
  try {
    pathname = new URL(finalUrl).pathname.toLowerCase();
  } catch {
    pathname = finalUrl.toLowerCase();
  }

  if (!pathname.endsWith('.m3u8')) {
    return false;
  }

  // Avoid rewriting if upstream explicitly served non-manifest media
  if (lowerCt.startsWith('video/') || lowerCt.startsWith('audio/')) {
    return false;
  }
  return true;
}

function toProxiedStreamUrl(rawRef: string, baseUrl: string): string {
  const trimmed = rawRef.trim();
  if (
    !trimmed ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('skd:') ||
    trimmed.startsWith('/api/proxy-stream')
  ) {
    return trimmed;
  }

  let resolved: URL;
  try {
    resolved = new URL(trimmed, baseUrl);
  } catch {
    return trimmed;
  }

  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return trimmed;
  }

  if (resolved.pathname === '/api/proxy-stream' && resolved.searchParams.has('url')) {
    return `${resolved.pathname}${resolved.search}`;
  }

  return `/api/proxy-stream?url=${encodeURIComponent(resolved.toString())}`;
}

/**
 * Rewrites relative/absolute segment URIs, child playlist URIs, and `URI="..."`
 * tag attributes in an HLS `.m3u8` playlist to route via `/api/proxy-stream`.
 */
export function rewriteHlsManifest(manifestText: string, baseUrl: string): string {
  const lines = manifestText.split(/\r?\n/);
  const rewritten = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;

    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
        return `URI="${toProxiedStreamUrl(uri, baseUrl)}"`;
      });
    }

    return toProxiedStreamUrl(trimmed, baseUrl);
  });

  return rewritten.join('\n');
}

function readStreamLimited(
  stream: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        stream.destroy();
        reject(new ProxyHttpError(502, 'HLS manifest exceeds maximum allowed size'));
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });

    stream.on('error', (err) => {
      reject(new ProxyHttpError(502, `Error reading upstream manifest: ${err.message}`));
    });
  });
}

function decodeContentEncoding(
  body: Buffer,
  contentEncoding: string | undefined,
): Buffer {
  const encoding = (contentEncoding ?? '').toLowerCase().trim();
  if (!encoding || encoding === 'identity') return body;
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    return zlib.gunzipSync(body);
  }
  if (encoding === 'deflate') {
    return zlib.inflateSync(body);
  }
  if (encoding === 'br') {
    return zlib.brotliDecompressSync(body);
  }
  return body;
}

function forwardHeaderIfPresent(
  upstreamHeaders: http.IncomingHttpHeaders,
  res: Response,
  headerName: string,
): void {
  const value = upstreamHeaders[headerName.toLowerCase()];
  if (typeof value === 'string' && value.length > 0) {
    res.setHeader(headerName, value);
  } else if (Array.isArray(value) && value.length > 0) {
    res.setHeader(headerName, value.join(', '));
  }
}

/**
 * Express handler for `GET /api/proxy-stream` and `HEAD /api/proxy-stream`.
 * Validates upstream URLs against SSRF, supports range requests, rewrites HLS
 * `.m3u8` manifests, and streams video/audio bytes directly without buffering.
 */
export async function streamProxyHandler(req: Request, res: Response): Promise<void> {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const rawUrl = req.query.url;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    res.status(400).json({ error: 'Missing required query parameter: url' });
    return;
  }

  const abortController = new AbortController();
  let activeUpstreamReq: http.ClientRequest | null = null;
  let activeUpstreamRes: http.IncomingMessage | null = null;

  const handleClientClose = () => {
    if (!res.writableFinished) {
      abortController.abort();
      activeUpstreamReq?.destroy();
      activeUpstreamRes?.destroy();
    }
    cleanupListeners();
  };

  const cleanupListeners = () => {
    res.off('close', handleClientClose);
    res.off('finish', cleanupListeners);
  };

  res.on('close', handleClientClose);
  res.on('finish', cleanupListeners);

  try {
    const rangeHeader =
      typeof req.headers.range === 'string' ? req.headers.range : undefined;

    const { finalUrl, upstreamReq, upstreamRes } = await fetchUpstreamWithRedirects(
      rawUrl.trim(),
      req.method,
      rangeHeader,
      abortController.signal,
    );
    activeUpstreamReq = upstreamReq;
    activeUpstreamRes = upstreamRes;

    const statusCode = upstreamRes.statusCode ?? 200;
    const rawContentType =
      typeof upstreamRes.headers['content-type'] === 'string'
        ? upstreamRes.headers['content-type']
        : undefined;

    const isManifest =
      statusCode >= 200 &&
      statusCode < 300 &&
      isHlsManifestResponse(finalUrl, rawContentType);

    if (isManifest) {
      if (req.method === 'HEAD') {
        upstreamRes.destroy();
        res.status(statusCode);
        res.setHeader(
          'Content-Type',
          rawContentType ?? 'application/vnd.apple.mpegurl; charset=utf-8',
        );
        res.setHeader('Cache-Control', 'no-cache');
        res.end();
        return;
      }

      const rawBuffer = await readStreamLimited(upstreamRes, MAX_MANIFEST_BYTES);
      if (abortController.signal.aborted || res.writableEnded) return;

      const rawEncoding =
        typeof upstreamRes.headers['content-encoding'] === 'string'
          ? upstreamRes.headers['content-encoding']
          : undefined;

      let manifestText: string;
      try {
        manifestText = decodeContentEncoding(rawBuffer, rawEncoding).toString('utf8');
      } catch {
        throw new ProxyHttpError(502, 'Failed to decode compressed HLS manifest');
      }

      const rewritten = rewriteHlsManifest(manifestText, finalUrl);
      const outBuffer = Buffer.from(rewritten, 'utf8');

      res.status(statusCode);
      res.setHeader(
        'Content-Type',
        rawContentType ?? 'application/vnd.apple.mpegurl; charset=utf-8',
      );
      res.setHeader('Content-Length', String(outBuffer.byteLength));
      res.setHeader('Cache-Control', 'no-cache');
      res.end(outBuffer);
      return;
    }

    res.status(statusCode);
    forwardHeaderIfPresent(upstreamRes.headers, res, 'Content-Type');
    forwardHeaderIfPresent(upstreamRes.headers, res, 'Content-Length');
    forwardHeaderIfPresent(upstreamRes.headers, res, 'Content-Range');
    forwardHeaderIfPresent(upstreamRes.headers, res, 'Accept-Ranges');

    if (req.method === 'HEAD') {
      upstreamRes.destroy();
      res.end();
      return;
    }

    upstreamRes.on('error', () => {
      if (!res.writableEnded) {
        res.destroy();
      }
    });

    res.on('error', () => {
      upstreamReq.destroy();
      upstreamRes.destroy();
    });

    upstreamRes.pipe(res);
  } catch (error) {
    if (abortController.signal.aborted) {
      return;
    }

    const status = error instanceof ProxyHttpError ? error.statusCode : 502;
    const message =
      error instanceof Error ? error.message : 'Failed to proxy remote stream';

    if (!res.headersSent) {
      res.status(status).json({ error: message });
    } else if (!res.writableEnded) {
      res.destroy();
    }
    cleanupListeners();
  }
}
