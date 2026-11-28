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

/** A pair's own keywords, or the defaults when it has none. */
export function logKeywords(own: string[] | undefined): string[] {
    const cleaned = [...new Set((own ?? []).map((k) => k.trim()).filter(Boolean))];
    return cleaned.length ? cleaned : LOG_KEYWORDS;
}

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

/** Position of a Waypoint event, or undefined if it has no usable one. */
export function position(event: SomewearEvent): { lat: number, lon: number } | undefined {
    const lat = Number(event.latitude?.trim() || Number.NaN);
    const lon = Number(event.longitude?.trim() || Number.NaN);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
    return { lat, lon };
}

/** Map marker of a Waypoint event, addressed to one Mission. */
export function waypointMarker({ id, who, event }: SomewearItem, missionGuid: string, now = new Date()) {
    const at = position(event);
    if (event.type !== 'Waypoint' || !at) return undefined;
    const notes = event.notes?.trim();

    return {
        id,
        type: 'Feature' as const,
        properties: {
            type: 'a-f-G',
            how: 'h-g-i-g-o',
            callsign: event.name?.replace(/\|/g, '-').trim() || `${who} waypoint`,
            time: now.toISOString(),
            start: now.toISOString(),
            stale: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
            remarks: `${notes ? `${notes} ` : ''}(Sent from Somewear by ${who})`,
            archived: true,
            dest: [{ 'mission-guid': missionGuid }],
        },
        geometry: { type: 'Point' as const, coordinates: [at.lon, at.lat] },
    };
}

/** Mission log text, or undefined for events that are not logged. */
export function logLine({ who, event }: SomewearItem): string | undefined {
    if (event.type === 'Waypoint') {
        const at = position(event);
        if (!at) return undefined;
        const name = event.name?.replace(/\|/g, '-').trim() || 'unnamed';
        const notes = event.notes?.trim();
        return `${who} - Waypoint "${name}" at ${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}${notes ? ` - ${notes}` : ''}`;
    }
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
