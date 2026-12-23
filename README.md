# Solar Forecast Bot

Serverless (AWS Lambda) automation that pulls a daily production forecast, live MPPT statistics, and grid-sensor uptime, then relays neatly formatted updates to Telegram twice per day. A lightweight HTTPS endpoint also listens for `/manual_run` to run the full workflow, `/mppt_totals` to fetch the latest MPPT totals on demand, and `/uptime` to report grid availability.

## Daily Flow

- **Forecast** data comes from [forecast.solar](https://forecast.solar/); multiple field orientations are aggregated when both east/west strings are active.
- **Device statistics** are fetched from Tuya-powered MPPT controllers and summarised (current, voltage, state-of-charge estimate, instantaneous power, daily totals, and deltas).
- **Uptime stats** are calculated from Tuya operation logs for the grid sensor's door-contact signal to determine online/offline time.
- **Storage**: each run persists forecast snapshots and MPPT stats to DynamoDB tables for historical comparison.
- **Delivery**: the results are formatted into emoji-friendly blocks and posted to the configured Telegram chat.
- **Schedules**: CloudWatch cron triggers fire the `morning` Lambda at 04:00 UTC (07:00 Kyiv), the `evening` Lambda at 19:00 UTC (22:00 Kyiv), and `uptimeStats` at 19:00 UTC (22:00 Kyiv).

### Telegram Output Examples

```text
#forecast
📅 2025-10-03: 2.3 kWh
📅 2025-10-04: 2.3 kWh
🔄 Req/h left: 3
(#south_only)
```

```text
#mppt_totals
⚡ Current: 2.5 A
🔋 Voltage: 52.9 V (62%)
🔌 Power: 147.5 W
🔢 (53.5 + 43.1 + 47.7 + 3.2)
📈 Total: 2120.6 kWh
📊 Today: 4.6 kWh
🔢 (1.6 + 1.6 + 1.4 + 0.0)
```

```text
#uptime
⚡ Power Status Report

Duration: 24 hours

🟢 Online:  22 hours (91.67%)
🔴 Offline: 2 hours (8.33%)
```

> ℹ️ The SOC data is a voltage-derived estimate tuned for a 4S LiFePO₄ pack. If the measured voltage drops below the reference table the bot falls back to `❌ SOC: -1 %` to signal the value is unreliable.

## Project Structure

```text
src/
  app/                # Lambda orchestration + manual webhook handler
  config/             # Environment variable loader
  integrations/       # External API clients (forecast.solar, Telegram, Tuya)
  persistence/        # DynamoDB repositories
  services/           # Domain logic: forecast + device stats, formatters, types
handler.ts            # Lambda exports (scheduled + manual HTTP endpoint proxies)
serverless.yml        # Infrastructure definition (cron + manual-run API)
```

## Configuration

| Variable                                | Description                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `TELEGRAM_TOKEN`                        | Bot token issued by BotFather.                                                                                   |
| `TELEGRAM_CHAT_ID`                      | Numeric chat ID that receives messages.                                                                          |
| `LAT` / `LON`                           | Plant coordinates sent to forecast.solar.                                                                        |
| `SOUTH_ONLY`                            | Set to `'true'` to fetch only south-facing string data (disables east/west strings) and reduce API request usage |
| `FORECAST_TABLE_NAME`                   | Injected by Serverless; no manual change required.                                                               |
| `DEVICE_STATS_TABLE_NAME`               | Injected by Serverless.                                                                                          |
| `TUYA_ACCESS_ID` / `TUYA_ACCESS_SECRET` | Tuya cloud credentials.                                                                                          |
| `TUYA_DEVICE_ID`                        | Comma-separated Tuya device IDs.                                                                                 |
| `TUYA_GRID_SENSOR_DEVICE_ID`            | Tuya device ID for the grid sensor used by uptime reporting.                                                     |
| `TUYA_ENDPOINT`                         | Tuya API base URL.                                                                                               |

Populate these values in your shell (for local runs) or provide them to the Serverless deployment environment (e.g. via `.env` + `aws-vault`, CI secrets, or AWS Parameter Store).

## Running Locally

```bash
sls invoke local -f <morning|evening|manualRun --path payload.json>
```

```json
// payload.json
{
  "body": "{\"message\":{\"chat\":{\"id\":<TELEGRAM_CHAT_ID>},\"text\":\"/mppt_totals\"}}"
}
```

The local run will send real Telegram messages; ensure you point to a test chat before experimenting.

## Deploying

1. Install the Serverless CLI and configure AWS credentials with rights to deploy Lambda, API Gateway, and DynamoDB tables.
2. Ensure the required environment variables are available to `serverless deploy` (for example, by exporting them in your shell or using a `.env` file consumed by your tooling).
3. Deploy:

   ```bash
   serverless deploy
   ```

4. Copy the API Gateway URL emitted for the `manualRun` function (e.g. `https://xxxx.execute-api.eu-central-1.amazonaws.com/dev/manual-run`).
5. Register the Telegram webhook so `/manual_run` commands reach the manual endpoint:

   ```bash
   curl --request POST \
     --url https://api.telegram.org/bot${TELEGRAM_TOKEN}/setWebhook \
     --header 'content-type: application/json' \
     --data '{"url":"https://xxxx.execute-api.eu-central-1.amazonaws.com/dev/manual-run"}'
   ```

6. In Telegram, message `/manual_run` (full forecast + device stats), `/mppt_totals` (device totals only), and `/uptime` (grid uptime) to confirm the webhook works as expected.
7. Optionally, add both commands to your bot's command list using BotFather:
   - Open a chat with [BotFather](https://t.me/botfather) in Telegram.
   - Send `/mybots`, select your bot, then choose "Edit Commands".
   - Add `/manual_run - Trigger an immediate update`, `/mppt_totals - Fetch the latest device totals`, and `/uptime - Report grid uptime`.

## Manual deployment from GitHub Actions

The **Deploy to AWS** workflow is manual only. It deploys the existing
`dev` stack in `eu-central-1` from `master`, after a successful TypeScript
typecheck. Merging a pull request does not automatically deploy.

### One-time setup

1. In GitHub, create the environment `dev` (Settings → Environments).
   Restrict deployment branches to `master`.
2. In AWS IAM, configure the GitHub OIDC identity provider
   `https://token.actions.githubusercontent.com` with audience `sts.amazonaws.com`
   if it does not exist. Create a deployment role with a trust policy like
   the following (replace ACCOUNT_ID):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": {
         "Federated": "arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com"
       },
       "Action": "sts:AssumeRoleWithWebIdentity",
       "Condition": {
         "StringEquals": {
           "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
           "token.actions.githubusercontent.com:sub": "repo:val-fom/solar-forecast:environment:dev"
         }
       }
     }]
   }
   ```

   Grant this role the deployment permissions needed by the existing
   Serverless stack, including CloudFormation, deployment S3 bucket, Lambda,
   API Gateway, EventBridge, DynamoDB, CloudWatch Logs and scoped IAM role
   management/pass-role as required. Review the permissions against the
   actual stack; the Lambda execution role alone is insufficient.
3. In the GitHub `dev` environment, set the variable
   `AWS_DEPLOY_ROLE_ARN` to the deployment role ARN.
4. Add these environment secrets with the values from the existing local
   deployment configuration. Do not commit the local `.env` or print secrets:

   - `SERVERLESS_ACCESS_KEY` (Serverless Framework v4 key for the existing org)
   - `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`
   - `LAT`, `LON`, `SOUTH_ONLY`
   - `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET`, `TUYA_DEVICE_ID`,
     `TUYA_GRID_SENSOR_DEVICE_ID`, `TUYA_ENDPOINT`
   - `DEYE_APP_ID`, `DEYE_APP_SECRET`, `DEYE_EMAIL`, `DEYE_PASSWORD`,
     `DEYE_DEVICE_SN`

   All are required in CI to avoid deploying an incomplete bot.

### Run a deployment

Open Actions → Deploy to AWS → Run workflow, select `master`, and run.
The workflow installs dependencies, checks TypeScript, obtains temporary AWS
credentials using OIDC, and runs Serverless Framework v4 against the existing
stage. Concurrent deployments are serialized. Verify the Telegram `/solar`
command after the first successful deployment.

## Useful References

- [Serverless schedule event docs](https://www.serverless.com/framework/docs/providers/aws/events/schedule/)
- [Telegram Bot API](https://core.telegram.org/bots/api)
- [forecast.solar API](https://forecast.solar/)


## Combined solar report (Deye + Tuya)

The Telegram command `/solar` combines the MakeSkyBlue MPPT controllers
configured under `TUYA_DEVICE_ID` with the PV inputs of the Deye hybrid
inverter. The existing `/mppt_totals` and other commands are unchanged.

Deye environment variables:

- `DEYE_APP_ID`, `DEYE_APP_SECRET`: application credentials created at
  <https://developer.deyecloud.com> (Application, data center Europe).
- `DEYE_EMAIL`, `DEYE_PASSWORD`: the DeyeCloud account that owns the station.
  The password is only sent to Deye as a lowercase SHA-256 digest.
- `DEYE_DEVICE_SN`: serial number of the **inverter** (device type
  `INVERTER`), not the `COLLECTOR` data logger. It is shown on the device
  page in the Deye Cloud app and in `POST /v1.0/station/listWithDevice`.
- `DEYE_STATION_TIME_ZONE` (optional): IANA zone of the station as set in the
  Deye app; defaults to `Europe/Kyiv`. Set it as a **variable** (not a secret)
  of the GitHub `dev` environment; the deploy workflow forwards it. Deye's daily counters reset at midnight
  in that zone, so set the station's time zone to Kyiv in the app (or put its
  zone here) to keep "Today" aligned.

Never commit these values. Data is read with
`POST /v1.0/device/latest` (`deviceType: INVERTER`) from the EU data center
(`eu1-developer.deyecloud.com`); the endpoint is fixed in code.

### Deye access token

`POST /v1.0/account/token?appId=…` returns an access token valid for about
60 days (`expiresIn` is in seconds). Repeated logins do not invalidate earlier
tokens. The token is cached in the existing DynamoDB table under an opaque
`deyeToken#<key>` partition (an HMAC of the API origin, app ID and account,
so changing any of them never reuses another account's token). The row is
overwritten on renewal, so only the current token is kept; it is renewed a
week before it expires. A new token is cached once the telemetry call was accepted by Deye
(before the sample is validated), so a rejected token is never stored and an
unusable sample does not force another login. If the API
answers with an auth error (codes 2101017, 2101019, 2101025 or HTTP 401, for
example after a password reset) the client logs in again once and retries.
Rate-limit codes (1001001, 2101002, 2101010, 2101045) are reported in Telegram
and the last cached sample is shown instead.

