const http = require("node:http");
const crypto = require("node:crypto");

function probeHealth(targetUrl, healthPath = "/health", timeoutMs = 1500) {
  return new Promise((resolve) => {
    const url = new URL(healthPath, targetUrl);
    const req = http.get({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      timeout: timeoutMs
    }, (res) => {
      res.resume();
      res.on("end", () => {
        const code = res.statusCode || 0;
        resolve(code >= 200 && code < 300);
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

class LoadBalancer {
  constructor(opts = {}) {
    this.port = Number(opts.port ?? 8210);
    this.strategy = opts.strategy || "round-robin";
    this.healthPath = opts.healthPath || "/health";
    this.healthIntervalMs = Number(opts.healthIntervalMs ?? 3000);
    this.healthTimeoutMs = Number(opts.healthTimeoutMs ?? 1000);
    this.rrIndex = 0;
    this.backends = [];
    this.stats = {
      totalRequests: 0,
      proxied: 0,
      failed: 0,
      noHealthyBackends: 0
    };

    for (const target of opts.targets || []) {
      this.addBackend(target);
    }

    this.healthTimer = null;
    this.server = http.createServer((req, res) => this.#handle(req, res));
  }

  addBackend(targetUrl) {
    const parsed = new URL(targetUrl);
    const existing = this.backends.find((b) => b.origin === parsed.origin);
    if (existing) return existing;
    const backend = {
      origin: parsed.origin,
      hostname: parsed.hostname,
      port: Number(parsed.port || 80),
      healthy: true,
      activeConnections: 0,
      totalRequests: 0,
      failures: 0,
      lastCheckedAt: null
    };
    this.backends.push(backend);
    return backend;
  }

  removeBackend(targetUrl) {
    const origin = new URL(targetUrl).origin;
    const idx = this.backends.findIndex((b) => b.origin === origin);
    if (idx === -1) return false;
    this.backends.splice(idx, 1);
    return true;
  }

  async runHealthChecks() {
    await Promise.all(
      this.backends.map(async (b) => {
        const ok = await probeHealth(b.origin, this.healthPath, this.healthTimeoutMs);
        b.healthy = ok;
        b.lastCheckedAt = new Date().toISOString();
      })
    );
    return this.getStats();
  }

  selectBackend(clientKey = "") {
    const healthy = this.backends.filter((b) => b.healthy);
    if (healthy.length === 0) return null;

    if (this.strategy === "least-connections") {
      return healthy.reduce((best, curr) =>
        curr.activeConnections < best.activeConnections ? curr : best
      );
    }

    if (this.strategy === "ip-hash") {
      const digest = crypto.createHash("sha256").update(String(clientKey)).digest();
      const num = digest.readUInt32BE(0);
      return healthy[num % healthy.length];
    }

    const chosen = healthy[this.rrIndex % healthy.length];
    this.rrIndex = (this.rrIndex + 1) % healthy.length;
    return chosen;
  }

  getStats() {
    return {
      strategy: this.strategy,
      stats: { ...this.stats },
      backends: this.backends.map((b) => ({ ...b }))
    };
  }

  async #handle(req, res) {
    if (req.url === "/_lb/stats" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(this.getStats(), null, 2));
      return;
    }

    if (req.url === "/_lb/backends" && req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!body.url) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "url is required" }));
          return;
        }
        const added = this.addBackend(body.url);
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(added));
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    this.stats.totalRequests += 1;
    const clientIp = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "");
    const backend = this.selectBackend(clientIp);

    if (!backend) {
      this.stats.noHealthyBackends += 1;
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "No healthy upstream backends available" }));
      return;
    }

    backend.activeConnections += 1;
    backend.totalRequests += 1;

    const upstreamUrl = new URL(req.url || "/", backend.origin);
    const proxyReq = http.request({
      hostname: backend.hostname,
      port: backend.port,
      path: upstreamUrl.pathname + upstreamUrl.search,
      method: req.method,
      headers: {
        ...req.headers,
        host: backend.hostname + ":" + backend.port,
        "x-forwarded-for": clientIp
      }
    }, (proxyRes) => {
      this.stats.proxied += 1;
      res.writeHead(proxyRes.statusCode || 502, {
        ...proxyRes.headers,
        "x-lb-backend": backend.origin
      });
      proxyRes.pipe(res);
      proxyRes.on("end", () => {
        backend.activeConnections = Math.max(0, backend.activeConnections - 1);
      });
    });

    proxyReq.on("error", (err) => {
      backend.activeConnections = Math.max(0, backend.activeConnections - 1);
      backend.failures += 1;
      backend.healthy = false;
      this.stats.failed += 1;
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Upstream failure", backend: backend.origin, detail: err.message }));
      }
    });

    req.pipe(proxyReq);
  }

  start() {
    if (this.healthIntervalMs > 0) {
      this.healthTimer = setInterval(() => this.runHealthChecks(), this.healthIntervalMs);
      if (this.healthTimer.unref) this.healthTimer.unref();
    }
    return new Promise((resolve) => {
      this.server.listen(this.port, () => resolve(this.server.address()));
    });
  }

  stop() {
    if (this.healthTimer) clearInterval(this.healthTimer);
    return new Promise((resolve) => {
      this.server.closeAllConnections?.();
      this.server.close(() => resolve());
    });
  }
}

module.exports = { LoadBalancer, probeHealth };
