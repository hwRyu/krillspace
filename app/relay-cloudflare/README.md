# Setting up a phone relay server for Krillspace

[한국어](README.ko.md)

Krillspace normally connects your phone through **Tailscale** only. If you can't install Tailscale on the phone, or want to connect from outside without it, run **a small relay server in your own account** and enter its address and token in the app.

- The relay server is **yours**. Krillspace runs no servers, and the app uses only the address and token you enter.
- The relay **only carries sealed messages** between the phone and the PC. Conversations, chat and notes are end-to-end encrypted between the two, so the relay can't read them.
- The PC and Krillspace have to be running for the phone to work (the work happens on the PC).

There are two ways. For most people **Cloudflare (free)** is easier.

---

## Option 1. Cloudflare (recommended, free plan)

### Before you start

- A Cloudflare account (free): https://dash.cloudflare.com/sign-up
- Your account's `workers.dev` address: if this is your first time, open https://dash.cloudflare.com/?to=/:account/workers-and-pages once. Cloudflare gives each account one address such as `yourname.workers.dev`, and it is created when you first open this page (shown under **Your subdomain**). You don't need to press **Create application**. The command in step 3 creates the server (Worker) from the settings in this folder (`wrangler.toml`).
- Node.js 18 or later on this PC (check with `node -v` in a terminal. If it's missing, install the LTS from https://nodejs.org)
- The code of this repository. With git:

  ```bash
  git clone https://github.com/hwRyu/krillspace.git
  ```

  Without git, choose **Code > Download ZIP** on GitHub and unzip it.

### 1) Go to this folder

```bash
cd krillspace/app/relay-cloudflare
```

### 2) Sign in to Cloudflare

```bash
npx wrangler login
```

This lets the terminal on this PC deploy to your account, so you need to do it once even if you are already signed in on the website. When the browser opens, sign in to Cloudflare and press **Allow** (the first time, it asks whether to download wrangler; answer `y`).

### 3) Deploy

```bash
npx wrangler deploy
```

If you get the error `You need a workers.dev subdomain` (code: 10063), you don't have the `workers.dev` address from "Before you start" yet. Open that page once and run the same command again. When it finishes it prints an address like this. This is your **relay server address**.

```
https://krillspace-relay.<your name>.workers.dev
```

### 4) Choose a token

The token is a password that lets only your PC attach to this relay. Make it long and hard to guess.

- Mac, Linux: `openssl rand -hex 24`
- Windows (PowerShell): `-join ((1..48) | % { '{0:x}' -f (Get-Random -Max 16) })`

Copy the output and store it on the server.

```bash
npx wrangler secret put RELAY_TOKEN
```

When it asks, paste the token you copied and press Enter.

### 5) Check it

Open the relay server address in a browser. If you see `Krillspace relay`, it works.

### 6) Enter it in Krillspace

1. Open **Settings > Mobile** in Krillspace.
2. Under **How to connect**, choose **Relay server**, enter the address (`https://krillspace-relay.<your name>.workers.dev`) and the token from step 4, and press **Save**. From now on only this relay is used, not Tailscale. Phones connected through Tailscale have to be connected again.
3. Press **Connect a phone**. The dot next to the relay server turns green (connected) and a QR code appears.
4. Scan the QR code with the phone's camera and Krillspace opens in its browser. The phone doesn't need Tailscale.
5. To add it to the home screen, do so from the page at this relay address. The home screen app on iPhone has to be connected once by entering the **connection code** shown below the QR code.
6. To get notifications on the phone, press the bell at the top of the **Work** tab. The relay address is https, so there is nothing else to set up. On iPhone you can turn them on only in the app added to the home screen, as in step 5.

### Cost

It is designed so that one person's use fits in Cloudflare's free plan (while the phone is idle, the server sleeps and uses no time). Cloudflare can change its limits and prices. You can see your usage in the dashboard under **Workers & Pages > krillspace-relay**.

### Changing or removing it

- To change the token, repeat step 4 and enter the new token with the pencil button under Settings > Mobile > Relay server in Krillspace.
- To update the relay after getting a new version of Krillspace, run `npx wrangler deploy` in this folder again (the token stays).
- To stop using it, remove the relay server in Krillspace and delete `krillspace-relay` in the Cloudflare dashboard (or run `npx wrangler delete`).

---

## Option 2. Your own server (Node)

If you have a server of your own, such as a VPS, you can run the Node version. The phone needs **https** (a domain and a certificate), so put a reverse proxy such as Caddy or nginx in front.

```bash
git clone https://github.com/hwRyu/krillspace.git
cd krillspace/app
npm install
KRILLSPACE_RELAY_TOKEN=<token> npm run relay -- --port 8790 --host 127.0.0.1
```

With Caddy, this in the configuration file (`Caddyfile`) is enough, and it gets the certificate for you.

```
relay.example.com {
  reverse_proxy 127.0.0.1:8790
}
```

In Krillspace, enter `https://relay.example.com` and the same token. Use something like systemd or pm2 to keep the server running.

---

## Security

- The **token** lets only your PC attach to this relay. If it leaks, change it as in step 4. The app keeps the token locked with this PC's OS key store.
- The relay **can't read your conversations.** The phone and the PC first connect with a one-time secret from the QR code (or connection code), and after that everything is end-to-end encrypted with device keys.
- The files of the phone web app are sent by the PC through the relay. The relay is in your account, so nobody else can change it.
- If you lose the phone, remove it from the list in Settings > Mobile in Krillspace. It is cut off immediately.

## When something doesn't work

| What you see | What to do |
| --- | --- |
| "The server refused the token" in Settings | Check that the token in the app is the same as the one you set with `wrangler secret put RELAY_TOKEN`. Once you correct it, it reconnects right away. |
| "Can't reach the server" in Settings | Check that the address is right and that it shows `Krillspace relay` in a browser. The app keeps retrying, at intervals of up to one minute. |
| "The PC is off or Krillspace is not running" on the phone | Check that the PC and Krillspace are running. If a phone has been connected before, the app attaches to the relay when it starts. |
| `RELAY_TOKEN is not set` | You haven't done step 4. |
