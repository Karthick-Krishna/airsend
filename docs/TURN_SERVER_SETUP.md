# TURN Server Setup Guide (Coturn)

Direct WebRTC P2P connections fail across symmetric NATs, strict corporate firewalls, and certain CGNAT mobile carriers. A dedicated **Coturn** server guarantees global connectivity over UDP, TCP, TLS, and port **443**.

## Recommended VPS Setup (Ubuntu 24.04)

Provision a cloud VM (e.g., GCP Compute Engine, AWS EC2, Hetzner, DigitalOcean) with a public static IPv4/IPv6 address and open firewall ports:
- `3478/udp` & `3478/tcp` (STUN/TURN)
- `5349/tcp` (TURNS over TLS)
- `443/tcp` (TURNS over TLS 443 — bypasses restrictive enterprise/hotel firewalls)
- `49152-65535/udp` (TURN relay media port range)

## Install & Obtain TLS Certificate

```bash
sudo apt update && sudo apt install -y coturn certbot
sudo certbot certonly --standalone -d turn.yourdomain.com
```

## `/etc/turnserver.conf`

```ini
listening-port=3478
tls-listening-port=5349
alt-tls-listening-port=443

fingerprint
use-auth-secret
static-auth-secret=REPLACE_WITH_LONG_RANDOM_SECRET_MATCHING_TURN_CREDENTIAL_SECRET
realm=turn.yourdomain.com

cert=/etc/letsencrypt/live/turn.yourdomain.com/fullchain.pem
pkey=/etc/letsencrypt/live/turn.yourdomain.com/privkey.pem

# Security & abuse prevention
no-multicast-peers
no-loopback-peers
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
max-bps=12500000
total-quota=200
stale-nonce=600
```

Enable and start Coturn:

```bash
sudo sed -i 's/#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn
sudo systemctl enable --now coturn
```

## Vercel Environment Configuration

Set in `.env.local` / Vercel:

```env
TURN_URLS=turn:turn.yourdomain.com:3478?transport=udp,turn:turn.yourdomain.com:3478?transport=tcp,turns:turn.yourdomain.com:5349?transport=tcp,turns:turn.yourdomain.com:443?transport=tcp
TURN_CREDENTIAL_SECRET=REPLACE_WITH_LONG_RANDOM_SECRET
TURN_CREDENTIAL_TTL_SECONDS=3600
```
