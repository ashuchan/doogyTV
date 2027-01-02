# Self-Hosting XMLTV EPG Guides for DoggyTV

This guide provides tested, copy-paste recipes for hosting your own XMLTV guide feeds for DoggyTV. You can either run a private homelab server on your local area network (LAN) or use a scheduled GitHub Actions workflow publishing to GitHub Pages over public HTTPS.

---

## 1. Security Model & Private LAN Opt-In

DoggyTV incorporates a defense-in-depth security model to safeguard your TV device against Server-Side Request Forgery (SSRF) and local network scanning:

1. **IP Pinning & Scheme Verification**:
   - Only standard `http://` and `https://` schemes are supported.
   - Pinned socket connections prevent DNS rebinding attacks.
   - Loopback (`127.0.0.1`, `::1`) and cloud metadata services (`169.254.169.254`, `[fd00:ec2::254]`) are strictly blocked.
   - Android Debug Bridge (ADB) port `5555` is categorically blocked across all host targets.
2. **Private Network Gate (RFC 1918 & RFC 4193)**:
   - By default, requests targeting private subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`) are rejected by native `SafeHttpFetcher`.
   - When adding a LAN source in **Settings > EPG Sources**, DoggyTV detects the private IP and displays a confirmation dialog. Granting permission sets `allow_lan = 1` for that source feed only.

---

## 2. Recipe 1: Docker Homelab Server (LAN)

Deploy this lightweight Docker Compose stack on your Raspberry Pi, NAS, or homelab server (e.g. Unraid, TrueNAS, Debian) to fetch, compress, and serve your XMLTV guide.

### File Structure
```text
epg-server/
├── docker-compose.yml
├── nginx.conf
└── data/
    └── epg.xml.gz
```

### `docker-compose.yml`
```yaml
version: "3.8"

services:
  epg-web:
    image: nginx:alpine
    container_name: doggytv-epg-web
    restart: unless-stopped
    ports:
      - "8088:80"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./data:/usr/share/nginx/html:ro

  epg-fetcher:
    image: node:20-alpine
    container_name: doggytv-epg-fetcher
    restart: "no"
    volumes:
      - ./data:/data
    command: >
      sh -c "
        apk add --no-cache curl gzip &&
        echo 'Fetching XMLTV guide...' &&
        curl -fsSL https://iptv-org.github.io/epg/guides/in/tataplay.com.epg.xml.gz -o /data/epg.xml.gz &&
        echo 'Guide updated successfully.'
      "
```

### `nginx.conf`
```nginx
events {
    worker_connections 1024;
}

http {
    include       mime.types;
    default_type  application/octet-stream;
    sendfile      on;
    gzip          off; # Files are pre-gzipped

    server {
        listen 80;
        server_name localhost;

        location / {
            root /usr/share/nginx/html;
            add_header Cache-Control "public, max-age=3600";
            add_header Access-Control-Allow-Origin "*";
            try_files $uri =404;
        }

        location = /epg.xml.gz {
            root /usr/share/nginx/html;
            add_header Content-Type "application/gzip";
            add_header Content-Encoding "gzip";
            add_header Cache-Control "public, max-age=3600";
            add_header Access-Control-Allow-Origin "*";
        }
    }
}
```

### Running the Server
```bash
docker compose up -d
```
Your XMLTV feed is accessible at:
```text
http://192.168.1.100:8088/epg.xml.gz
```
*(Replace `192.168.1.100` with your host machine's private LAN IP).*

---

## 3. Recipe 2: Scheduled GitHub Actions & GitHub Pages (Public HTTPS)

If you prefer a zero-maintenance cloud setup without exposing homelab ports, use GitHub Actions to generate and host your guide feed on GitHub Pages.

### `.github/workflows/update-epg.yml`
Create this file in a new GitHub repository:

```yaml
name: Update XMLTV EPG

on:
  schedule:
    # Run every morning at 03:00 UTC
    - cron: '0 3 * * *'
  workflow_dispatch:

permissions:
  contents: write
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout Repository
        uses: actions/checkout@v4

      - name: Download & Compress XMLTV Guide
        run: |
          mkdir -p public
          echo "Downloading EPG feed..."
          curl -fsSL "https://iptv-org.github.io/epg/guides/in/tataplay.com.epg.xml.gz" -o public/epg.xml.gz
          ls -lh public/

      - name: Upload GitHub Pages Artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: public/

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
```

### Adding to DoggyTV
Your guide will be published at:
```text
https://<your-username>.github.io/<repository-name>/epg.xml.gz
```
Because this uses standard public HTTPS, DoggyTV does not require LAN opt-in and auto-syncs without prompting.

---

## 4. Configuring DoggyTV

1. Open DoggyTV on your Android TV / Fire TV or Web client.
2. Navigate to **Settings > EPG Sources**.
3. Select **Add XMLTV Guide**.
4. Enter your HTTP/HTTPS URL (e.g. `http://192.168.1.100:8088/epg.xml.gz` or `https://username.github.io/repo/epg.xml.gz`).
5. If using a local LAN IP, confirm the **Private Network Access** prompt.
6. Click **Refresh All Guides** to trigger an immediate ingestion.
7. Return to **Channels**: channel rows will display live program titles, progress bars, and upcoming schedules!
