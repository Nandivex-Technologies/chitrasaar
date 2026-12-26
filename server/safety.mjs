// Decides what a "source" is and whether it may be opened.

import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { isAbsolute, normalize } from "node:path";
import { ChitrasaarError } from "./errors.mjs";

// Loopback, private, link-local (incl. cloud metadata), CGNAT, multicast and reserved ranges.
// IPv4 rules also cover the IPv4-mapped IPv6 form.
const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
]) blocked.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address) {
  const family = isIP(address);
  return family !== 0 && !blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Checks the link that was given. Redirects followed later by yt-dlp are not
 * covered by this check.
 */
export async function checkUrl(value, { lookup = dnsLookup, allowPrivate = false } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ChitrasaarError("BAD_INPUT", "That is not a valid link.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ChitrasaarError("BAD_INPUT", "Only http and https links are accepted. Give local files as a full path.");
  }
  if (url.username || url.password) {
    throw new ChitrasaarError("BAD_INPUT", "Links with a user name or password in them are not accepted.");
  }
  if (allowPrivate) return url.href;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  } catch {
    throw new ChitrasaarError("NOT_FOUND", `The host "${host}" could not be found.`, { retryable: true });
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new ChitrasaarError("PRIVATE_URL", "Links to this computer or a private network are refused.");
  }
  return url.href;
}

/** Splits a source into { type: "url" | "file", value }. */
export function classifySource(source) {
  if (typeof source !== "string" || !source.trim()) {
    throw new ChitrasaarError("BAD_INPUT", "`source` must be a link or the full path of a file.");
  }
  const value = source.trim();
  if (/^https?:\/\//i.test(value)) return { type: "url", value };
  // Opening a network path on Windows can send the user's login hash to that server.
  if (/^[\\/]{2}/.test(value)) throw new ChitrasaarError("PRIVATE_URL", "Network share paths are refused.");
  if (!isAbsolute(value)) {
    throw new ChitrasaarError("BAD_INPUT", "Give an http(s) link or the full path of a file.");
  }
  return { type: "file", value: normalize(value) };
}
