# codex-banked-apply

Preview and apply a banked Codex reset through an already-running shared Codex
app-server (eg. just have chatgpt app open).

The CLI does not read Codex auth files, call private ChatGPT HTTP endpoints, or
start an app-server. It communicates with the app-server socket under
`CODEX_HOME` (default: `~/.codex`).

## Usage

Preview available banked resets:

```sh
npx codex-banked-apply
```

Apply the next available banked reset (the one that will expire the soonest):

```sh
npx codex-banked-apply --confirm
```

The apply command prints its idempotency key before sending the request. If the
connection fails after that point and the outcome is unknown, retry with the
same key—even if the available balance is now zero:

```sh
npx codex-banked-apply --retry the-printed-key
```

## Requirements

- Node.js 18 or newer.
- An already-running shared Codex app-server listening at
  `$CODEX_HOME/app-server-control/app-server-control.sock`.
- ChatGPT authentication in that app-server.

The Codex app-server documents `account/rateLimits/read` and
`account/rateLimitResetCredit/consume` in its
[official reference](https://learn.chatgpt.com/docs/app-server#8-earned-rate-limit-resets-chatgpt).
