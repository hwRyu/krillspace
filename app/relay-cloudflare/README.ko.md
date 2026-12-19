# Krillspace 폰 중계 서버 만들기

[English](README.md)

Krillspace는 원래 **Tailscale** 안에서만 폰을 연결합니다. 폰에 Tailscale을 깔기 어렵거나 Tailscale 없이 밖에서 쓰고 싶으면, **내 계정으로 작은 중계 서버**를 하나 띄우고 그 주소와 토큰을 앱에 넣으면 됩니다.

- 중계 서버는 **내 것**입니다. Krillspace가 운영하는 서버는 없고, 앱은 내가 넣은 주소와 토큰만 씁니다.
- 중계 서버는 폰과 PC 사이에서 **잠긴 메시지를 나르기만** 합니다. 대화·채팅·노트 내용은 폰과 PC 사이에서 종단간 암호화되어 있어 중계 서버는 읽을 수 없습니다.
- PC와 Krillspace가 켜져 있어야 폰에서 쓸 수 있습니다(일은 PC에서 돌아갑니다).

방법은 두 가지입니다. 대부분은 **Cloudflare(무료)** 쪽이 쉽습니다.

---

## 방법 1. Cloudflare에 띄우기(추천, 무료 요금제)

### 준비

- Cloudflare 계정(무료): https://dash.cloudflare.com/sign-up
- 계정의 `workers.dev` 주소: 처음이면 https://dash.cloudflare.com/?to=/:account/workers-and-pages 를 한 번 엽니다. Cloudflare는 계정마다 `내이름.workers.dev` 같은 주소를 하나 주는데, 이 화면을 처음 열 때 생깁니다(화면의 **Your subdomain**에 보입니다). **Create application**은 누르지 않아도 됩니다. 서버(Worker)는 아래 3)의 명령이 이 폴더의 설정(`wrangler.toml`)대로 만듭니다.
- 이 PC에 Node.js 18 이상(터미널에서 `node -v`로 확인. 없으면 https://nodejs.org 에서 LTS를 깝니다)
- 이 저장소의 코드. git이 있으면:

  ```bash
  git clone https://github.com/hwRyu/krillspace.git
  ```

  git이 없으면 GitHub 쪽에서 **Code > Download ZIP**으로 받아 풉니다.

### 1) 이 폴더로 이동

```bash
cd krillspace/app/relay-cloudflare
```

### 2) Cloudflare에 로그인

```bash
npx wrangler login
```

이 PC의 터미널이 내 계정에 서버를 올릴 수 있게 허락하는 단계라, 사이트에 이미 로그인했어도 한 번 해야 합니다. 브라우저가 열리면 Cloudflare에 로그인하고 **Allow**를 누릅니다(처음이면 wrangler를 받을지 물으니 `y`).

### 3) 올리기

```bash
npx wrangler deploy
```

`You need a workers.dev subdomain`(code: 10063) 오류가 나면 준비의 `workers.dev` 주소가 아직 없는 것입니다. 그 화면을 한 번 열고 같은 명령을 다시 실행합니다. 끝나면 이런 주소가 나옵니다. 이것이 **중계 서버 주소**입니다.

```
https://krillspace-relay.<내 이름>.workers.dev
```

### 4) 토큰 정하기

토큰은 내 PC만 이 중계에 붙게 하는 비밀번호입니다. 길고 맞히기 어렵게 만듭니다.

- 맥·리눅스: `openssl rand -hex 24`
- 윈도우(PowerShell): `-join ((1..48) | % { '{0:x}' -f (Get-Random -Max 16) })`

나온 글을 복사해 두고 서버에 넣습니다.

```bash
npx wrangler secret put RELAY_TOKEN
```

물으면 복사한 토큰을 붙여 넣고 Enter를 누릅니다.

### 5) 확인

브라우저로 중계 서버 주소를 열어 `Krillspace relay`가 보이면 됩니다.

### 6) Krillspace에 넣기

1. Krillspace에서 **설정 > 모바일**을 엽니다.
2. **연결 방법**에서 **중계 서버**를 고르고, 주소(`https://krillspace-relay.<내 이름>.workers.dev`)와 4)의 토큰을 넣고 **저장**을 누릅니다. 이제부터 Tailscale 대신 이 중계 서버만 씁니다. Tailscale로 이어 둔 폰은 다시 연결해야 합니다.
3. **폰 연결하기**를 누릅니다. 중계 서버 옆의 점이 초록색(연결됨)이 되고 QR 코드가 뜹니다.
4. 폰 카메라로 QR을 찍으면 폰 브라우저에 Krillspace가 열립니다. 폰에 Tailscale이 없어도 됩니다.
5. 홈 화면에 추가하려면 이 중계 주소의 페이지에서 추가합니다. 아이폰의 홈 화면 앱은 처음 한 번 QR 아래의 **연결 코드**를 넣어 잇습니다.
6. 폰 알림을 받으려면 **작업** 탭 위쪽의 종 모양을 눌러 켭니다. 중계 주소는 https라 따로 할 일이 없습니다. 아이폰은 5)처럼 홈 화면에 추가한 앱에서만 켤 수 있습니다.

