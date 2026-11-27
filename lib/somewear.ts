/** Somewear webhook payloads (POST body: { requestId, payloads[] }). */

export type SomewearEvent = {
    type: string;
    timestamp?: string;
    content?: string;
    latitude?: string;
    longitude?: string;
    name?: string;
    notes?: string;
    heartRate?: number;
    breathingRate?: number;
    posture?: number;
    coreTemperature?: number;
    payload?: string;
};

export type SomewearItem = {
    /** Unique within the request */
    id: string;
    workspaceId: string;
    who: string;
    event: SomewearEvent;
};

export const LOG_KEYWORDS = ['#commslog', '#201', '#214'];

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

/** Every event of every payload. Anything unrecognized is skipped. */
export function parseSomewear(body: unknown): SomewearItem[] {
    const root = record(body);
    if (!root || !Array.isArray(root.payloads)) return [];

    const requestId = typeof root.requestId === 'string' ? root.requestId : String(Date.now());
    const items: SomewearItem[] = [];

    root.payloads.forEach((raw, p) => {
        const payload = record(raw);
        const identity = record(payload?.identity);
        const workspaceId = record(payload?.workspace)?.id ?? record(payload?.account)?.workspaceId;
        if (!payload || !identity || workspaceId === undefined || workspaceId === null) return;

        const events = Array.isArray(payload.events) ? payload.events : [payload.event];
        events.forEach((rawEvent, e) => {
            const event = record(rawEvent);
            if (!event || typeof event.type !== 'string') return;
            items.push({
                id: `somewear-${requestId}-${p}-${e}`,
                workspaceId: String(workspaceId).trim(),
                who: String(identity.name ?? identity.id ?? 'Somewear'),
                event: event as SomewearEvent,
            });
        });
    });

    return items;
}

/** Mission log text, or undefined for events that are not logged. */
export function logLine({ who, event }: SomewearItem): string | undefined {
    if (event.type === 'Message') {
        return event.content?.trim() ? `${who} - ${event.content}` : undefined;
    }
    if (event.type === 'HealthActivity') {
        const parts = [who, 'HealthActivity'];
        if (event.heartRate != null) parts.push(`HR ${event.heartRate}`);
        if (event.breathingRate != null) parts.push(`breathing ${event.breathingRate}`);
        if (event.posture != null) parts.push(`posture ${event.posture}`);
        if (event.coreTemperature != null) parts.push(`core temp ${event.coreTemperature}°C`);
        return parts.join(' — ');
    }
    if (event.type === 'Data') {
        const data = event.payload ?? '';
        const text = Buffer.from(data, 'base64').toString('utf8');
        return `${who} — Data (${data.length} b64 chars): ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`;
    }
    return undefined;
}

export function eventTime(event: SomewearEvent): string | undefined {
    const ms = Date.parse(event.timestamp ?? '');
    return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** CoT feature for a Waypoint event, or undefined if it has no usable position. */
export function waypointFeature(item: SomewearItem, now = new Date()) {
    const { event } = item;
    const lat = Number.parseFloat(event.latitude ?? '');
    const lon = Number.parseFloat(event.longitude ?? '');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;

    const time = now.toISOString();
    const notes = event.notes?.trim();

    return {
        id: item.id,
        type: 'Feature' as const,
        path: '/',
        properties: {
            type: 'a-f-G-E-S',
            how: 'h-g-i-g-o',
            callsign: (event.name ?? '').replace(/\|/g, '-').trim() || `Somewear waypoint ${time}`,
            time,
            start: time,
            stale: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
            remarks: notes ? `${notes} (Sent from Somewear App)` : 'Sent from Somewear App',
            archived: true,
            icon: 'COT_MAPPING_2525B/a-f/a-f-G',
            'marker-color': '#ffffff',
        },
        geometry: {
            type: 'Point' as const,
            coordinates: [lon, lat, 9999999],
        },
    };
}
