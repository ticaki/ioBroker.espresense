/** Why a device counts as at home or away and what happens next, in keys of texts: only what is not obvious. */

import type { HomeInfo } from './presence-state';

export type Status = HomeInfo['devices'][number];

/** Received within so many seconds: it is there right now */
export const NOW_S = 20;

/**
 * Is it no longer received?
 *
 * @param d the device
 */
export const isSilent = (d: Status): boolean =>
    // a time to stay may be left from before the start of the adapter
    d.heard === undefined ? d.marker !== 'none' : d.heard >= NOW_S;

/**
 * What to say about a device that is at home and nothing else decides.
 *
 * @param d the device
 * @param outside it was just seen outside
 * @returns keys of the sentences, n = seconds
 */
export function homeReason(d: Status, outside: boolean): { key: string; n?: number }[] {
    if (isSilent(d)) {
        return [{ key: d.marker === 'running' ? 'prLeaving' : d.atDoor ? 'prDoorSilent' : 'prSilent' }];
    }
    if (d.marker === 'none') {
        return [];
    }
    // while it is seen outside its time to stay starts again and again
    if (d.marker === 'running' && outside) {
        return [{ key: 'prStillOutside' }];
    }
    return [
        { key: d.marker === 'running' ? 'prRunning' : 'prPaused' },
        // just after the door was closed it is still gone when it falls silent, whatever the time to stay says
        ...(d.markerLeft === undefined || d.atDoor
            ? []
            : [{ key: 'prStaysIn', n: Math.max(1, Math.round(d.markerLeft)) }]),
    ];
}
