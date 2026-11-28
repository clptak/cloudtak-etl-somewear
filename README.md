# etl-somewear

CloudTAK ETL: Somewear posts to the Layer's webhook; messages, waypoints, health and data events
go to Mission logs. Nothing runs in a browser or on a phone. Location events are ignored.

Waypoints are logged with their name, position and notes, and also sent as a map marker addressed
to the paired Mission.

## Waypoint markers

TAK Server only keeps a marker in a Mission if the sending Connection is subscribed to it. On the
Layer's Connection, add a Data Sync whose name matches the existing Mission **exactly**.

> **Warning:** in current CloudTAK, deleting a Data Sync, or turning its Mission Sync off, deletes
> the Mission itself from TAK Server, including a Mission that existed before. A name that does not
> match creates a new Mission.

The log entry is the record. A marker is best effort: a failure is logged and reported in the
response but does not make Somewear retry, and CloudTAK does not confirm that TAK Server kept it.

## Layer settings (Incoming > Environment)

| Setting | Meaning |
|---|---|
| WebhookUsername / WebhookPassword | What Somewear must send (Basic auth). Password of 20+ characters; everything is rejected until set |
| Pairs | Somewear workspace ID to Mission name or GUID. `MissionToken` only for password protected Missions. `Keywords` sets that pair's Mission Log keywords; empty means `#commslog` `#201` `#214`. A `Paused` pair accepts and discards its events: they are not delivered later |
| Workspaces | Labels for workspace IDs, offered by name when pairing. Delivery uses Pairs only |
| DryRun | Check Missions and report what would be written, writing nothing |

Create the Layer under a Connection (not as an Admin Layer). It needs the `mission:read` and
`mission-log:create` permissions, and the Connection needs access to each paired Mission's channels.

## AWS: incoming webhooks for a self-hosted CloudTAK

`deploy/webhooks.yml` adds the `<StackName>-api` and `<StackName>-role` exports that CloudTAK needs.
Deploy once per CloudTAK, as an AWS administrator:

```bash
aws cloudformation deploy --region us-east-1 --stack-name test-webhooks \
    --template-file deploy/webhooks.yml --capabilities CAPABILITY_IAM \
    --parameter-overrides CloudTAKStackName=test CloudTAKUserName=<user>
```

A Layer's webhook is the stack's `WebhookBaseUrl` followed by `/<Layer UUID>`. CloudTAK shows a
different address unless its API has `WEBHOOKS_URL` set to `WebhookBaseUrl`.

## Develop

```bash
npm install
npm run build && npm test && npm run lint
```

A message delivered twice by Somewear (after a failed response) can be logged twice.
