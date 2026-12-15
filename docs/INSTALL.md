# Installing NextNotes on your Nextcloud

NextNotes has two server parts:

1. **The Nextcloud app** (`nextnotes`) — notes, notebooks, sharing, the web UI.
2. **The sync server** — a small Node service (Hocuspocus) for live editing and
   collaboration. Browsers and the native apps connect to it over a WebSocket;
   it saves notes back through the Nextcloud app.

Your reverse proxy routes one path on your Nextcloud domain (e.g.
`https://cloud.example.com/hocuspocus`) to the sync server, so everything stays
on one origin and HTTPS.

**Requirements:** Nextcloud 33–35, HTTPS, and a way to run the sync server —
Docker (recommended) or Node.js 22.

---

## 1. Install the Nextcloud app

**From the App Store:** in Nextcloud, open *Apps*, search for NextNotes and
install it.

**By hand:** download `nextnotes-<version>.tar.gz` from the
[releases](https://github.com/kitzler-walli/NextNotes/releases) (or build it
with `scripts/package-nextcloud-app.sh`) and extract it into Nextcloud's apps
directory (`custom_apps/` if your installation has one, otherwise `apps/`):

```sh
cd /var/www/nextcloud/custom_apps          # your Nextcloud path
tar -xzf /tmp/nextnotes-<version>.tar.gz   # creates ./nextnotes
chown -R www-data:www-data nextnotes       # your web server user
sudo -u www-data php /var/www/nextcloud/occ app:enable nextnotes
```

Enabling the app registers the `.nnote` file type.

## 2. Create the shared secret

The Nextcloud app and the sync server share a secret.

Open **Administration settings → NextNotes** and click *Create secret*. Copy
the value shown; you need it in step 4. The page also shows which of the
following steps are done.

With the command line instead:

```sh
openssl rand -hex 32
sudo -u www-data php occ config:app:set nextnotes shared_secret --value="<the secret>" --sensitive
```

## 3. Enter the sync server's address

On the same settings page, enter where browsers and the apps reach the sync
server and save. A path (`/hocuspocus`) means "on this Nextcloud domain
behind the reverse proxy" (step 5). A full `wss://…` address is also possible
if the sync server gets its own domain.

With the command line instead:

```sh
sudo -u www-data php occ config:app:set nextnotes collab_ws_url --value="/hocuspocus"
```

After setting values with `occ`, reload PHP (`systemctl reload php8.3-fpm`,
or restart Apache when using mod_php): Nextcloud caches app settings in
memory.

## 4. Run the sync server

### With Docker (recommended)

Use the published image `ghcr.io/kitzler-walli/nextnotes-sync-server` (take
the tag that matches your app version, e.g. `:v0.2.0`), or build it from this
repository:

```sh
docker build -f sync-server/Dockerfile -t nextnotes-sync-server .
```

If the server can reach neither, build the image on another machine and copy
it over:

```sh
scripts/package-sync-server.sh      # linux/amd64; PLATFORM=linux/arm64 for ARM servers
scp dist/nextnotes-sync-server-<version>-amd64.tar.gz <server>:/tmp/
# on the server:
gunzip -c /tmp/nextnotes-sync-server-<version>-amd64.tar.gz | docker load
```

The image is then called `nextnotes-sync-server:<version>`. Use the name of
your image in place of `nextnotes-sync-server` below.

Run it on the Nextcloud host, reachable only locally:

```sh
docker run -d --name nextnotes-sync --restart unless-stopped \
  -p 127.0.0.1:1234:1234 \
  -e PORT=1234 \
  -e NEXTCLOUD_INTERNAL_URL="https://cloud.example.com" \
  -e NEXTNOTES_SHARED_SECRET="<the secret>" \
  -e NEXTNOTES_RECHECK_INTERVAL_MS=300000 \
  nextnotes-sync-server
```

Or as a Docker Compose service:

```yaml
services:
  nextnotes-sync:
    image: nextnotes-sync-server
    restart: unless-stopped
    ports:
      - "127.0.0.1:1234:1234"
    environment:
      PORT: "1234"
      NEXTCLOUD_INTERNAL_URL: https://cloud.example.com
      NEXTNOTES_SHARED_SECRET: <the secret>
      NEXTNOTES_RECHECK_INTERVAL_MS: "300000"
```

### Without Docker (Node.js 22 + pnpm)

