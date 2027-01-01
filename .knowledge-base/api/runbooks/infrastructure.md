# Infrastructure Troubleshooting

Covers Valkey, SeaweedFS / S3 (storage), ClamAV (antivirus), and email (unwired).

Local services in `docker-compose.yaml` run on the Compose bridge network and publish their ports on `127.0.0.1` only, so they are reachable from this machine, not the LAN. Connect through `localhost:<port>`. A stack started before this change (host networking) must be recreated: `docker compose up -d --force-recreate`. `apps/api/src/test/docker-compose.test.ts` fails on `network_mode: host` or a port without the `127.0.0.1` prefix.

## Valkey

### Symptoms

- Rate limiting not working
- Session reads returning empty
- `EHOSTUNREACH` or `ECONNREFUSED` in logs

### Diagnosis

```bash
valkey-cli -u $VALKEY_URL ping
# Expect: PONG
```

### Fixes

| Problem                    | Fix                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wrong `VALKEY_URL`         | Update in Coolify env → redeploy                                                                                                                                                                                   |
| Valkey container down      | Restart Valkey service in Coolify                                                                                                                                                                                  |
| Container network mismatch | Put API and Valkey on same Coolify network                                                                                                                                                                         |
| Import-time connection     | Move `ioredis` client init to lazy getter — never connect at import (see `apps/api/src/lib/server/api/databases/valkey/valkey.service.ts`, which already lazily instantiates the client on first `.valkey` access) |

---

## SeaweedFS / S3 (Storage)

### Symptoms

- File uploads failing
- Images not serving

### Diagnosis

```bash
curl -s -o /dev/null -w '%{http_code}\n' --aws-sigv4 aws:amz:us-east-1:s3 \
  -u "$STORAGE_ACCESS_KEY:$STORAGE_SECRET_KEY" "$STORAGE_URL/"
# Expect: 200 (403 means the credentials do not match an identity in s3-config.json)
```

Check both buckets exist and `PROJECT_NAME` / `ENVIRONMENT` match the bucket names (built by
`buildBucketName` in `apps/api/src/lib/server/api/storage/storage.buckets.ts` as
`<PROJECT_NAME>-<public|private>-<ENVIRONMENT>`). `pnpm storage:setup` defaults `ENVIRONMENT` to
`development`, so pass it the API's value for any other Environment.

### Fixes

| Problem                                   | Fix                                                                                                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Wrong `STORAGE_*` vars                    | Verify `STORAGE_HOST`, `STORAGE_PORT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`                                                              |
| API exits at startup with a storage error | Storage is unreachable or the credentials cannot create or read the buckets. The API does not serve until storage answers                      |
| Bucket not found                          | Restart the API, or run `pnpm storage:setup` (either creates `<PROJECT_NAME>-public-<ENVIRONMENT>` and `<PROJECT_NAME>-private-<ENVIRONMENT>`) |
| Public files return 403                   | Grant `Read:<public-bucket>` to the `anonymous` identity in `docker/seaweedfs/s3-config.json`, then restart SeaweedFS                          |
| `STORAGE_SSL=false` in prod               | If storage is behind HTTPS, set `STORAGE_SSL=true`                                                                                             |

---

## ClamAV (Antivirus)

Uploads are scanned on their final bytes, after any resize and before they reach storage, when
`ANTIVIRUS_ENABLED` is on (it defaults to `false`). The API talks to a clamd daemon at
`CLAMAV_HOST`:`CLAMAV_PORT`, and the connection opens on the first scan. Locally, clamd is the
`clamav` service in `docker-compose.yaml`.

The upload path fails closed: while scanning is on, an upload is refused if the scanner errors or
returns no verdict (for example a clamd read timeout), so a clamd outage stops uploads.

### Symptoms

- Uploads failing with 503 `File could not be scanned for viruses`
- Uploads failing with 422 `File rejected: virus detected`
- Stored objects with no `scan-status` tag
- `Failed to initialize ClamAV scanner` or `Error scanning stream` in logs

### Diagnosis

```bash
printf 'nPING\n' | nc -w 2 "$CLAMAV_HOST" "$CLAMAV_PORT"
# Expect: PONG
```

### Fixes

| Problem                           | Fix                                                                                                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 503 on every upload               | clamd is down or unreachable. Check `CLAMAV_HOST` / `CLAMAV_PORT` and the clamd container. A freshly started clamd takes a while to load its signatures before it answers                                              |
| 422 on an upload                  | Working as intended: clamd flagged the file, and the signature name is in the response and the logs. Nothing was stored                                                                                                |
| Objects have no `scan-status` tag | `ANTIVIRUS_ENABLED` is off, or was when the object was stored. Set it to `true` and redeploy; objects already stored are not backfilled. Tagging can also fail after the write, which leaves a scanned object untagged |
| Object tagged `scan-status=error` | The storage webhook re-scan could not reach a verdict. Unlike the upload path, it leaves the object in place, so check clamd and review the object                                                                     |

---

## Email — useSend in production, Mailpit locally

`MAILER_TRANSPORT` picks the transport. `mailpit` (the default) posts to the Mailpit inbox in the
local stack. `unsend` sends through useSend (formerly Unsend) by calling its HTTP API directly
(`POST {USESEND_BASE_URL}/api/v1/emails`, no SDK), in
`apps/api/src/lib/server/api/mail/usesend-mailer.service.ts`. Its variables are in
[Environment Configuration](./environment-config.md#email).

- **One email per recipient**, with a plain-text part alongside the HTML. Both transports send it.
- **Failures**: a request that fails, a timeout (408), rate limiting (429) and a server error (5xx) are
  retried, up to 3 attempts, after 250 ms and then 500 ms. Any other refusal (a bad key, a sender on an
  unverified domain, an invalid email) fails at once, since it would be refused again. A recipient that
  fails does not stop the others; once all have been tried, the first failure is re-thrown to the caller.
  What the caller does with it is in the [IAM runbook](../services/iam/runbook.md).
- **No duplicates on retry**: every attempt for one message and recipient carries the same
  `Idempotency-Key`.
- **Logs**: one entry per attempt, `useSend email sent` (info) or `useSend email failed` (warn), with
  `userId`, `template`, `attempt` and, on failure, `error` (`code: message`), plus the HTTP `status` when
  useSend answered. `userId` is `null` for a
  recipient with no account. Never the recipient's address, the email body or the API key: anything shaped
  like an address in `error` reads `[email]`, and so does the error handed to the caller for a refused send.
  To trace a recipient, see the [IAM runbook](../services/iam/runbook.md).

## Related

- [Environment Configuration](./environment-config.md)
- [Deployment](./deployment.md)
