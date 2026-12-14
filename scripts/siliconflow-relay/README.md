# SiliconFlow relay

From 2026-12-09 SiliconFlow refused most embedding requests from Cloudflare Workers with `429 RPM limit exceeded`. The same key worked from other networks: 16 calls in a row from a home connection succeeded while the Workers were refused. The refusals carry no `x-siliconcloud-trace-id` header, so the limit is on Cloudflare's shared egress, not on the account.

The API Worker calls SiliconFlow directly first. Once a request is refused, it sends that request and the rest of the run's requests to this relay, which forwards them from its own address. If the relay is down, the rebuild stops as it did before the relay existed, and tries again later.

`relay.py` forwards one thing: `POST /v1/embeddings` to `https://api.siliconflow.cn/v1/embeddings`, passing on the caller's `Authorization` header.
- It keeps no SiliconFlow key.
- Requests without the right `X-Relay-Token` get a 403.
- It uses the Python standard library only.
- The load is a few dozen small requests an hour, so a small machine is enough.

## Setup on the server

1. Copy `relay.py` to `/opt/opentrends-relay/relay.py`.
2. Make a token: `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`. The same value becomes the Worker's `SILICONFLOW_RELAY_TOKEN` secret.
3. Add a systemd unit, `/etc/systemd/system/opentrends-relay.service`:

   ```ini
   [Unit]
   Description=OpenTrends SiliconFlow relay
   After=network-online.target

   [Service]
   Environment=RELAY_TOKEN=<token>
   ExecStart=/usr/bin/python3 /opt/opentrends-relay/relay.py
   Restart=always
   RestartSec=5
   DynamicUser=yes

   [Install]
   WantedBy=multi-user.target
   ```

   Then run `systemctl enable --now opentrends-relay`.

4. Check: `curl -s localhost:8787/healthz` prints `ok`.

## Reaching it from the Worker

Use a Cloudflare Tunnel. The server connects out to Cloudflare, so no port is opened, and TLS is handled by Cloudflare. The requests to SiliconFlow still leave from the server's own address.

1. In Cloudflare Zero Trust, create a tunnel (for example `opentrends-relay`).
2. Install `cloudflared` on the server with the token the dashboard gives.
3. Add a public hostname, for example `relay.opentrends.io` → `http://localhost:8787`.
4. Set the Worker's settings:
   - `SILICONFLOW_RELAY_URL=https://relay.opentrends.io` as a plain variable;
   - `SILICONFLOW_RELAY_TOKEN` as a secret.

   The relay is used only when both are set.

## What to watch

- In the Worker log, a rebuild that switched shows its SiliconFlow calls going to the relay.
- `dc_model_usage` keeps recording each call as before.
- `journalctl -u opentrends-relay` shows one line per request, without headers or bodies.
