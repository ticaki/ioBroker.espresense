/** What the plan shows, made from the state of learning */

import type { CanvasPoint, FloorplanCanvasProps } from './FloorplanCanvas';
import { formatNumber, type LearnRoom, type LearnStatus, type Look, type Translate } from './learn';

/** What the wizard shows on the plan */
export type LearnCanvas = Partial<
    Pick<
        FloorplanCanvasProps,
        | 'marker'
        | 'onMoveMarker'
        | 'onMovePoint'
        | 'onSelectPoint'
        | 'points'
        | 'live'
        | 'locked'
        | 'suggestions'
        | 'basePlaces'
        | 'walkMarks'
        | 'anchor'
        | 'route'
        | 'height'
        | 'fixedHeight'
        | 'plain'
    >
> & {
    /** learned room the plan shows as large as possible */
    focusRoom?: string;
};

/** The colour shows the device a point was recorded with, the room can be seen on the plan. */
export function toCanvasPoints(
    status: LearnStatus,
    t: Translate,
    roomName: (id: string) => string,
    deviceName: (id: string) => string,
    look: (id: string) => Look,
    lang: string,
): CanvasPoint[] {
    return status.points.map(p => ({
        id: p.id,
        x: p.x,
        y: p.y,
        color: look(p.device).color,
        group: deviceName(p.device),
        conflict: p.conflict && t('flPointConflict', { room: roomName(p.conflict) }),
        room: p.room,
        floor: p.floor,
        label: `${roomName(p.room)} · ${deviceName(p.device)} (${t(`flPointQuality_${p.quality}`)})${
            p.z === undefined ? '' : ` · ${t('flPointHeight', { m: formatNumber(p.z, lang) })}`
        }`,
    }));
}

/**
 * What the check says about a room, in words.
 *
 * @param quality result of the check
 * @param t translation
 * @param roomName name of a learned room
 * @param lang language of the page
 */
export function qualityText(
    quality: NonNullable<LearnRoom['quality']>,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): string {
    // rounded down like on the plan
    const share = (Math.floor(quality.share * 100 + 1e-9) / 100).toLocaleString(lang, { style: 'percent' });
    const checked = t(quality.n === 1 ? 'flRoomQualityOne' : 'flRoomQuality', { share, n: quality.n });
    if (quality.few) {
        return `${checked}. ${t('flRoomQualityFew')}`;
    }
    return quality.confused ? `${checked}. ${t('flRoomConfused', { room: roomName(quality.confused) })}` : checked;
}

/** Quality per room of the floor plan, for the colours. */
export function toRoomQuality(
    status: LearnStatus,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): NonNullable<FloorplanCanvasProps['roomQuality']> {
    return Object.fromEntries(
        (status.planRooms ?? []).flatMap(p => {
            const quality = status.rooms.find(r => r.id === p.room)?.quality;
            // too few checks: no colour, it would say more than is known
            return quality && !quality.few
                ? [[p.id, { share: quality.share, info: `${p.name}: ${qualityText(quality, t, roomName, lang)}` }]]
                : [];
        }),
    );
}
