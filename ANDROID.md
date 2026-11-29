# Using photo-mcp from an Android phone, with a local AI

This connects a local (on-device, no cloud) AI chat app on your phone to
photo-mcp running on your PC, over your home Wi-Fi. The phone gets a
real, private AI model, the ability to actually look at and talk about
your photos, and the organizing tools photo-mcp exposes, all without
either side touching anyone else's server.

**What this is not**: there's no way, today, for an ordinary Android app
to spawn a local subprocess the way a desktop MCP client does (that's
why photo-mcp's stdio mode only works on the same PC it's installed on).
What makes this work instead: photo-mcp can also speak plain HTTP, and a
phone on the same network can reach a PC's HTTP server directly. No
cloud, no account, no tunnel, just two devices on one Wi-Fi network.

## What you need

- The PC that already has photo-mcp installed (see the main
  [README](README.md) if not yet), on the same Wi-Fi network as your
  phone.
- An Android phone.
- [Atomic Chat](https://atomic.chat) — a free, open-source chat app that
  runs real open-weight models (Llama, Qwen, Gemma, and others)
  entirely on the phone, and supports connecting to external MCP
  servers like this one. Nothing you type, and no photo, leaves your
  phone or your PC.

## Step 1 — Start photo-mcp in HTTP mode on your PC

```bash
cd photo-mcp
npm run start:http
```

It prints something like:

```
photo-mcp HTTP listening on port 7319
Token: Qk8x...a long random string...
Reachable at (from another device on the same network):
  http://192.168.1.42:7319/mcp
```

Write down the URL and the token. The token is generated once and saved
to `data/http-token.txt`; it's the same every time you restart the
server, so you only need to copy it into Atomic Chat once.

Leave this running. Closing the terminal stops the server.

## Step 2 — Install Atomic Chat and a model on your phone

1. Install [Atomic Chat](https://atomic.chat) from the Play Store (or
   sideload the APK from their site).
2. On first open, pick a model to download. Start with something small
   if your phone isn't high-end, Qwen or Gemma's smaller sizes are a
   reasonable default; you can add bigger ones later. This download
   happens once; after that, the model runs fully offline.

## Step 3 — Connect Atomic Chat to photo-mcp

In Atomic Chat's settings, find where it lets you add an MCP server
(usually under something like Tools / MCP Servers / Connectors). Add a
new one:

- **Type**: HTTP (sometimes labeled "Remote" or "Streamable HTTP")
- **URL**: the `http://<your-pc's-ip>:7319/mcp` address from Step 1
- **Authorization header**: `Bearer <the token from Step 1>`

Save it. Atomic Chat should show photo-mcp's tools (`register_source`,
`find_duplicate_groups`, `get_photo_thumbnail`, and the rest) as
available.

## Step 4 — Use it

Point it at something to work with first. From the phone, in a chat
with the model, ask it to register a source, for example your PC's
Downloads folder or Pictures library:

> "Register ~/Pictures as a photo source and scan it."

Then ask it to actually do something:

> "Find duplicate photos and tell me which ones in each group you'd
> keep, and why."

The model will call `find_duplicate_groups`, then `get_photo_thumbnail`
on the candidates, actually look at them, and give you a real reasoned
answer, not just a similarity score. It can also remember rules you
state in plain language ("screenshots of recipes go in a Recipes
folder") for next time; see the main README's tool list for everything
available.

Nothing gets deleted or moved without `stage_action` then an explicit
`apply_staged_action` confirming it, regardless of which device is
asking.

## Troubleshooting

- **Atomic Chat can't reach the server**: confirm both devices are on
  the same Wi-Fi network (not one on Wi-Fi and one on mobile data), and
  that your PC's firewall allows inbound connections on the port
  printed in Step 1.
- **401 / unauthorized**: double check the `Authorization` header is
  exactly `Bearer ` followed by the token, no extra spaces, matching
  `data/http-token.txt` on the PC.
- **The PC's IP changed**: home routers often reassign IPs on reconnect.
  Re-run `npm run start:http` and use whatever address it prints that
  run.
- **Only want this reachable while you're actually using it**: just
  don't leave `npm run start:http` running otherwise; there's no
  background service installed, it only listens while that command is
  actively running.

## Security notes, read once

- The HTTP server binds to all network interfaces so your phone can
  reach it, which also means any other device on the same Wi-Fi
  network could try. The bearer token is what actually protects it;
  don't share that token, and don't run this on a public or untrusted
  Wi-Fi network.
- This is designed for "my phone and my PC, same home network," not for
  exposing photo-mcp to the public internet. Don't port-forward this
  port on your router.
