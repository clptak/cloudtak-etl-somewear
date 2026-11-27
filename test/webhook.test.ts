import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const PASSWORD = 'test-password-0123456789';
const GUID = '11111111-2222-3333-4444-555555555555';

type Call = { method: string, url: string, token?: string, body?: Record<string, unknown> };
const calls: Call[] = [];
let environment: Record<string, unknown> = {};
let failWrites = false;

describe('somewear webhook', () => {
    let api: Server;
    let hook: Server;
    let url: string;

    before(async () => {
        api = createServer((req, res) => {
            let text = '';
            req.on('data', (c) => { text += c; });
            req.on('end', () => {
                const path = req.url ?? '';
                const reply = (status: number, body: unknown) => {
                    res.writeHead(status, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(body));
                };
                calls.push({ method: req.method ?? '', url: path, token: req.headers.missionauthorization as string, body: text ? JSON.parse(text) : undefined });
                if (path.startsWith('/api/marti/mission?')) return reply(200, { items: [{ name: 'Practice', guid: GUID }] });
                if (failWrites) return reply(403, { message: 'denied' });
                return reply(200, {});
            });
        });
        await new Promise<void>((resolve) => api.listen(0, resolve));

        process.env.ETL_API = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
        process.env.ETL_LAYER = '1';
        process.env.ETL_TOKEN = 'etl.test';

        const { default: Task } = await import('../task.js');
        const task = await Task.init(import.meta.url, { logging: { event: false, webhooks: false }, webhooks: { rawBody: true } });
        // The real Layer record is large; the task only reads its environment
        task.fetchLayer = (async () => ({ incoming: { environment: structuredClone(environment), ephemeral: {} } })) as unknown as typeof task.fetchLayer;
        const app = await task.controlWebhooks();
        hook = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
        url = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/layer-uuid`;
    });

    after(() => { api.close(); hook.close(); });

    beforeEach(() => {
        calls.length = 0;
        failWrites = false;
        environment = { WebhookUsername: 'somewear', WebhookPassword: PASSWORD, DryRun: false, Pairs: [{ WorkspaceId: '32803', Mission: 'Practice', MissionToken: 'mtok' }] };
    });

    const send = (events: unknown[], opts: { password?: string, workspace?: string, raw?: string, method?: string } = {}) => fetch(url, {
        method: opts.method ?? 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${Buffer.from(`somewear:${opts.password ?? PASSWORD}`).toString('base64')}`,
        },
        body: opts.method === 'GET' ? undefined : opts.raw ?? JSON.stringify({
            requestId: 'r1',
            payloads: [{ identity: { id: '1', name: 'Tester' }, workspace: { id: opts.workspace ?? '32803', name: 'Ops' }, events }],
        }),
    });
    const message = { type: 'Message', content: 'hello', timestamp: '2026-01-02T03:04:05Z' };

    it('rejects a wrong password and writes nothing', async () => {
        assert.equal((await send([message], { password: 'wrong' })).status, 401);
        assert.equal(calls.length, 0);
    });

    it('rejects everything while no password is configured', async () => {
        environment.WebhookPassword = '';
        assert.equal((await send([message], { password: '' })).status, 401);
    });

    it('answers a health check', async () => {
        assert.equal((await send([], { raw: '{}' })).status, 200);
        assert.equal((await send([], { method: 'GET' })).status, 200);
        assert.equal(calls.length, 0);
    });

    it('writes a message to the paired Mission log', async () => {
        assert.equal((await send([message])).status, 200);
        const write = calls.at(-1)!;
        assert.equal(`${write.method} ${write.url}`, `POST /api/marti/missions/${GUID}/log`);
        assert.equal(write.token, 'mtok');
        assert.deepEqual(write.body, { content: 'Tester - hello', keywords: ['#commslog', '#201', '#214'], dtg: '2026-01-02T03:04:05.000Z' });
    });

    it('adds a waypoint to the Mission', async () => {
        assert.equal((await send([{ type: 'Waypoint', latitude: '35.1', longitude: '-111.6', name: 'LKP' }])).status, 200);
        const write = calls.at(-1)!;
        assert.equal(`${write.method} ${write.url}`, `PUT /api/marti/missions/${GUID}/cot`);
        assert.equal((write.body!.features as Array<{ properties: { callsign: string } }>)[0].properties.callsign, 'LKP');
    });

    it('ignores locations and unpaired workspaces', async () => {
        assert.equal((await send([{ type: 'Location', latitude: '1', longitude: '1' }])).status, 200);
        assert.equal((await send([message], { workspace: '999' })).status, 200);
        assert.equal(calls.length, 0);
    });

    it('picks up pair changes without a restart', async () => {
        environment.Pairs = [];
        await send([message]);
        assert.equal(calls.length, 0);
    });

    it('writes nothing in DryRun', async () => {
        environment.DryRun = true;
        assert.equal((await send([message])).status, 200);
        assert.ok(calls.every((c) => c.method === 'GET'));
    });

    it('reports failure when CloudTAK refuses the write', async () => {
        failWrites = true;
        assert.equal((await send([message])).status, 502);
    });
});
