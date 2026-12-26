/** What the plan shows, made from the state of learning */

import type { CanvasPoint, FloorplanCanvasProps } from './FloorplanCanvas';
import { formatNumber, type LearnRoom, type LearnStatus, type Look, type Translate } from './learn';
import { decidingShare, percent, sharesText, testOf, worseText } from './test-text';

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
function qualityText(
    quality: NonNullable<LearnRoom['quality']>,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): string {
    const share = percent(quality.share, lang);
    const checked = t(quality.n === 1 ? 'flRoomQualityOne' : 'flRoomQuality', { share, n: quality.n });
    if (quality.few) {
        return `${checked}. ${t('flRoomQualityFew')}`;
    }
    return quality.confused ? `${checked}. ${t('flRoomConfused', { room: roomName(quality.confused) })}` : checked;
}

/** How well a room is recognised: colour and text */
export interface RoomRating {
    share: number;
    text: string;
    /** too few checks to say anything */
    few?: boolean;
}

/**
 * How well a room is recognised. The final test was made in the room itself, so it counts more than the check of the
 * recordings: that one is only shown as long as there is no valid test.
 *
 * @param status state of learning
 * @param room id of the learned room
 * @param t translation
 * @param roomName name of a learned room
 * @param lang language of the page
 * @returns undefined if nothing is known yet
 */
export function rateRoom(
    status: LearnStatus,
    room: string,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): RoomRating | undefined {
    const test = testOf(status, room);
    if (test) {
        const state = status.devices.find(d => d.device === test.device)?.rooms.find(r => r.room === test.room)?.state;
        const text = `${t('suStep_test')}: ${sharesText(test, t, lang)}`;
        return {
            share: decidingShare(test),
            text: state === 'worse' ? `${text} ${worseText(test, t, lang)}` : text,
        };
    }
    const quality = status.rooms.find(r => r.id === room)?.quality;
    return quality && { share: quality.share, few: quality.few, text: qualityText(quality, t, roomName, lang) };
}

/** Rating per room of the floor plan, for the colours. */
export function toRoomQuality(
    status: LearnStatus,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): NonNullable<FloorplanCanvasProps['roomQuality']> {
    return Object.fromEntries(
        (status.planRooms ?? []).flatMap(p => {
            const rating = p.room && rateRoom(status, p.room, t, roomName, lang);
            // too few checks: no colour, it would say more than is known
            return rating && !rating.few ? [[p.id, { share: rating.share, info: `${p.name}: ${rating.text}` }]] : [];
        }),
    );
}
