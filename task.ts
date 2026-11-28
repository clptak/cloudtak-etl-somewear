import { createHash, timingSafeEqual } from 'node:crypto';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import type Schema from '@openaddresses/batch-schema';
import ETL, { SchemaType, handler as internal, local, DataFlowType, InvocationType } from '@tak-ps/etl';
import type { Event } from '@tak-ps/etl';
import { LOG_KEYWORDS, eventTime, logKeywords, logLine, parseSomewear, waypointMarker, type SomewearItem } from './lib/somewear.js';

const Pair = Type.Object({
    WorkspaceId: Type.String({ description: 'Somewear workspace ID' }),
    Mission: Type.String({ description: 'Mission name (exact) or GUID' }),
    Paused: Type.Optional(Type.Boolean({ description: 'Stopped: events for this pair are accepted and discarded' })),
    WorkspaceName: Type.Optional(Type.String({ description: 'Label only' })),
    MissionName: Type.Optional(Type.String({ description: 'Label only' })),
    MissionToken: Type.Optional(Type.String({ description: 'Only for a password protected Mission the Connection cannot otherwise write to' })),
    Keywords: Type.Optional(Type.Array(Type.String(), { description: `Mission Log keywords for this pair. Leave empty for ${LOG_KEYWORDS.join(' ')}` })),
});

const Workspace = Type.Object({
    Id: Type.String({ description: 'Somewear workspace ID' }),
    Name: Type.String({ description: 'Label shown when pairing' }),
});

