// Smoke test: start the server, send initialize + tools/list, verify 6 tools come back, exit.
import { spawn } from "child_process";

const proc = spawn("node", ["src/server.js"], {
  env: { ...process.env, STRIPE_API_KEY: "rk_test_smoke_test_dummy_key" },
  stdio: ["pipe", "pipe", "pipe"],
});

let stdout = "";
let stderr = "";
proc.stdout.on("data", (d) => (stdout += d.toString()));
proc.stderr.on("data", (d) => (stderr += d.toString()));

const send = (obj) => proc.stdin.write(JSON.stringify(obj) + "\n");

setTimeout(() => {
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "1" },
    },
  });
}, 100);

setTimeout(() => {
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
}, 400);

setTimeout(() => {
  proc.kill();
  const lines = stdout.trim().split("\n").filter(Boolean);
  let toolsResp;
  for (const line of lines) {
    try {
      const msg = JSON.parse(line);
      if (msg.id === 2 && msg.result?.tools) toolsResp = msg.result;
    } catch {}
  }

  console.log("[stderr]", stderr.trim());
  if (!toolsResp) {
    console.log("FAIL — no tools/list response.");
    console.log("[raw stdout]", stdout);
    process.exit(1);
  }
  const names = toolsResp.tools.map((t) => t.name).sort();
  const expected = [
    "at_risk_subscriptions",
    "customer_dossier",
    "recent_disputes",
    "recent_payments",
    "revenue_summary",
    "top_customers",
  ];
  const ok =
    names.length === expected.length &&
    expected.every((e) => names.includes(e));
  console.log(`Tools returned: ${names.join(", ")}`);
  console.log(ok ? "PASS — all 6 tools registered." : "FAIL — tool mismatch.");
  process.exit(ok ? 0 : 1);
}, 1200);