### Timeouts and redirects

Every Deye request (including reading its body) is limited to 6 s and the
whole Deye HTTP step to 12 s; DynamoDB calls for the Deye token and cache are
limited to 2 s each (at most four per report). The worst case stays well
inside the 28 s Lambda timeout set in `serverless.yml`, so a slow Deye cloud
still lets `/solar` send the cached report. Errors from the Deye path are
logged without their message text, since upstream responses could echo a
token. The Deye credentials are injected only into `morning`, `evening` and
`manualRun`, not into `uptimeStats`. Redirects
are refused, so the login body is never sent to another host.

Keep `TUYA_DEVICE_ID` aligned with the MPPT controllers included in the report.
The compact `/solar` output lists each controller in configuration order
(currently four). An inactive controller can remain configured at 0 W if
its lifetime counter is readable. Removing it also removes its historical
production from the dynamically summed `Total` until that history is
accounted for separately.

Important accounting notes:

- Combined PV power = configured Tuya MPPT powers + Deye `TotalDCInputPower`
  (the strings connected to the Deye, currently the terrace string on PV1).
- Combined daily PV energy = current Tuya yesterday-snapshot deltas +
  Deye `PVDailyPowerGenerationActive`. Tuya deltas approximate "today" rather
  than necessarily resetting at local midnight; treat as provisional.
