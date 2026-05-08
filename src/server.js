#!/usr/bin/env node
/**
 * mcp-stripe — read-only Stripe analytics MCP server.
 *
 * Six tools, all read-only:
 *   revenue_summary        — MRR, ARR, ARPU, active/at-risk counts
 *   at_risk_subscriptions  — past_due / unpaid / paused subs
 *   customer_dossier       — full picture for one customer (by ID or email)
 *   recent_payments        — recent payments filtered by status/amount/date
 *   recent_disputes        — active disputes + evidence deadlines
 *   top_customers          — biggest accounts by current MRR
 *
 * Use a Stripe restricted key with read-only scopes. Never grant write/refund.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import Stripe from "stripe";

const apiKey = process.env.STRIPE_API_KEY;
if (!apiKey) {
  console.error(
    "[mcp-stripe] STRIPE_API_KEY environment variable is required.\n" +
      "  Create a restricted key at https://dashboard.stripe.com/apikeys and pass it via your MCP server config:\n" +
      '  { "env": { "STRIPE_API_KEY": "rk_live_..." } }'
  );
  process.exit(1);
}

const stripe = new Stripe(apiKey, {
  apiVersion: "2024-10-28.acacia",
  appInfo: {
    name: "mcp-stripe",
    version: "0.1.0",
    url: "https://github.com/Mikael661/mcp-stripe",
  },
});

const server = new McpServer({
  name: "mcp-stripe",
  version: "0.1.0",
});

// ─── helpers ──────────────────────────────────────────────────────────────

const json = (obj) => ({
  content: [{ type: "text", text: JSON.stringify(obj, null, 2) }],
});

const round2 = (n) => Math.round(n * 100) / 100;
const fromCents = (c) => round2((c || 0) / 100);
const fmtTs = (s) => (s ? new Date(s * 1000).toISOString() : null);

// Normalize a subscription item to a monthly amount in major currency units.
function subItemMonthly(item) {
  const price = item.price;
  if (!price?.recurring) return 0;
  const amount = (price.unit_amount || 0) / 100;
  const qty = item.quantity || 1;
  const { interval, interval_count = 1 } = price.recurring;
  const perPeriod = amount * qty;
  switch (interval) {
    case "day":
      return (perPeriod * 30) / interval_count;
    case "week":
      return (perPeriod * 4.345) / interval_count;
    case "month":
      return perPeriod / interval_count;
    case "year":
      return perPeriod / (12 * interval_count);
    default:
      return 0;
  }
}

const subMonthlyTotal = (sub) =>
  sub.items.data.reduce((s, i) => s + subItemMonthly(i), 0);

// Period end can live on the sub or its first item depending on API version.
const periodEnd = (sub) =>
  sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null;

// ─── tool: revenue_summary ────────────────────────────────────────────────

server.tool(
  "revenue_summary",
  "Calculate MRR, ARR, ARPU, active/trialing subscription counts, and at-risk count. Walks all subscriptions — accurate but takes a few seconds on accounts with thousands of subs.",
  {
    currency: z
      .string()
      .length(3)
      .default("usd")
      .describe(
        "ISO currency code (e.g. 'usd'). Subs in other currencies are reported separately."
      ),
  },
  async ({ currency }) => {
    let mrr = 0,
      active = 0,
      trialing = 0,
      atRisk = 0;
    const otherCurrencies = {};
    const cur = currency.toLowerCase();

    for await (const sub of stripe.subscriptions.list({
      limit: 100,
      status: "all",
    })) {
      const subCur = sub.currency?.toLowerCase();
      const monthly = subMonthlyTotal(sub);

      if (sub.status === "active" || sub.status === "trialing") {
        if (subCur === cur) {
          mrr += monthly;
          if (sub.status === "active") active += 1;
          else trialing += 1;
        } else if (subCur) {
          otherCurrencies[subCur] = (otherCurrencies[subCur] || 0) + monthly;
        }
      } else if (sub.status === "past_due" || sub.status === "unpaid") {
        if (subCur === cur) atRisk += 1;
      }
    }

    return json({
      currency: cur.toUpperCase(),
      mrr: round2(mrr),
      arr: round2(mrr * 12),
      active_subscriptions: active,
      trialing_subscriptions: trialing,
      arpu: active > 0 ? round2(mrr / active) : 0,
      at_risk_subscriptions: atRisk,
      other_currencies_mrr: Object.fromEntries(
        Object.entries(otherCurrencies).map(([k, v]) => [
          k.toUpperCase(),
          round2(v),
        ])
      ),
      generated_at: new Date().toISOString(),
    });
  }
);

// ─── tool: at_risk_subscriptions ──────────────────────────────────────────

server.tool(
  "at_risk_subscriptions",
  "List subscriptions in past_due, unpaid, or paused state — churn risks where intervention may save the customer.",
  {
    limit: z.number().int().positive().max(100).default(25),
  },
  async ({ limit }) => {
    const results = [];
    for (const status of ["past_due", "unpaid", "paused"]) {
      for await (const sub of stripe.subscriptions.list({
        limit: 100,
        status,
      })) {
        if (results.length >= limit) break;
        results.push({
          subscription_id: sub.id,
          customer_id: sub.customer,
          status: sub.status,
          mrr_at_risk: round2(subMonthlyTotal(sub)),
          currency: sub.currency?.toUpperCase(),
          current_period_end: fmtTs(periodEnd(sub)),
          latest_invoice: sub.latest_invoice,
          collection_method: sub.collection_method,
          cancel_at: fmtTs(sub.cancel_at),
        });
      }
      if (results.length >= limit) break;
    }
    return json({ count: results.length, subscriptions: results });
  }
);

// ─── tool: customer_dossier ───────────────────────────────────────────────

server.tool(
  "customer_dossier",
  "Full picture of one customer: profile, subscriptions, recent invoices, recent payments, and lifetime value (sum of paid invoices). Lookup by Stripe customer ID OR email.",
  {
    customer_id: z
      .string()
      .optional()
      .describe("Stripe customer ID (cus_...). Either this or email."),
    email: z
      .string()
      .email()
      .optional()
      .describe("Customer email. Used if customer_id not provided."),
  },
  async ({ customer_id, email }) => {
    if (!customer_id && !email) {
      return json({ error: "Provide either customer_id or email." });
    }

    let customer;
    if (customer_id) {
      customer = await stripe.customers.retrieve(customer_id);
    } else {
      const escaped = email.replace(/'/g, "\\'");
      const search = await stripe.customers.search({
        query: `email:'${escaped}'`,
        limit: 1,
      });
      if (search.data.length === 0) {
        return json({ error: `No customer found with email ${email}` });
      }
      customer = search.data[0];
    }

    if (customer.deleted) return json({ error: "Customer is deleted." });

    const [subs, invoices, payments] = await Promise.all([
      stripe.subscriptions.list({
        customer: customer.id,
        status: "all",
        limit: 20,
      }),
      stripe.invoices.list({ customer: customer.id, limit: 10 }),
      stripe.paymentIntents.list({ customer: customer.id, limit: 10 }),
    ]);

    const ltvCents = invoices.data
      .filter((i) => i.status === "paid")
      .reduce((s, i) => s + (i.amount_paid || 0), 0);

    return json({
      customer: {
        id: customer.id,
        email: customer.email,
        name: customer.name,
        created: fmtTs(customer.created),
        delinquent: customer.delinquent,
        balance: fromCents(customer.balance),
        currency: customer.currency?.toUpperCase(),
      },
      lifetime_value_paid: fromCents(ltvCents),
      subscriptions: subs.data.map((s) => ({
        id: s.id,
        status: s.status,
        mrr: round2(subMonthlyTotal(s)),
        currency: s.currency?.toUpperCase(),
        current_period_end: fmtTs(periodEnd(s)),
        cancel_at_period_end: s.cancel_at_period_end,
      })),
      recent_invoices: invoices.data.map((i) => ({
        id: i.id,
        status: i.status,
        amount_due: fromCents(i.amount_due),
        amount_paid: fromCents(i.amount_paid),
        currency: i.currency?.toUpperCase(),
        created: fmtTs(i.created),
        hosted_invoice_url: i.hosted_invoice_url,
      })),
      recent_payments: payments.data.map((p) => ({
        id: p.id,
        status: p.status,
        amount: fromCents(p.amount),
        currency: p.currency?.toUpperCase(),
        created: fmtTs(p.created),
        description: p.description,
      })),
    });
  }
);

// ─── tool: recent_payments ────────────────────────────────────────────────

server.tool(
  "recent_payments",
  "List recent payments. Filter by status, date range, or minimum amount.",
  {
    status: z
      .enum([
        "succeeded",
        "failed",
        "canceled",
        "requires_action",
        "any",
      ])
      .default("any"),
    days: z.number().int().positive().max(365).default(7),
    min_amount: z
      .number()
      .nonnegative()
      .optional()
      .describe(
        "Minimum amount in major currency units (e.g. 100 = $100, not 10000 cents)."
      ),
    limit: z.number().int().positive().max(100).default(50),
  },
  async ({ status, days, min_amount, limit }) => {
    const since = Math.floor(Date.now() / 1000) - days * 86400;
    const minCents = min_amount ? min_amount * 100 : 0;
    const out = [];
    for await (const pi of stripe.paymentIntents.list({
      limit: 100,
      created: { gte: since },
    })) {
      if (out.length >= limit) break;
      if (status !== "any" && pi.status !== status) continue;
      if (pi.amount < minCents) continue;
      out.push({
        id: pi.id,
        status: pi.status,
        amount: fromCents(pi.amount),
        currency: pi.currency?.toUpperCase(),
        customer: pi.customer,
        created: fmtTs(pi.created),
        description: pi.description,
        last_payment_error: pi.last_payment_error?.message || null,
      });
    }
    return json({ count: out.length, since: fmtTs(since), payments: out });
  }
);

// ─── tool: recent_disputes ────────────────────────────────────────────────

server.tool(
  "recent_disputes",
  "List recent disputes (chargebacks). Includes reason, status, amount, and evidence due date.",
  {
    limit: z.number().int().positive().max(100).default(25),
  },
  async ({ limit }) => {
    const out = [];
    for await (const d of stripe.disputes.list({ limit: 100 })) {
      if (out.length >= limit) break;
      out.push({
        id: d.id,
        status: d.status,
        reason: d.reason,
        amount: fromCents(d.amount),
        currency: d.currency?.toUpperCase(),
        charge: d.charge,
        created: fmtTs(d.created),
        evidence_due_by: fmtTs(d.evidence_details?.due_by),
        is_charge_refundable: d.is_charge_refundable,
      });
    }
    return json({ count: out.length, disputes: out });
  }
);

// ─── tool: top_customers ──────────────────────────────────────────────────

server.tool(
  "top_customers",
  "Top N customers ranked by current MRR (sum across active subscriptions). Useful for identifying accounts you cannot afford to lose.",
  {
    limit: z.number().int().positive().max(50).default(10),
  },
  async ({ limit }) => {
    const byCustomer = new Map();
    for await (const sub of stripe.subscriptions.list({
      limit: 100,
      status: "active",
    })) {
      const monthly = subMonthlyTotal(sub);
      const cust = String(sub.customer);
      const cur = sub.currency?.toUpperCase();
      const prev = byCustomer.get(cust) || {
        mrr: 0,
        currency: cur,
        sub_count: 0,
      };
      byCustomer.set(cust, {
        mrr: prev.mrr + monthly,
        currency: cur,
        sub_count: prev.sub_count + 1,
      });
    }

    const ranked = [...byCustomer.entries()]
      .sort((a, b) => b[1].mrr - a[1].mrr)
      .slice(0, limit);

    const enriched = await Promise.all(
      ranked.map(async ([cid, data]) => {
        try {
          const c = await stripe.customers.retrieve(cid);
          if (c.deleted) {
            return {
              customer_id: cid,
              name: "[deleted]",
              mrr: round2(data.mrr),
              currency: data.currency,
              sub_count: data.sub_count,
            };
          }
          return {
            customer_id: cid,
            name: c.name,
            email: c.email,
            mrr: round2(data.mrr),
            currency: data.currency,
            sub_count: data.sub_count,
          };
        } catch {
          return {
            customer_id: cid,
            mrr: round2(data.mrr),
            currency: data.currency,
            sub_count: data.sub_count,
          };
        }
      })
    );
    return json({ count: enriched.length, customers: enriched });
  }
);

// ─── start ────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("[mcp-stripe] connected via stdio");
