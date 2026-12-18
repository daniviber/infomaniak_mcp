# Infomaniak MCP Server

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for the [Infomaniak API](https://developer.infomaniak.com/), made to be self-hosted and used from Claude. It manages DNS records by default, and can expose the other Infomaniak services (email, web hosting, kDrive, VPS...) when you enable them.

## 🔒 Security model

The Infomaniak token stays on the server, so anyone who can call the server acts with it. These limits apply to every call:

- **Authentication**: in HTTP mode, the server does not start without `MCP_AUTH_TOKEN`, and answers `401` to any `/mcp` request that does not carry it. Only `/health` is public.
- **Tools**: only the `dns` preset is enabled by default (`INFOMANIAK_ENABLED_TOOLS`).
- **Zones**: no DNS zone can be modified until you list it in `INFOMANIAK_ALLOWED_ZONES`.
- **Read-only mode**: `INFOMANIAK_READ_ONLY=true` refuses every modification.

Also give the Infomaniak token the smallest scope you can: these limits protect the server, not a leaked token.

## 🔑 Getting your API token

1. Open the [token management page](https://manager.infomaniak.com/v3/ng/accounts/token/list) of the Infomaniak Manager.
2. Create a token. For DNS, the API needs the `dns:read` and `dns:write` permissions; in the Manager, select the `domain` scope.
3. Store it in a password manager. Never commit it.

Other presets need the matching scopes (`mail`, `web`, `drive`...).

## 📦 Installation

The server is not published on npm: use the Docker image or build it from source.

### Docker

```bash
docker build -t infomaniak-mcp .
docker run -d -p 3000:3000 \
  -e INFOMANIAK_API_TOKEN \
  -e MCP_AUTH_TOKEN \
  -e INFOMANIAK_ALLOWED_ZONES=example.com \
  infomaniak-mcp
```

`-e NAME` without a value passes the variable from your shell, which keeps secrets out of the command. The image runs in HTTP stateless mode on port 3000.

### From source

Requires Node.js 20 or higher.

```bash
git clone https://github.com/daniviber/infomaniak_mcp.git
cd infomaniak_mcp
npm ci
npm run build
```

## ⚙️ Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `INFOMANIAK_API_TOKEN` | - | Infomaniak API token (required) |
| `MCP_AUTH_TOKEN` | - | Secret that clients must send, at least 32 characters (required in HTTP mode). Generate it with `openssl rand -hex 32` |
| `INFOMANIAK_ENABLED_TOOLS` | `dns` | Comma-separated presets and/or tool names |
| `INFOMANIAK_ALLOWED_ZONES` | none | Comma-separated DNS zones that may be modified, or `*` for all. Exact match: `example.com` does not include a separate `sub.example.com` zone |
| `INFOMANIAK_READ_ONLY` | `false` | `true` hides and refuses every tool that modifies something |
| `MCP_TRANSPORT` | `stdio` (`http` in the image) | `stdio` or `http` |
| `PORT`, `MCP_PORT` | `3000` | HTTP port |
| `MCP_STATELESS` | `false` (`true` in the image) | Handle each request without a session. Recommended behind a proxy: clients are not affected by restarts |
| `KCHAT_HOST`, `KCHAT_TOKEN` | - | Needed by the `kchat` preset |

An invalid value stops the server at startup, so that a typo cannot remove a protection.

### Presets

| Preset | Content |
|--------|---------|
| `dns` | List, create, update and delete DNS records |
| `account` | Profile, accounts, products |
| `domains` | Domains, nameservers, **renewal (billed)** |
| `mail` | Mailboxes, aliases, redirections, autoresponders |
| `hosting` | Sites, databases, cron jobs, FTP accounts |
| `kdrive`, `backup` | kDrive files, Swiss Backup |
| `servers` | VPS and dedicated servers, including reboot |
| `certificates`, `invoicing` | SSL certificates, invoices |
| `kchat` | kChat messages and channels |
| `all` | All of the above |

`infomaniak_api_call` can reach any endpoint, so no preset includes it: enable it by name. It can only send `GET` requests unless `INFOMANIAK_ALLOWED_ZONES` is `*`.

## ☁️ Deploying

The server speaks plain HTTP: put it behind a reverse proxy that provides HTTPS, and forward to port `3000`.

Once deployed, check that `https://<domain>/health` answers `{"status":"ok",...}` and `https://<domain>/mcp` answers `401`.

### HTTP endpoints

| Endpoint | Authentication | Description |
|----------|----------------|-------------|
| `GET /health` | No | Health check |
| `POST /mcp` | Yes | MCP messages |
| `GET /mcp`, `DELETE /mcp` | Yes | Notification stream and end of session (stateful mode only) |

## 🔌 Connecting Claude

### claude.ai (web, desktop and mobile)

1. Open [Customize → Connectors](https://claude.ai/customize/connectors), then **+ Add** → **Add custom connector**.
2. Enter `https://<domain>/mcp` and continue.
3. As the sign-in method, choose **API key**, paste `MCP_AUTH_TOKEN` and send it as **Authorization: Bearer**.
4. Add, then connect.

The authentication of a connector cannot be edited afterwards: to change the token, remove the connector and add it again. See [Anthropic's documentation](https://claude.com/docs/connectors/custom/remote-mcp).

### Claude Code

```bash
claude mcp add --transport http infomaniak https://<domain>/mcp \
  --header "Authorization: Bearer $MCP_AUTH_TOKEN"
```

### Claude Desktop, locally (stdio)

After building from source, add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "infomaniak": {
      "command": "node",
      "args": ["/path/to/infomaniak_mcp/build/index.js"],
      "env": {
        "INFOMANIAK_API_TOKEN": "your-api-token",
        "INFOMANIAK_ALLOWED_ZONES": "example.com"
      }
    }
  }
}
```

## 🛠️ Available Tools

Only the tools of the enabled presets are exposed.

### Account & Profile

| Tool | Description |
|------|-------------|
| `infomaniak_ping` | Test API connectivity |
| `infomaniak_get_profile` | Get current user profile |
| `infomaniak_list_accounts` | List all accessible accounts |
| `infomaniak_get_account` | Get account details |
| `infomaniak_list_products` | List account products |

### Domain Management

| Tool | Description |
|------|-------------|
| `infomaniak_list_domains` | List all domains |
| `infomaniak_get_domain` | Get domain details |
| `infomaniak_list_dns_records` | List DNS records |
| `infomaniak_create_dns_record` | Create DNS record (A, AAAA, CNAME, MX, TXT, etc.) |
| `infomaniak_update_dns_record` | Change the target or TTL of a DNS record (the API cannot change its name or type) |
| `infomaniak_delete_dns_record` | Delete DNS record |

MX and SRV targets start with the priority, for example `10 mail.example.com`. Updating and deleting return the previous record.

### Email Services

| Tool | Description |
|------|-------------|
| `infomaniak_list_mail_services` | List mail services |
| `infomaniak_get_mail_service` | Get mail service details |
| `infomaniak_list_mailboxes` | List mailboxes |
| `infomaniak_get_mailbox` | Get mailbox details |
| `infomaniak_create_mailbox` | Create new mailbox |
| `infomaniak_update_mailbox` | Update mailbox |
| `infomaniak_delete_mailbox` | Delete mailbox |
| `infomaniak_add_mailbox_alias` | Add email alias |
| `infomaniak_delete_mailbox_alias` | Remove email alias |

### Web Hosting

| Tool | Description |
|------|-------------|
| `infomaniak_list_web_hostings` | List web hostings |
| `infomaniak_get_web_hosting` | Get hosting details |
| `infomaniak_list_sites` | List sites |
| `infomaniak_get_site` | Get site details |
| `infomaniak_create_site` | Create new site |
| `infomaniak_update_site` | Update site |
| `infomaniak_delete_site` | Delete site |
| `infomaniak_list_databases` | List databases |
| `infomaniak_get_database` | Get database details |
| `infomaniak_create_database` | Create database |
| `infomaniak_delete_database` | Delete database |

### Cloud Storage

| Tool | Description |
|------|-------------|
| `infomaniak_list_kdrives` | List kDrives |
| `infomaniak_get_kdrive` | Get kDrive details |
| `infomaniak_list_swiss_backups` | List Swiss Backups |
| `infomaniak_get_swiss_backup` | Get backup details |
| `infomaniak_list_swiss_backup_slots` | List backup slots |

### Infrastructure

| Tool | Description |
|------|-------------|
| `infomaniak_list_vps` | List VPS instances |
| `infomaniak_get_vps` | Get VPS details |
| `infomaniak_reboot_vps` | Reboot VPS |
| `infomaniak_shutdown_vps` | Shutdown VPS |
| `infomaniak_boot_vps` | Boot VPS |
| `infomaniak_list_dedicated_servers` | List dedicated servers |
| `infomaniak_get_dedicated_server` | Get server details |
| `infomaniak_reboot_dedicated_server` | Reboot server |

### Certificates & Billing

| Tool | Description |
|------|-------------|
| `infomaniak_list_certificates` | List SSL certificates |
| `infomaniak_get_certificate` | Get certificate details |
| `infomaniak_list_invoices` | List invoices |
| `infomaniak_get_invoice` | Get invoice details |

### Advanced

| Tool | Description |
|------|-------------|
| `infomaniak_api_call` | Make custom API calls to any endpoint |

## 💬 Usage Examples

### List all accounts
```
"List all my Infomaniak accounts"
```

### Manage DNS Records
```
"Add an A record for www.example.com pointing to 192.168.1.100"
"Show all DNS records for mydomain.ch"
"Delete the TXT record with ID 12345 from example.com"
```

### Create a Mailbox
```
"Create a new email address info@mydomain.com"
```

### Check Infrastructure
```
"Show me the status of all my VPS instances"
"Reboot my VPS with ID 456"
```

### Custom API Call
```
"Make a GET request to /1/account to see all account details"
```

## 🔧 Development

```bash
npm run dev        # Rebuild on change
npm run typecheck
npm test           # Unit tests, without network access
INFOMANIAK_API_TOKEN=your-token npm run inspector
```

### Testing against the real API

```bash
npm run test:live -- example.com
```

Creates, updates and deletes one TXT record named `_mcp-test`, then checks that the rest of the zone is unchanged. The token is asked for without being displayed.

## ⚠️ API Rate Limits

The Infomaniak API has a rate limit of **60 requests per minute**. Be mindful of request frequency when using automation.

## 🐛 Troubleshooting

### "INFOMANIAK_API_TOKEN environment variable is required"
Ensure you've set the `INFOMANIAK_API_TOKEN` in your MCP client configuration.

### "MCP_AUTH_TOKEN is required with the HTTP transport"
Set `MCP_AUTH_TOKEN` to a secret of at least 32 characters.

### "Zone ... may not be modified"
Add the zone to `INFOMANIAK_ALLOWED_ZONES`.

### "Infomaniak API Error (401)"
Your API token may be invalid or expired. Generate a new token from Infomaniak Manager.

### "Infomaniak API Error (403)"  
Your token doesn't have the required scope. Create a new token with appropriate permissions.

### "Infomaniak API Error (429)"
Rate limit exceeded. Wait before making more requests.

## 🤝 Contributing

Contributions are welcome! Please read our [Contributing Guide](CONTRIBUTING.md) for details.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'feat: add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🔗 Resources

- [Infomaniak API Documentation](https://developer.infomaniak.com/docs/api)
- [Infomaniak Getting Started](https://developer.infomaniak.com/getting-started)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)

## 🙏 Acknowledgments

- [Infomaniak](https://www.infomaniak.com/) for their comprehensive API
- [Anthropic](https://www.anthropic.com/) for the Model Context Protocol
- The open-source community

---

<p align="center">
  Made with ❤️ for the Infomaniak and MCP community
</p>