- Deye `PVCumulativePowerGenerationActive` counts only the Deye's own PV
  inputs and only since it was installed. It is **not** lifetime production
  for the entire installation; keep retired Growatt/MPPT history separately.
- The house load, grid and battery values from Deye must not be added to PV
  generation. Some external MPPT energy enters the common battery bus.
- `BatteryPower` was observed positive while the battery discharged (station
  `dischargePower` matched it). Verify the sign again while charging.
- Check the Deye `collectionTime`: cloud data can be delayed. The station's
  time zone in the Deye app may differ from Kyiv; daily counters reset at
  the station's local midnight.

The `/solar` report is available on demand and is also sent in the morning and evening scheduled runs. The legacy `/mppt_totals` command remains available. Each solar report saves Tuya samples as legacy `deviceStats` records and Deye samples under the `deyeStats#<deviceSn>` partition key in the existing DynamoDB table. The Deye counters and timestamps are stored for future historical analysis; a historical reporting command is not yet implemented. Older `growattStats#…` records remain stored but are no longer read.

Tuya daily generation is matched by device ID against the latest snapshot from the previous UTC day. A missing baseline or decreasing counter is omitted rather than being reported as negative generation. This baseline is not a precise Kyiv-local midnight measurement, and Deye's daily counters can reset at a different day boundary.

