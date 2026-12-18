import { describe, it, expect } from 'vitest';
import { tools } from './server.js';
import {
  PRESET_NAMES,
  RAW_API_TOOL,
  assertCallAllowed,
  isToolAvailable,
  isWriteTool,
  loadAccessPolicy,
  toolsInPreset,
} from './access-policy.js';
import { normalizeZone } from './zone.js';

const toolNames = tools.map((tool) => tool.name);
const load = (env: Record<string, string> = {}) => loadAccessPolicy(env, toolNames);
const DNS_TOOLS = [
  'infomaniak_list_dns_records',
  'infomaniak_create_dns_record',
  'infomaniak_update_dns_record',
  'infomaniak_delete_dns_record',
];

describe('enabled tools', () => {
  it('only enables the DNS tools by default', () => {
    expect([...load().enabledTools]).toEqual(DNS_TOOLS);
    expect([...load({ INFOMANIAK_ENABLED_TOOLS: ' ' }).enabledTools]).toEqual(DNS_TOOLS);
  });

  it('combines presets and tool names', () => {
    const { enabledTools } = load({ INFOMANIAK_ENABLED_TOOLS: 'dns, invoicing,infomaniak_ping' });
    expect(enabledTools.has('infomaniak_list_invoices')).toBe(true);
    expect(enabledTools.has('infomaniak_ping')).toBe(true);
    expect(enabledTools.has('infomaniak_list_vps')).toBe(false);
  });

  it('refuses unknown names', () => {
    expect(() => load({ INFOMANIAK_ENABLED_TOOLS: 'dsn' })).toThrow('unknown preset or tool "dsn"');
  });

  it('puts every tool in exactly one preset, except the raw API tool', () => {
    for (const name of toolNames) {
      const presets = PRESET_NAMES.filter((p) => p !== 'all' && toolsInPreset(p, toolNames).includes(name));
      expect(presets, name).toHaveLength(name === RAW_API_TOOL ? 0 : 1);
    }
  });

  it('never includes the raw API tool unless it is named', () => {
    expect(load({ INFOMANIAK_ENABLED_TOOLS: 'all' }).enabledTools.has(RAW_API_TOOL)).toBe(false);
    expect(load({ INFOMANIAK_ENABLED_TOOLS: RAW_API_TOOL }).enabledTools.has(RAW_API_TOOL)).toBe(true);
  });

  it('refuses calls to disabled tools', () => {
    expect(() => assertCallAllowed(load(), 'infomaniak_reboot_vps', { vps_id: 1 })).toThrow('not enabled');
  });
});

describe('read-only mode', () => {
  const policy = load({
    INFOMANIAK_ENABLED_TOOLS: `all,${RAW_API_TOOL}`,
    INFOMANIAK_READ_ONLY: 'true',
    INFOMANIAK_ALLOWED_ZONES: '*',
  });

  it('hides and refuses every write tool', () => {
    const writes = toolNames.filter((name) => isWriteTool(name) && name !== RAW_API_TOOL);
    expect(writes.length).toBeGreaterThan(30);
    for (const name of writes) {
      expect(isToolAvailable(policy, name), name).toBe(false);
      expect(() => assertCallAllowed(policy, name, { domain: 'example.com' }), name).toThrow('read-only');
    }
  });

  it('keeps read tools and raw GET requests', () => {
    expect(isToolAvailable(policy, 'infomaniak_list_dns_records')).toBe(true);
    expect(() => assertCallAllowed(policy, RAW_API_TOOL, { method: 'GET', endpoint: '/1/ping' })).not.toThrow();
    expect(() => assertCallAllowed(policy, RAW_API_TOOL, { method: 'DELETE', endpoint: '/x' })).toThrow('read-only');
  });

  it('refuses an ambiguous value instead of ignoring it', () => {
    expect(() => load({ INFOMANIAK_READ_ONLY: 'on please' })).toThrow('INFOMANIAK_READ_ONLY');
  });
});

describe('zone allowlist', () => {
  const policy = load({
    INFOMANIAK_ENABLED_TOOLS: `dns,domains,${RAW_API_TOOL}`,
    INFOMANIAK_ALLOWED_ZONES: 'Example.com., autre.fr',
  });

  it('allows writes to listed zones, whatever the case', () => {
    for (const domain of ['example.com', 'EXAMPLE.com', 'example.com.', 'autre.fr']) {
      expect(() => assertCallAllowed(policy, 'infomaniak_create_dns_record', { domain })).not.toThrow();
    }
  });

  it('refuses writes to any other zone', () => {
    const others = ['other.com', 'sub.example.com', 'example.com.evil.fr', 'autre.fr/../other.com', '', 12, null];
    for (const domain of others) {
      expect(() => assertCallAllowed(policy, 'infomaniak_delete_dns_record', { domain }), String(domain)).toThrow(
        'may not be modified',
      );
    }
  });

  it('covers every write tool that takes a domain', () => {
    const domainWrites = tools.filter((t) => isWriteTool(t.name) && 'domain' in (t.inputSchema.properties ?? {}));
    expect(domainWrites.map((t) => t.name)).toEqual([
      'infomaniak_update_domain_nameservers',
      'infomaniak_renew_domain',
      ...DNS_TOOLS.slice(1),
    ]);
    for (const { name } of domainWrites) {
      expect(() => assertCallAllowed(policy, name, { domain: 'other.com' })).toThrow('may not be modified');
    }
  });

  it('still allows reading other zones', () => {
    expect(() => assertCallAllowed(policy, 'infomaniak_list_dns_records', { domain: 'other.com' })).not.toThrow();
  });

  it('refuses raw writes, which could reach any zone', () => {
    expect(() => assertCallAllowed(policy, RAW_API_TOOL, { method: 'POST', endpoint: '/2/zones/a.fr/records' })).toThrow();
    expect(() => assertCallAllowed(policy, RAW_API_TOOL, {})).toThrow();
  });

  it('refuses every zone when unset, and accepts all with *', () => {
    const args = { domain: 'example.com' };
    expect(() => assertCallAllowed(load(), 'infomaniak_create_dns_record', args)).toThrow('none');
    expect(() =>
      assertCallAllowed(load({ INFOMANIAK_ALLOWED_ZONES: '*' }), 'infomaniak_create_dns_record', args),
    ).not.toThrow();
  });

  it('refuses invalid configuration', () => {
    expect(() => load({ INFOMANIAK_ALLOWED_ZONES: 'https://example.com' })).toThrow('invalid zone');
    expect(() => load({ INFOMANIAK_ALLOWED_ZONES: '*,example.com' })).toThrow('not both');
  });
});

describe('normalizeZone', () => {
  it('normalizes domain names', () => {
    expect(normalizeZone(' WWW.Example.COM. ')).toBe('www.example.com');
    expect(normalizeZone('café.fr')).toBe('xn--caf-dma.fr');
  });

  it('refuses anything that could change the API path', () => {
    const inputs = [
      '../../1/account', 'a.fr/..', 'a.fr%2f..', 'a.fr?x=1', 'a.fr#x', 'u@a.fr', 'a.fr:80', 'a..fr', '..',
      'localhost', '1.2.3.4', '[::1]', 'a.fr\\x', 'a .fr', '',
    ];
    for (const input of inputs) expect(normalizeZone(input), input).toBeNull();
  });
});
