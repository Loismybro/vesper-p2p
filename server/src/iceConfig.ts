import type { IceServerConfig } from './protocol.js';

const DEFAULT_STUN_SERVERS: readonly IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const METERED_CACHE_TTL_MS = 10 * 60 * 1000;
const METERED_FETCH_TIMEOUT_MS = 4_000;

interface MeteredCacheEntry {
  cacheKey: string;
  servers: IceServerConfig[];
  expiresAt: number;
}

let meteredCache: MeteredCacheEntry | null = null;
let meteredInFlight: Promise<IceServerConfig[]> | null = null;

function parseTurnUrls(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function getStaticTurnServers(): IceServerConfig[] {
  const urls = parseTurnUrls(process.env.TURN_URLS ?? process.env.TURN_URL);
  if (urls.length === 0) return [];

  const username = (process.env.TURN_USERNAME ?? process.env.TURN_USER)?.trim();
  const credential = (process.env.TURN_CREDENTIAL ?? process.env.TURN_PASS)?.trim();

  const entry: IceServerConfig = {
    urls: urls.length === 1 ? urls[0] : urls,
  };
  if (username) entry.username = username;
  if (credential) entry.credential = credential;

  return [entry];
}

function getCustomJsonIceServers(): IceServerConfig[] | null {
  const raw = process.env.ICE_SERVERS_JSON?.trim();
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { iceServers?: unknown }).iceServers)
        ? (parsed as { iceServers: unknown[] }).iceServers
        : null;

    if (!list) {
      console.warn('[iceConfig] ICE_SERVERS_JSON must be a JSON array of RTCIceServer objects; ignoring.');
      return null;
    }

    const valid = list.filter(isValidIceServer).map(normalizeIceEntry);
    if (valid.length === 0) {
      console.warn('[iceConfig] ICE_SERVERS_JSON contained no valid ICE servers; falling back to defaults.');
      return null;
    }

    return valid;
  } catch (error) {
    console.warn('[iceConfig] Failed to parse ICE_SERVERS_JSON; falling back to defaults:', error);
    return null;
  }
}

function normalizeMeteredDomain(rawDomain: string): string {
  const cleaned = rawDomain
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (!cleaned) return '';
  return cleaned.includes('.') ? cleaned : `${cleaned}.metered.live`;
}

function isValidIceServer(candidate: unknown): candidate is IceServerConfig {
  if (!candidate || typeof candidate !== 'object') return false;
  const obj = candidate as Record<string, unknown>;
  const { urls } = obj;
  if (typeof urls === 'string') {
    return urls.trim().length > 0;
  }
  if (Array.isArray(urls)) {
    return urls.length > 0 && urls.every((u) => typeof u === 'string' && u.trim().length > 0);
  }
  return false;
}

function normalizeIceEntry(entry: IceServerConfig): IceServerConfig {
  const result: IceServerConfig = {
    urls: Array.isArray(entry.urls)
      ? entry.urls.map((u) => u.trim())
      : entry.urls.trim(),
  };
  if (typeof entry.username === 'string' && entry.username.length > 0) {
    result.username = entry.username;
  }
  if (typeof entry.credential === 'string' && entry.credential.length > 0) {
    result.credential = entry.credential;
  }
  return result;
}

function mergeIceServers(...lists: readonly (readonly IceServerConfig[])[]): IceServerConfig[] {
  const seen = new Set<string>();
  const merged: IceServerConfig[] = [];

  for (const list of lists) {
    for (const rawEntry of list) {
      const entry = normalizeIceEntry(rawEntry);
      const dedupeKey = JSON.stringify([
        entry.urls,
        entry.username ?? '',
        entry.credential ?? '',
      ]);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      merged.push(entry);
    }
  }

  return merged;
}

async function fetchMeteredIceServers(
  rawDomain: string,
  secretKey: string,
): Promise<IceServerConfig[]> {
  const domain = normalizeMeteredDomain(rawDomain);
  if (!domain) return [];

  const cacheKey = `${domain}:${secretKey}`;
  const now = Date.now();
  if (meteredCache && meteredCache.cacheKey === cacheKey && meteredCache.expiresAt > now) {
    return meteredCache.servers;
  }

  if (meteredInFlight) {
    return meteredInFlight;
  }

  const endpoint = `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(secretKey)}`;

  meteredInFlight = (async () => {
    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(METERED_FETCH_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`Metered API returned HTTP ${response.status}`);
      }

      const payload: unknown = await response.json();
      const rawList = Array.isArray(payload)
        ? payload
        : payload &&
            typeof payload === 'object' &&
            Array.isArray((payload as { iceServers?: unknown }).iceServers)
          ? (payload as { iceServers: unknown[] }).iceServers
          : [];

      const validServers = rawList.filter(isValidIceServer).map(normalizeIceEntry);
      if (validServers.length > 0) {
        meteredCache = {
          cacheKey,
          servers: validServers,
          expiresAt: Date.now() + METERED_CACHE_TTL_MS,
        };
      }
      return validServers;
    } catch (error) {
      console.warn('[iceConfig] Failed to fetch Metered TURN credentials, falling back to STUN:', error);
      return [];
    } finally {
      meteredInFlight = null;
    }
  })();

  return meteredInFlight;
}

/**
 * Returns WebRTC ICE server configuration containing public Google & Cloudflare
 * STUN servers plus optional ICE_SERVERS_JSON, static TURN env vars, or cached
 * Metered TURN servers.
 */
export async function getIceServers(): Promise<IceServerConfig[]> {
  const customJsonServers = getCustomJsonIceServers();
  if (customJsonServers) {
    return mergeIceServers(DEFAULT_STUN_SERVERS, customJsonServers);
  }

  const staticTurnServers = getStaticTurnServers();
  const meteredDomain = process.env.METERED_DOMAIN?.trim();
  const meteredSecret = process.env.METERED_SECRET_KEY?.trim();

  if (meteredDomain && meteredSecret) {
    const meteredServers = await fetchMeteredIceServers(meteredDomain, meteredSecret);
    return mergeIceServers(DEFAULT_STUN_SERVERS, staticTurnServers, meteredServers);
  }

  return mergeIceServers(DEFAULT_STUN_SERVERS, staticTurnServers);
}