```sh
pnpm install --filter @nextnotes/shared --filter @nextnotes/sync-server
pnpm --filter @nextnotes/shared build && pnpm --filter @nextnotes/sync-server build
cd sync-server
PORT=1234 NEXTCLOUD_INTERNAL_URL=https://cloud.example.com \
NEXTNOTES_SHARED_SECRET=<the secret> NEXTNOTES_RECHECK_INTERVAL_MS=300000 \
node dist/server.js
```

Keep it running with systemd or similar.

### Settings

| Variable | Meaning |
|---|---|
| `NEXTCLOUD_INTERNAL_URL` | How the sync server reaches Nextcloud. Your public URL works. On the same Docker network, an internal URL (e.g. `http://nextcloud`) avoids a round trip through the proxy; its hostname must then be in Nextcloud's `trusted_domains`. |
| `NEXTNOTES_SHARED_SECRET` | The same secret as the app's `shared_secret`. |
| `NEXTNOTES_RECHECK_INTERVAL_MS` | How often open sessions re-check sharing permissions (5 minutes above). |
| `PORT` | Port the sync server listens on. |

## 5. Route `/hocuspocus` to the sync server

Add a WebSocket route on your Nextcloud domain, next to your existing Nextcloud
configuration.

**nginx:**

```nginx
location /hocuspocus {
    proxy_pass http://127.0.0.1:1234;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;   # editing sessions stay open for a long time
}
```

**Apache** (`a2enmod proxy proxy_http proxy_wstunnel`, inside the Nextcloud
`<VirtualHost *:443>`):

```apache
ProxyPass        /hocuspocus ws://127.0.0.1:1234
ProxyPassReverse /hocuspocus ws://127.0.0.1:1234
```

The route must come **before** any rule that forwards everything else to
Nextcloud.

### Variant: Apache on the Nextcloud host behind a separate nginx proxy

If TLS ends on an nginx proxy on another machine and Nextcloud runs on Apache,
Apache can do the forwarding, so the sync server only listens on localhost
(`-p 127.0.0.1:1234:1234` in step 4):

```sh
sudo a2enmod proxy proxy_http proxy_wstunnel
```

```apache
# inside the Nextcloud <VirtualHost> (Apache >= 2.4.47 for upgrade=websocket;
# older: ProxyPass /notes-sync ws://127.0.0.1:1234/notes-sync)
ProxyPass        /notes-sync http://127.0.0.1:1234/notes-sync upgrade=websocket timeout=3600
ProxyPassReverse /notes-sync http://127.0.0.1:1234/notes-sync
```

The nginx proxy still has to let the WebSocket upgrade through. Add a
dedicated location **before** `location /`, pointing at the Apache host:

```nginx
location /notes-sync {
    proxy_pass http://<nextcloud-host>;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 3600s;
}
```

Leave `location /` as it is. It often contains `proxy_hide_header Upgrade`
(which keeps Apache's `Upgrade: h2` header from breaking Safari over HTTP/2),
and that line alone would strip the WebSocket handshake. The path
(`/notes-sync` here) is free to choose; it must match the app's
`collab_ws_url`.

**Check:** a WebSocket handshake must answer `101 Switching Protocols`:

```sh
curl -si --http1.1 https://cloud.example.com/notes-sync \
  -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==" | head -1
```

A `200` with the body `OK` means the request reaches the sync server but the
upgrade headers are stripped on the way.

## 6. Check it

1. Open **Administration settings → NextNotes**: all four steps should be
   green. "Connection" opens a WebSocket to the address from step 3.
2. Open `https://cloud.example.com/apps/nextnotes/` and create a note.
3. Open the same note in a second browser window; typing in one should appear
   in the other within a second.
4. If a note stays on "Opening note…": check the sync server's log
   (`docker logs nextnotes-sync`). Also check that the secret is identical on
   both sides, and that `wss://cloud.example.com/hocuspocus` reaches it (the
   reverse-proxy route).

## Native apps

- **Mac:** open `NextNotes.app` and sign in with `https://cloud.example.com`.
- **iPhone/iPad:** install via TestFlight and sign in the same way.

Sign-in uses Nextcloud's own login page (Login Flow v2) and creates an app
password per device; you can revoke it in Nextcloud under Personal settings →
Security.

## Updating

Update the app in Nextcloud's *Apps* page, or repeat step 1 with the new
archive (replace the `nextnotes` folder) and run
`sudo -u www-data php occ upgrade`. Rebuild and restart the sync server
when `sync-server/` or `shared/` changed.

## Maintenance

- `occ nextnotes:reindex` rebuilds the note index (titles, previews, notebooks)
  from the `.nnote` files, e.g. after restoring files from a backup.
