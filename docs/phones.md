# Phones and the live channel (Phase 1)

## What runs today (office LAN, Mac on)

```
phone browser ──HTTP──> web server (Next.js, :3000) <──HTTP── board (config, heartbeat, picture)
phone browser ──ws:9001──> relay (scripts/relay.ts) <──tcp:1883── board (live channel)
```

Start both from `web/` (each in its own terminal):

```bash
MOCK_MODE=1 npm run dev -- -H 192.168.0.150 -p 3000
```

```bash
RELAY_HOST=192.168.0.150 npm run relay
```

The QR code for that address is `docs/qr-office-lan.png` (regenerate with `swift scripts/make_qr.swift URL out.png` if the Mac's address changes).

## What a phone can do

- **Which Mallow are you?** Tap yours, or enter a name and colour and press **Enter World**. The phone keeps a random id, so it is
  remembered. One phone per Mallow; a Mallow is free again after 60 s of silence from its phone.
- **Places:** 4 by default (3 regulars and 1 guest), a setting from 1 to 5 (Advanced). New people take the guest place first. A guest
  can **Leave world** and is removed after midnight London time. Anyone in the office can mark a Mallow regular or guest.
- Everything the web page does (it is the same page), installable to the home screen (the offline service worker needs HTTPS).
- **Connection test** (`/test`): press a button, a 2 x 2 pixel moves at the top of the display; the time shown is from the press until
  the board reports it has DRAWN the pixel.

## "You're a bit too far from the Mallow World"

With `ACCESS=office` the server only lets in callers from the same network as the display (same public address, or the same /24 on a
LAN) and needs no staff password. If the office has IPv6, list its prefix in `OFFICE_NETWORKS` (the board is IPv4 only). Without
`ACCESS=office` the hosted site asks for the staff password as before. On the current LAN setup the check is not switched on: only
people on the office Wi-Fi can reach the Mac anyway.

## Not done in Phase 1: hosting

Making it work without the laptop needs accounts that only you can create, and a power supply:

1. **Web host** (for example Vercel) and a **database** (for example Supabase). The current storage is a file on the Mac; a database
   adapter behind the same `Repository` interface still has to be written and tested against a real account.
2. **A hosted MQTT broker** (for example HiveMQ Cloud or EMQX): it replaces `scripts/relay.ts`. Set `LIVE_URL` (wss://...),
   `LIVE_USER`, `LIVE_PASSWORD` on the web host.
3. **The board over TLS.** `firmware/mqtt.py` and the HTTP client speak plain TCP today. For the hosted setup the board needs TLS with
   certificate checking (to be verified on its MicroPython build), or a trusted gateway. Never turn certificate checks off.
4. **Power for the display** that is not the laptop.

Why MQTT: the web host cannot be relied on to hold connections open; a broker is made for that, speaks both plain TLS (board) and
WebSocket (phones), and costs nothing at this size on the providers' free tiers (check their current limits). The alternatives looked
at (Supabase Realtime, Ably, Pusher) would need a custom client on the board; MQTT already has a small one here.

## Notifications (Phase 2)

Web push to phones needs HTTPS (so, hosting), and on iPhone only works after "Add to Home Screen" and Allow. Until then This or
That can show a banner to people who have the app open.

## Messages on the live channel

`mallow/<device id>/phone/...` from phones, `.../board/...` from the board (`board/online` is retained "1"/"0"). Phase 1 has
`phone/test` `{"c": clientId, "n": number, "d": "left|right|up|down|tap"}` and `board/test` `{"c","n","x","y"}`. The board ignores
anything malformed. QoS 0: nothing is queued or replayed.
