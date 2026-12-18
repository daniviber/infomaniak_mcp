/**
 * DNS zone name handling.
 *
 * Zone names end up in API paths and are compared with the write allowlist, so
 * both sides must go through the same strict normalization.
 */

import { domainToASCII } from "node:url";

const ZONE_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/;

/**
 * Return the lowercase ASCII (punycode) form of a zone name, or null when the
 * input is not a plain domain name (paths, ports, escapes, IP addresses...).
 */
export function normalizeZone(input: string): string | null {
  const trimmed = input.trim().replace(/\.$/, "");
  if (/[\s/\\?#%@:[\]]/.test(trimmed)) return null;

  const ascii = domainToASCII(trimmed).toLowerCase();
  if (!ZONE_PATTERN.test(ascii) || /\.\d+$/.test(ascii)) return null;
  return ascii;
}
