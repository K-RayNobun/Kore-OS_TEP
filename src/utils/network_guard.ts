// src/utils/network_guard.ts
import { URL } from "node:url";
import dns from "node:dns/promises";
import net from "node:net";

/**
 * Validates a target URL to ensure it does not point to internal,
 * private, or loopback network addresses (SSRF Protection).
 *
 * Set KORE_ALLOW_PRIVATE_NETWORK=1 only when the engine must reach services on
 * the local network; the default denies every non-public address.
 */

function allowPrivateNetwork(): boolean {
  return process.env.KORE_ALLOW_PRIVATE_NETWORK === "1";
}

/** Normalises an IP literal: strips brackets and IPv4-mapped IPv6 (::ffff:a.b.c.d). */
function normaliseIp(raw: string): string {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped && mapped[1]) ip = mapped[1];
  // Dotted-quad written in another base (decimal, octal, hex) is normalised by net.isIP callers.
  return ip;
}

export function isPublicIp(raw: string): boolean {
  const ip = normaliseIp(raw);
  const family = net.isIP(ip);
  if (family === 0) return false;
  if (allowPrivateNetwork()) return true;

  if (family === 4) {
    const [a = 0, b = 0] = ip.split(".").map((part) => Number(part));
    if (a === 0 || a === 10 || a === 127) return false;                 // this-network, private, loopback
    if (a === 169 && b === 254) return false;                            // link-local
    if (a === 172 && b >= 16 && b <= 31) return false;                   // private
    if (a === 192 && b === 168) return false;                            // private
    if (a === 100 && b >= 64 && b <= 127) return false;                  // CGNAT
    if (a >= 224) return false;                                          // multicast / reserved / broadcast
    return true;
  }

  // IPv6
  if (ip === "::" || ip === "::1") return false;                         // unspecified / loopback
  if (/^::ffff:/.test(normaliseIp(raw)) && net.isIP(normaliseIp(raw)) === 0) return false;
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return false;                       // link-local
  if (/^f[cd][0-9a-f]{2}:/.test(ip)) return false;                       // unique local fc00::/7
  if (/^ff[0-9a-f]{2}:/.test(ip)) return false;                          // multicast
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (allowPrivateNetwork()) return false;
  return host === "localhost"
    || host.endsWith(".localhost")
    || host === "localhost.localdomain"
    || host.endsWith(".local")
    || host.endsWith(".internal")
    || host.endsWith(".home.arpa")
    || host === "metadata.google.internal"
    || host === "metadata.internal"
    || host === "instance-data";
}

export class NetworkGuard {
    public validateURL(url: string): boolean {
        try {
            const parsed = new URL(url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
            if (parsed.username || parsed.password) return false; // credentials in URLs leak into logs
            if (isBlockedHostname(parsed.hostname)) return false;
            // A literal IP can be checked without DNS.
            const ip = normaliseIp(parsed.hostname);
            if (net.isIP(ip) !== 0) return isPublicIp(ip);
            return true;
        } catch {
            return false;
        }
    }

    public validateUrlForTool(url: string, toolName: string): void {
        if (!this.validateURL(url)) {
            throw new Error(`[NETWORK_GUARD] SSRF blocked for tool '${toolName}': ${url}`);
        }
    }

    /**
     * Full check including DNS: every address the host resolves to must be public.
     */
    public async validateUrlForToolAsync(url: string, toolName: string): Promise<void> {
        this.validateUrlForTool(url, toolName);
        const parsed = new URL(url);
        if (net.isIP(normaliseIp(parsed.hostname)) !== 0) return;
        await assertHostResolvesToPublic(parsed.hostname, url);
    }
}

async function assertHostResolvesToPublic(hostname: string, originalUrl: string): Promise<void> {
  let addresses: { address: string }[];
  try {
    // all: true → a host with several records cannot hide a private one among public ones.
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (error: any) {
    throw new Error(`[NETWORK_GUARD] Cannot resolve host for '${originalUrl}': ${error.code || error.message}`);
  }
  for (const { address } of addresses) {
    if (!isPublicIp(address)) {
      throw new Error(`[NETWORK_GUARD] '${hostname}' resolves to a restricted address (${address}) for '${originalUrl}'`);
    }
  }
}

export async function validateRemoteUrl(untrustedUrl: string): Promise<string> {
  const parsedUrl = new URL(untrustedUrl);

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`SECURITY ALERT: Protocol '${parsedUrl.protocol}' is forbidden.`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error("SECURITY ALERT: Credentials embedded in the URL are forbidden.");
  }

  const hostname = parsedUrl.hostname;
  if (isBlockedHostname(hostname)) {
    throw new Error("SECURITY ALERT: Access to local or metadata domains is blocked.");
  }

  const literal = normaliseIp(hostname);
  if (net.isIP(literal) !== 0) {
    if (!isPublicIp(literal)) {
      throw new Error(`SECURITY ALERT: URL points to a restricted network address: ${literal}`);
    }
    return untrustedUrl;
  }

  await assertHostResolvesToPublic(hostname, untrustedUrl);
  return untrustedUrl;
}
