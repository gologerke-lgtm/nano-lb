# nano-lb

Zero-dependency Layer-7 HTTP reverse-proxy load balancer with round-robin, least-connections, IP-hash routing, active health checks, and a live control API.

## Features
- **Multiple Balancing Strategies**: Supports `round-robin`, `least-connections`, and deterministic `ip-hash` routing.
- **Active & Passive Health Checks**: Periodically probes `/health` across upstreams and marks failing backends unhealthy automatically.
- **Dynamic Backend Registration**: Inspect routing metrics via `GET /_lb/stats` or add new backends at runtime via `POST /_lb/backends`.

## Usage
Start the load balancer with `node bin/cli.js --port 8210 --targets http://127.0.0.1:3001,http://127.0.0.1:3002` and run tests with `npm test`.