### Compact /solar output

The report follows the previous `/mppt_totals` style, with Deye PV
generation appended as the final component in both breakdowns:

```text
#solar
⚡ Current: 9.7 A
🔋 Voltage: 54.2 V (100%)
🔌 Power: 526.0 W
🔢 (100.6 + 160.3 + 0.0 + 51.1 + 214.0)
📈 Total: 5845.1 kWh
📊 Today: 0.8 kWh
🔢 (0.1 + 0.2 + 0.0 + 0.1 + 0.4)
```

Current combines the measured external MPPT battery-side currents and
Deye PV power divided by battery bus voltage. It is an estimate of
solar generation expressed as battery-side current, not net battery
charging current or a sum of PV string currents. Battery voltage prefers
the live Tuya reading, falling back to Deye; the displayed SOC is the
same voltage-derived estimate used by /mppt_totals.

Deye samples are reused from DynamoDB for five minutes after retrieval
to avoid unnecessary API calls. On API failure, the
latest successfully parsed sample for the configured inverter is used even
if older than one hour. Cloud telemetry may itself be delayed. Cache hits do not create duplicate samples.
Measurement freshness is calculated from the Deye `collectionTime` (a Unix
timestamp in seconds), not cache retrieval time. One status line shows
measurement age in seconds (e.g. `🕒 Deye data: 183 s old (cached)`). The
cached and stale labels are combined when both apply. Measurements at least five minutes old
are marked stale. Unknown or future measurement times are flagged; their daily
energy is excluded, as is daily energy measured on a previous Kyiv-local day.
API failures display a sanitized diagnostic without exposing credentials.

Concurrent invocations are not protected by a distributed lock.

Total is the sum of currently configured MPPT lifetime counters and
Deye PV lifetime production. Missing provider data produces a sum of known contributions marked
`(partial)`. An em dash is used when no contribution is known. Missing daily
baselines are shown as an em dash in the breakdown. House and grid telemetry are not
displayed but Deye samples (including load and grid power) remain stored in DynamoDB.

### Estimated net battery power (legacy Growatt helper)

This helper was written for the Growatt `pBat` convention and is not wired
to Deye. The battery estimate helper is kept for future diagnostics, but the
compact `/solar` report does not display net battery power.
The calculation is an **estimate**, not a BMS measurement:

`Net battery (W) ≈ MakeSkyBlue DC power (W) − Growatt pBat (W)`

For Growatt SPF, `pBat` uses the hardware convention **positive =
battery discharge; negative = charging**. Thus a positive net estimate
means charging. For example, external MPPT = 210.2 W and `pBat = -38 W`
yield 248.2 W *estimated* net charging, not 172.2 W. The apparent
agreement of 172.2 W with a separate BMS reading does not verify the
sign convention. Confirm it against measurements if the Growatt API
uses different semantics.

The estimate assumes the external MPPT controllers feed the same battery
DC bus and that the samples are nearly simultaneous. Conversion losses,
other DC loads and delayed cloud telemetry cause differences from actual
BMS/shunt measurements. No extra API call or CW24 integration is
introduced.
