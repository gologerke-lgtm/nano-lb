#!/usr/bin/env node
const { parseArgs } = require("node:util");
const { LoadBalancer } = require("../src/balancer");

const { values } = parseArgs({
  options: {
    port: { type: "string", short: "p", default: "8210" },
    targets: { type: "string", short: "t", default: "" },
    strategy: { type: "string", short: "s", default: "round-robin" },
    "health-path": { type: "string", default: "/health" },
    "health-ms": { type: "string", default: "3000" },
    help: { type: "boolean", short: "h", default: false }
  }
});

if (values.help || !values.targets) {
  console.log(`Usage: nano-lb --targets <url1,url2,...> [options]

Options:
  -p, --port <number>          Load balancer listen port (default: 8210)
  -t, --targets <urls>         Comma-separated upstream target URLs (required)
  -s, --strategy <mode>        round-robin | least-connections | ip-hash (default: round-robin)
      --health-path <path>     Active health probe path (default: /health)
      --health-ms <ms>         Health check interval in ms (default: 3000)
  -h, --help                   Show this help message
`);
  process.exit(values.help ? 0 : 1);
}

const targets = values.targets.split(",").map((s) => s.trim()).filter(Boolean);
const lb = new LoadBalancer({
  port: Number(values.port),
  targets,
  strategy: values.strategy,
  healthPath: values["health-path"],
  healthIntervalMs: Number(values["health-ms"])
});

lb.start().then((addr) => {
  console.log("nano-lb listening on http://127.0.0.1:" + addr.port + " (" + targets.length + " backends, strategy=" + lb.strategy + ")");
});

process.on("SIGINT", async () => {
  await lb.stop();
  process.exit(0);
});
