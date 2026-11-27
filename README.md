# etl-somewear

CloudTAK ETL: Somewear posts to the Layer's webhook; messages, health and data events go to
Mission logs and waypoints go to Missions. Nothing runs in a browser or on a phone.

## Layer settings (Incoming > Environment)

| Setting | Meaning |
|---|---|
| WebhookUsername / WebhookPassword | What Somewear must send (Basic auth). Password of 20+ characters; everything is rejected until set |
| Pairs | Somewear workspace ID to Mission name or GUID. `MissionToken` only for password protected Missions |
| DryRun | Check Missions and report what would be written, writing nothing |

The Layer needs the `mission:read`, `mission-log:create` and `mission-feature:create` permissions,
and its Connection needs access to each paired Mission's channels.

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
