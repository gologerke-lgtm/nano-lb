const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { LoadBalancer } = require("../src/balancer");

const execFileAsync = promisify(execFile);

test("LoadBalancer distributes requests round-robin and removes unhealthy backends on health checks", async () => {
  let b2Healthy = true;

  const s1 = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ server: "s1" }));
  });
  const s2 = http.createServer((req, res) => {
    if (req.url === "/health" && !b2Healthy) {
      res.writeHead(503);
      res.end("unhealthy");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ server: "s2" }));
  });

  await new Promise((r) => s1.listen(0, r));
  await new Promise((r) => s2.listen(0, r));
  const u1 = "http://127.0.0.1:" + s1.address().port;
  const u2 = "http://127.0.0.1:" + s2.address().port;

  const lb = new LoadBalancer({
    port: 0,
    targets: [u1, u2],
    strategy: "round-robin",
    healthIntervalMs: 0
  });
  const addr = await lb.start();
  const base = "http://127.0.0.1:" + addr.port;

  const r1 = await (await fetch(base + "/work")).json();
  const r2 = await (await fetch(base + "/work")).json();
  assert.deepEqual([r1.server, r2.server], ["s1", "s2"]);

  b2Healthy = false;
  await lb.runHealthChecks();

  const r3 = await (await fetch(base + "/work")).json();
  const r4 = await (await fetch(base + "/work")).json();
  assert.deepEqual([r3.server, r4.server], ["s1", "s1"]);

  await lb.stop();
  s1.closeAllConnections?.();
  s2.closeAllConnections?.();
  await new Promise((r) => s1.close(r));
  await new Promise((r) => s2.close(r));
});

test("LoadBalancer supports least-connections and ip-hash strategies", () => {
  const lbLeast = new LoadBalancer({
    targets: ["http://127.0.0.1:9001", "http://127.0.0.1:9002"],
    strategy: "least-connections",
    healthIntervalMs: 0
  });
  lbLeast.backends[0].activeConnections = 5;
  lbLeast.backends[1].activeConnections = 1;
  assert.equal(lbLeast.selectBackend().port, 9002);

  const lbHash = new LoadBalancer({
    targets: ["http://127.0.0.1:9001", "http://127.0.0.1:9002", "http://127.0.0.1:9003"],
    strategy: "ip-hash",
    healthIntervalMs: 0
  });
  const first = lbHash.selectBackend("10.0.0.42").port;
  const second = lbHash.selectBackend("10.0.0.42").port;
  assert.equal(first, second);
});

test("CLI --help exits 0 and prints usage", async () => {
  const { stdout } = await execFileAsync(process.execPath, ["bin/cli.js", "--help"], { encoding: "utf8" });
  assert.match(stdout, /Usage: nano-lb/);
});