### 요금

개인 한 명이 쓰는 정도는 Cloudflare 무료 요금제 안에서 쓸 수 있게 만들었습니다(폰이 쉬는 동안은 서버도 잠들어 시간을 쓰지 않습니다). 한도와 요금은 Cloudflare가 바꿀 수 있으니 대시보드의 **Workers & Pages > krillspace-relay**에서 쓴 양을 볼 수 있습니다.

### 고치거나 지우기

- 토큰을 바꾸려면 4)를 다시 하고, Krillspace의 설정 > 모바일 > 중계 서버에서 연필 단추로 새 토큰을 넣습니다.
- Krillspace를 새로 받은 뒤 중계 서버도 새로 올리려면 이 폴더에서 `npx wrangler deploy`만 다시 합니다(토큰은 그대로 남습니다).
- 그만 쓰려면 Krillspace에서 중계 서버를 지우고, Cloudflare 대시보드에서 `krillspace-relay`를 지웁니다(또는 `npx wrangler delete`).

---

## 방법 2. 내 서버에 띄우기(Node)

VPS 같은 내 서버가 있으면 Node판을 띄울 수 있습니다. 폰이 열 수 있게 **https**(도메인과 인증서)가 필요하므로 앞에 Caddy·nginx 같은 리버스 프록시를 둡니다.

```bash
git clone https://github.com/hwRyu/krillspace.git
cd krillspace/app
npm install
KRILLSPACE_RELAY_TOKEN=<토큰> npm run relay -- --port 8790 --host 127.0.0.1
```

Caddy를 쓰면 설정 파일(`Caddyfile`)에 이렇게 두면 인증서까지 알아서 받습니다.

```
relay.example.com {
  reverse_proxy 127.0.0.1:8790
}
```

Krillspace에는 `https://relay.example.com`과 같은 토큰을 넣습니다. 서버가 계속 돌게 하려면 systemd·pm2 같은 것으로 띄웁니다.

---

## 안전

- **토큰**은 내 PC만 이 중계에 붙게 합니다. 토큰이 새면 4)로 바꿉니다. 앱은 토큰을 이 PC의 OS 키 저장소로 잠가 둡니다.
- 중계는 **대화 내용을 읽을 수 없습니다.** 폰과 PC는 QR(또는 연결 코드)의 일회용 비밀로 처음 잇고, 그 뒤에는 기기 키로 종단간 암호화합니다.
- 폰 웹 앱 파일은 PC가 중계를 거쳐 줍니다. 중계 서버는 내 계정의 것이므로 다른 사람이 바꿀 수 없습니다.
- 폰을 잃어버리면 Krillspace의 설정 > 모바일 목록에서 그 폰을 지웁니다. 바로 끊깁니다.

## 잘 안 될 때

| 보이는 것 | 할 것 |
| --- | --- |
| 설정에서 "서버가 토큰을 받지 않았습니다" | 앱의 토큰과 `wrangler secret put RELAY_TOKEN`으로 넣은 토큰이 같은지 봅니다. 고쳐 넣으면 바로 다시 붙습니다. |
| 설정에서 "서버에 닿지 않습니다" | 주소가 맞는지, 브라우저로 열어 `Krillspace relay`가 보이는지 봅니다. 앱은 1분 간격까지 늘려 가며 계속 다시 시도합니다. |
| 폰에서 "PC가 꺼져 있거나 Krillspace가 실행 중이 아닙니다" | PC와 Krillspace가 켜져 있는지 봅니다. 연결한 폰이 있으면 앱이 켜질 때 중계에 붙습니다. |
| `RELAY_TOKEN is not set` | 4)를 하지 않았습니다. |
