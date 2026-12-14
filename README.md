# Identity Project Status

Live dashboard for the Identity Project on Paseo Next v2 and Polkadot: personhood, usernames, device names and
the apps built on them, read **only from People and Asset Hub**. It calls no backend.

## What it shows

Each network shows only what is live on it; the footer lists the rest.

| section | metrics | storage |
| --- | --- | --- |
| Personhood | full people, lite people, proof-of-ink candidates, game players, score participants | `People::CounterForKeys`, `PeopleLite::CounterForLitePeople`, `ProofOfInk::Candidates`, `Game::Players`, `Score::Participants` |
| Names | usernames, reserved usernames, device names, dotNS names of full people, named accounts | `Resources::UsernameOwnerOf`, `Resources::ReservationOf`, `DotnsGateway::LiteLabelOwner`, `DotnsGateway::AliasRegistration`, `DotnsGateway::AccountNames` |
| Apps | consumers, notification registrations, aliases bound to accounts | `Resources::Consumers`, `Resources::NotificationRegistrationByAlias`, `PeopleLite::AliasToAccount`, `People::AliasToAccount`, `AliasAccounts::AliasToAccount` |
| Daily active | statement-store users (People), gas claimants (Asset Hub), per UTC day | `Resources::StatementStoreAllowances`, `Pgas::ClaimedGasAliases` |
| Per hour | new lite people, new device names, new full people | the counters above, and `DotnsGateway::AttestationAllowance` |
| Attesters | device names per attester, allowance left | `AttestationAllowance` on both chains |

Every metric card shows its total. Metrics with history also show new entries per day over the window, as a bar chart.

## How it reads the chain

- **Counters** are read at every hour and day boundary, all in one batched `state_queryStorageAt` per boundary.
- **Maps** are counted key by key (one RPC per 1000 keys): at the head, and at each day boundary for the metrics that have a chart.
- **Daily active** comes from two maps that start their key with the day number, big-endian and unhashed. The keys under one day's prefix, read at the block where that day ends, are that day's claimants. The maps keep only the last few days, but the history can still be read from past blocks.
- **Device names per hour** come from `AttestationAllowance`: each device name spends one unit of its attester's allowance. The drop between two blocks therefore counts the names registered between them, exactly. A top-up hides that hour's spend, and the chart marks the hour with ▲.
- **Windows** are UTC hours and days, and the last one runs to the finalized head. The page finds each boundary's block by searching on `Timestamp::Now`.
- **Caching**: finalized history never changes, so every read at a past block is cached in `localStorage`. A first visit takes about a minute per network; later visits only read what is new.

The RPC endpoints must serve historical state (archive nodes).

## Configuration

[`environments.json`](./environments.json) lists the networks. Each entry takes:

| field | meaning |
| --- | --- |
| `id`, `name`, `network` | tab id (also `?network=<id>`), label, badge |
| `people`, `assetHub` | WSS endpoints, tried in order |
| `days`, `hours` | how far back the daily and hourly charts go (default 30 and 48) |
| `labels` | `{ "<ss58 address>": "name" }`, shown next to attesters |

## Run locally

```
python3 -m http.server 8080
```

Then open http://localhost:8080. No build and no dependencies. `npm test` runs the hashing and decoding
tests (Node 22). Metrics are declared in `js/stats.js` (`METRICS`, `ACTIVITY`): adding one is a line there.

## Deploy

`.github/workflows/deploy.yml` builds `dist/` and publishes it to Bulletin with dotNS, using the public
[`bulletin-deploy`](https://www.npmjs.com/package/bulletin-deploy) CLI:

- A push to `main` deploys `identity-status` on Paseo Next v2 (`paseo.li`).
- A PR deploys a preview, `identity-status-prNN`, on Previewnet.

It needs a `DOTNS_MNEMONIC` repository secret: the account that owns or registers the dotNS name. Without the
secret, the deploy step is skipped. To deploy by hand:

```
npm test && mkdir -p dist && cp -r index.html environments.json css js dist/
MNEMONIC="..." npx bulletin-deploy --js-merkle --env paseo-next-v2 dist identity-status
```
