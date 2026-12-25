# Kalshi CLI

Search Kalshi markets, check your positions, and trade from your terminal. This unofficial client uses [Kalshi’s Predictions API](https://docs.kalshi.com/welcome) and has no runtime dependencies beyond Node.js.

**Demo is the default.** You can browse markets and preview limit orders without an account. Real-money trades require `--live`, `--submit`, and a typed confirmation.

## Quick start

Install [Node.js](https://nodejs.org/) 22 or newer with npm. Then run these commands in your terminal.

```sh
npm install -g https://github.com/vihaanshahh/kalshi-cli/archive/refs/tags/v0.1.0.tar.gz
kalshi markets --limit 5
```

Copy a ticker from the first column and replace `TICKER` below to preview buying one YES contract for up to 45¢.

```sh
kalshi market TICKER
kalshi buy TICKER yes --count 1 --price 0.45
```

Use `kalshi --help` to see all commands or `kalshi buy --help` for order options.

## Log in to demo

1. Sign in at [demo.kalshi.co](https://demo.kalshi.co). Under **Account & security → API Keys**, [create a key](https://docs.kalshi.com/getting_started/api_keys) and save its ID and downloaded file.
2. Keep the file outside your repository. On macOS or Linux, run `chmod 600 ~/Downloads/kalshi-demo.txt` using your actual file path.
3. Run `kalshi login`. Enter the key ID and the **file path** at the prompts. Never paste the private key contents into a command, chat, or GitHub issue.

```sh
kalshi login
kalshi balance
kalshi positions
kalshi orders --status resting
```

The CLI accepts unencrypted Ed25519 and RSA PEM keys. Login needs read access. Placing and canceling orders also requires trading access. For non-interactive login, use `kalshi login --key-id YOUR_ID --key-file ~/Downloads/kalshi-demo.txt`.

Login verifies access with a signed balance request before saving the ID and absolute file path in `~/.config/kalshi-cli/demo.json` (or under `$XDG_CONFIG_HOME`). The signing key stays in its original file. Moving it requires another login. `kalshi logout` removes the local profile. Revoke keys in Kalshi’s settings.

## Find a contract

Public market data and order previews work before login. Search looks for words across series titles, tickers, categories and tags, sorted by total volume. A series can contain many events and each event can have multiple tradable contracts.

```sh
kalshi search "bitcoin" --limit 5
kalshi markets --series KXBTC15M
kalshi markets --event EVENT_TICKER
kalshi market TICKER
kalshi book TICKER --depth 5
```

Replace `TICKER` with a market ticker from the first column of `kalshi markets`. Check the outcome, resolution rules, close time and price increments with `kalshi market`. The book shows the highest bids for each outcome first.

You can also paste a quoted Kalshi event URL into `--event`. The CLI extracts only the event ticker and ignores any order settings in the link. For example, this reads public production data.

```sh
kalshi markets --live --event 'https://kalshi.com/markets/kxpresperson/pres-person/kxpresperson-28' --limit 5
```

## Preview and submit

Trading supports $1 binary contracts. Use dollars for the outcome you select. A limit of `0.45` means 45¢ per contract. Prices accept up to four decimal places, subject to the market’s tick size. Counts accept up to two. Previews check the current market and show the amount at the limit before fees. They do not reserve a price or verify available funds.

```sh
# Preview only
kalshi buy TICKER yes --count 1 --price 0.45
kalshi buy TICKER no --count 2.50 --price 0.30 --tif ioc
kalshi sell TICKER yes --count 1 --price 0.55

# Send one demo order and check what happened
kalshi buy TICKER yes --count 1 --price 0.45 --submit
kalshi orders --status resting
kalshi order ORDER_ID
kalshi fills --ticker TICKER
kalshi positions

# Preview a cancellation, then send it to demo
kalshi cancel ORDER_ID
kalshi cancel ORDER_ID --submit
```

- Buys default to `--tif gtc` (good till canceled). Use `ioc` to cancel the unfilled remainder immediately or `fok` to require a complete immediate fill.
- Sells use reduce-only, immediate-or-cancel orders. Only an existing position can be reduced. Unfilled quantity will never rest on the book.
- Kalshi reports orders on the YES book. A NO buy at $0.30 becomes a YES ask at $0.70. A NO sell at $0.30 becomes a YES bid at $0.70. The preview shows both prices. See [order direction](https://docs.kalshi.com/getting_started/order_direction).
- If a submission times out, check `kalshi orders --json` and `kalshi fills` before trying again. Compare the reported client order ID. The CLI never retries a write automatically. Each new submission generates a new ID and may place a second order.

## Live trading

**Live orders use real money.** [Demo and production use separate keys](https://docs.kalshi.com/getting_started/api_environments). Create your live key at [Kalshi](https://kalshi.com/account/profile), protect the key file and log in separately.

```sh
kalshi login --live
kalshi balance --live
kalshi markets --live --limit 5
kalshi buy TICKER yes --count 1 --price 0.45 --live
```

The last command previews a live order. Sending a live order or cancellation requires **both** `--live` and `--submit` plus typing `LIVE` at the terminal prompt. Logging in to production never changes the default environment. Use `kalshi logout --live` to remove only the live profile.

## Output and troubleshooting

Add `--json` for machine-readable output with an `environment` field. Errors and interactive prompts go to stderr. For paginated lists, use `--limit N` and pass the returned `--cursor TOKEN` with the same filters. Market pages can be shorter than the limit because the CLI removes inactive contracts from the API’s open-market results. Use `kalshi COMMAND --help` for command options.

If [Kalshi rate-limits a read](https://docs.kalshi.com/getting_started/rate_limits), the CLI retries up to twice with a fresh signature. It leaves delays above five seconds to the caller. Order creation and cancellation are never retried automatically.

If login fails, check that you used the right key for demo or live, the file path is correct, and your system clock is synchronized.

To uninstall, use `npm uninstall -g kalshi-cli`. If you want to remove local profiles, run `kalshi logout` and `kalshi logout --live` first.

## Run from source

```sh
git clone https://github.com/vihaanshahh/kalshi-cli.git
cd kalshi-cli
npm test
node bin/kalshi.js --help
```

Tests run offline with generated keys and a mock exchange. To use your checkout as the `kalshi` command, run `npm link` from the project directory.
