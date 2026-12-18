/**
 * Access policy: which tools are exposed, and what they may modify.
 *
 * The Infomaniak token usually grants more than an assistant needs, so the
 * defaults are restrictive: DNS tools only, and no writable zone until
 * INFOMANIAK_ALLOWED_ZONES is set.
 */

import { normalizeZone } from "./zone.js";

/** Escape hatch that can reach any endpoint. Never part of a preset. */
export const RAW_API_TOOL = "infomaniak_api_call";

const PRESET_PATTERNS: Record<string, RegExp> = {
  dns: /^infomaniak_(list_dns_records|create_dns_record|update_dns_record|delete_dns_record)$/,
  account: /^infomaniak_(ping|get_profile|list_accounts|get_account|list_products)$/,
  domains: /^infomaniak_(list_domains|get_domain|get_domain_nameservers|update_domain_nameservers|renew_domain)$/,
  mail: /^infomaniak_\w*(mail_service|mailbox|email_redirection)/,
  hosting: /^infomaniak_\w*(web_hosting|site|database|cron_job|ftp_account)/,
  kdrive: /^infomaniak_\w*kdrive/,
  backup: /^infomaniak_\w*swiss_backup/,
  servers: /^infomaniak_\w*(vps|dedicated_server)/,
  certificates: /^infomaniak_\w*certificate/,
  invoicing: /^infomaniak_\w*invoice/,
  kchat: /^infomaniak_kchat_/,
};

export const PRESET_NAMES = [...Object.keys(PRESET_PATTERNS), "all"];

export interface AccessPolicy {
  enabledTools: ReadonlySet<string>;
  readOnly: boolean;
  /** Zones that may be modified, or "*" for no restriction. */
  allowedZones: ReadonlySet<string> | "*";
}

/** Tools are considered writes unless their name says otherwise. */
export function isWriteTool(name: string): boolean {
  return !/^infomaniak_(kchat_)?(ping$|get_|list_|search_)/.test(name);
}

export function toolsInPreset(preset: string, toolNames: readonly string[]): string[] {
  if (preset === "all") return toolNames.filter((name) => name !== RAW_API_TOOL);
  return toolNames.filter((name) => PRESET_PATTERNS[preset].test(name));
}

function splitList(value: string | undefined): string[] {
  return (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

function parseBoolean(variable: string, value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["", "false", "0", "no"].includes(normalized)) return false;
  // A typo must not silently disable a protection.
  throw new Error(`${variable} must be "true" or "false", got "${value}"`);
}

/**
 * Build the policy from environment variables. Throws on any unknown value so
 * that a misconfigured server does not start.
 */
export function loadAccessPolicy(
  env: Record<string, string | undefined>,
  toolNames: readonly string[],
): AccessPolicy {
  const requested = splitList(env.INFOMANIAK_ENABLED_TOOLS);
  const enabledTools = new Set<string>();

  for (const entry of requested.length > 0 ? requested : ["dns"]) {
    if (PRESET_NAMES.includes(entry)) {
      for (const name of toolsInPreset(entry, toolNames)) enabledTools.add(name);
    } else if (toolNames.includes(entry)) {
      enabledTools.add(entry);
    } else {
      throw new Error(
        `INFOMANIAK_ENABLED_TOOLS: unknown preset or tool "${entry}". Presets: ${PRESET_NAMES.join(", ")}`,
      );
    }
  }

  const zones = splitList(env.INFOMANIAK_ALLOWED_ZONES);
  let allowedZones: AccessPolicy["allowedZones"];
  if (zones.includes("*")) {
    if (zones.length > 1) {
      throw new Error('INFOMANIAK_ALLOWED_ZONES: use either "*" or a list of zones, not both');
    }
    allowedZones = "*";
  } else {
    allowedZones = new Set(
      zones.map((zone) => {
        const normalized = normalizeZone(zone);
        if (!normalized) throw new Error(`INFOMANIAK_ALLOWED_ZONES: invalid zone "${zone}"`);
        return normalized;
      }),
    );
  }

  return {
    enabledTools,
    readOnly: parseBoolean("INFOMANIAK_READ_ONLY", env.INFOMANIAK_READ_ONLY),
    allowedZones,
  };
}

/** Whether a tool is advertised to clients and callable at all. */
export function isToolAvailable(policy: AccessPolicy, name: string): boolean {
  return policy.enabledTools.has(name) && !(policy.readOnly && isWriteTool(name) && name !== RAW_API_TOOL);
}

/** Throw unless the policy allows this call. Must run before every tool call. */
export function assertCallAllowed(
  policy: AccessPolicy,
  name: string,
  args: Record<string, unknown> = {},
): void {
  if (!policy.enabledTools.has(name)) {
    throw new Error(`Tool ${name} is not enabled on this server`);
  }

  // The raw API tool is only a read when it sends a GET.
  const isWrite = name === RAW_API_TOOL ? args.method !== "GET" : isWriteTool(name);
  if (!isWrite) return;

  if (policy.readOnly) {
    throw new Error("This server is in read-only mode (INFOMANIAK_READ_ONLY)");
  }
  if (policy.allowedZones === "*") return;

  if (name === RAW_API_TOOL) {
    // Raw calls can reach any zone, so the allowlist could not be enforced.
    throw new Error(`${RAW_API_TOOL} can only send GET requests unless INFOMANIAK_ALLOWED_ZONES is "*"`);
  }
  if ("domain" in args) {
    const zone = typeof args.domain === "string" ? normalizeZone(args.domain) : null;
    if (!zone || !policy.allowedZones.has(zone)) {
      const allowed = [...policy.allowedZones].join(", ") || "none";
      throw new Error(
        `Zone "${String(args.domain)}" may not be modified. Writable zones (INFOMANIAK_ALLOWED_ZONES): ${allowed}`,
      );
    }
  }
}

/** Short description of the limits, sent to clients and logged at startup. */
export function describePolicy(policy: AccessPolicy): string {
  if (policy.readOnly) return "Read-only server: nothing can be modified.";
  if (policy.allowedZones === "*") return "All DNS zones of the account can be modified.";
  if (policy.allowedZones.size === 0) {
    return "No DNS zone can be modified: INFOMANIAK_ALLOWED_ZONES is not set.";
  }
  return `DNS zones that can be modified: ${[...policy.allowedZones].join(", ")}.`;
}
