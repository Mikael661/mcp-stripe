# mcp-stripe

> **Read-only Stripe analytics for Claude (and any MCP client).** MRR, churn risk, customer dossiers, payment & dispute history — exposed as six MCP tools your AI assistant can call directly.

Built for SaaS founders, finance ops, and customer success teams who want to ask their assistant questions like:

- *"What's my MRR right now?"*
- *"Show me every subscription that's past_due — I want to email those customers today."*
- *"Pull a full dossier on `foo@acme.com` — subs, invoices, lifetime value."*
- *"Who are my top 10 customers by MRR? I never want to lose them."*
- *"Any active disputes? When's the evidence due?"*

> **Complementary to Stripe's official [agent-toolkit](https://github.com/stripe/agent-toolkit).** That one exposes write operations (create-charge, refund, etc.). This one is read-only and *analytics-focused* — it computes MRR, ARR, ARPU, and LTV that the official toolkit doesn't.

## Tools

| Tool | What it does |
|------|--------------|
| `revenue_summary` | MRR, ARR, ARPU, active/trialing counts, at-risk count, multi-currency breakdown |
| `at_risk_subscriptions` | List `past_due` / `unpaid` / `paused` subs with MRR + customer info |
| `customer_dossier` | Full picture for one customer — sub history, recent invoices/payments, LTV. Lookup by ID or email. |
| `recent_payments` | Filter recent payments by status, date range, minimum amount |
| `recent_disputes` | Active disputes with reason, status, evidence due date |
| `top_customers` | Top N customers ranked by current MRR |

All tools are **read-only**. This server cannot create charges, issue refunds, or modify your Stripe account in any way.

## Install

```bash
npm install -g @mikael661/mcp-stripe
```

Or run via `npx` (no install):

```bash
STRIPE_API_KEY=rk_live_... npx -y @mikael661/mcp-stripe
```

## Add to Claude Code

Edit your MCP config (`~/.claude.json`):

```json
{
  "mcpServers": {
    "stripe": {
      "command": "npx",
      "args": ["-y", "@mikael661/mcp-stripe"],
      "env": {
        "STRIPE_API_KEY": "rk_live_or_test_..."
      }
    }
  }
}
```

Restart Claude Code, then verify:

> *"Use revenue_summary to tell me my current MRR."*

## Add to Claude Desktop

Same JSON, in `claude_desktop_config.json`:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

## Security

**Use a Stripe *restricted* key with read-only scopes.** Create one at [dashboard.stripe.com/apikeys](https://dashboard.stripe.com/apikeys) → "Create restricted key" with these permissions:

| Resource | Permission |
|----------|-----------|
| Customers | Read |
| Subscriptions | Read |
| Invoices | Read |
| PaymentIntents | Read |
| Charges | Read |
| Disputes | Read |

Never grant write, refund, or destructive scopes to this server. Never put a live key in a config you'd commit to a repo — keep it in an env var or secret manager.

## Example session

```
You: What's my MRR?
Claude (uses revenue_summary):
  Your current MRR is $24,318 USD across 142 active subscriptions
  (ARR: $291,816, ARPU: $171). 7 subscriptions are at risk
  (past_due/unpaid).

You: Show me the at-risk ones, biggest MRR first.
Claude (uses at_risk_subscriptions): … table of 7 subs …

You: Pull a dossier on the biggest one.
Claude (uses customer_dossier): … customer profile, subs, invoices, LTV …
```

## License

MIT — see [LICENSE](LICENSE).

## About

Built by [@Mikael661](https://github.com/Mikael661) — independent MCP / Claude Code integration specialist.

If you want a custom MCP server, an audit of your existing Claude Code setup, or a workflow buildout for your team, get in touch. Building MCP servers is what I do.