const Input = Type.Object({
    WebhookUsername: Type.String({ default: 'somewear', description: 'Username Somewear must send' }),
    WebhookPassword: Type.String({ default: '', description: 'Password Somewear must send (at least 20 characters). Everything is rejected until set' }),
    Workspaces: Type.Array(Workspace, { default: [], description: 'Labels for Somewear workspace IDs. Delivery uses Pairs only' }),
    Pairs: Type.Array(Pair, { default: [], description: 'Which Somewear workspace goes to which Mission' }),
    DryRun: Type.Boolean({ default: false, description: 'Check and log what would be written, but write nothing' }),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_PASSWORD = 20;

export function authorized(header: string | undefined, username: string, password: string): boolean {
    if (!username || password.length < MIN_PASSWORD) return false;
    const digest = (value: string) => createHash('sha256').update(value).digest();
    const expected = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    return timingSafeEqual(digest(header ?? ''), digest(expected));
}

export default class Task extends ETL {
    static name = 'etl-somewear';
    static flow = [ DataFlowType.Incoming ];
    static invocation = [ InvocationType.Webhook ];

    async schema(type: SchemaType = SchemaType.Input, flow: DataFlowType = DataFlowType.Incoming): Promise<TSchema> {
        if (flow === DataFlowType.Incoming && type === SchemaType.Input) return Input;
        return Type.Object({});
    }

    static async webhooks(schema: Schema, context: ETL): Promise<void> {
        const task = context as Task;
        const route = {
            name: 'Somewear Webhook',
            group: 'Somewear',
            description: 'Receive Somewear events',
            params: Type.Object({ webhookid: Type.String() }),
            res: Type.Object({ message: Type.String() }),
        };

        for (const method of ['get', 'post'] as const) {
            await schema[method]('/:webhookid', route, async (req, res) => {
                try {
                    const { status, message } = await task.receive(req.headers.authorization, req.body);
                    res.status(status).json({ message });
                } catch (err) {
                    console.error('not ok - webhook failed:', err instanceof Error ? err.message : err);
                    res.status(502).json({ message: 'Not delivered' });
                }
            });
        }
    }

    async receive(authorization: string | undefined, body: unknown): Promise<{ status: number, message: string }> {
        // Pairs are edited while the Lambda is warm: never use a cached Layer
        this.layer = undefined;
        const env = await this.env(Input, DataFlowType.Incoming) as Static<typeof Input>;

        if (!authorized(authorization, env.WebhookUsername, env.WebhookPassword)) {
            return { status: 401, message: 'Unauthorized' };
        }

        const items = parseSomewear(body);
        // Somewear's health check carries no events and must succeed
        if (!items.length) return { status: 200, message: 'No events' };

        const missions = new Map<string, string>();
        let written = 0;
        let failed = 0;
        const markers = { sent: 0, failed: 0 };

        for (const item of items) {
            for (const pair of env.Pairs.filter((p) => !p.Paused && p.WorkspaceId.trim() === item.workspaceId)) {
                try {
                    const wrote = await this.deliver(item, pair, env.DryRun, missions, markers);
                    if (wrote) written++;
                } catch (err) {
                    failed++;
                    // Message content and passwords stay out of the logs
                    console.error(`not ok - ${item.event.type} from workspace ${item.workspaceId} to "${pair.Mission}":`, err instanceof Error ? err.message : err);
                }
            }
        }

        console.log(`ok - ${items.length} events, ${written} ${env.DryRun ? 'would be written (DryRun)' : 'written'}, ${failed} failed, ${markers.sent} markers sent, ${markers.failed} markers failed`);

        const markerNote = (markers.sent ? `, ${markers.sent} marker sent` : '')
            + (markers.failed ? `, ${markers.failed} marker failed` : '');

        // A failure status lets Somewear know the delivery did not happen
        return failed
            ? { status: 502, message: `${failed} not delivered` }
            : { status: 200, message: `${written} ${env.DryRun ? 'checked' : 'delivered'}${markerNote}` };
    }

    private async deliver(
        item: SomewearItem,
        pair: Static<typeof Pair>,
        dryRun: boolean,
        missions: Map<string, string>,
        markers: { sent: number, failed: number },
    ): Promise<boolean> {
        const content = logLine(item);

        if (item.event.type === 'Waypoint' && !content) throw new Error('Waypoint has no usable position');
        if (!content) return false;

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (pair.MissionToken) headers.MissionAuthorization = pair.MissionToken;
        const guid = await this.missionGuid(pair.Mission.trim(), missions);

        if (dryRun) {
            await this.fetch(`/api/marti/missions/${guid}`, { headers });
        } else {
            await this.fetch(`/api/marti/missions/${guid}/log`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ content, keywords: logKeywords(pair.Keywords), dtg: eventTime(item.event) }),
            });

            await this.sendMarker(item, guid, markers);
        }

        return true;
    }

    /**
     * Best effort: the log entry is the record, so a failed marker never asks
     * Somewear to retry (which would log the Waypoint twice). TAK Server only
     * keeps it in the Mission if the Connection has a Data Sync for that Mission
     */
    private async sendMarker(item: SomewearItem, guid: string, markers: { sent: number, failed: number }): Promise<void> {
        const marker = waypointMarker(item, guid);
        if (!marker) return;

        try {
            const res = await this.fetch(`/api/layer/${this.etl.layer}/cot?archive=false`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: 'FeatureCollection', features: [marker] }),
            }) as { message?: string };

            if (res.message !== 'Submitted') throw new Error(res.message || 'Not submitted');
            markers.sent++;
        } catch (err) {
            markers.failed++;
            console.error(`not ok - marker for workspace ${item.workspaceId}:`, err instanceof Error ? err.message : err);
        }
    }

    private async missionGuid(mission: string, known: Map<string, string>): Promise<string> {
        if (UUID.test(mission)) return mission;

        if (!known.size) {
            const list = await this.fetch('/api/marti/mission?passwordProtected=true&defaultRole=false') as {
                items: Array<{ name: string, guid: string }>,
            };
            for (const m of list.items) known.set(m.name, m.guid);
        }

        const guid = known.get(mission);
        if (!guid) throw new Error('No Mission of that name is visible to this Connection');
        return guid;
    }
}

const options = { logging: { event: false, webhooks: false }, webhooks: { rawBody: true } };

await local(await Task.init(import.meta.url, options), import.meta.url);

export async function handler(event: Event = {}, context?: unknown) {
    return await internal(await Task.init(import.meta.url, options), event, context as never);
}
