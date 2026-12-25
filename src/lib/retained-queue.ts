import { Readable } from 'node:stream';

/** The parts of an aedes persistence that are wrapped here */
export interface RetainedPersistence {
    storeRetained(packet: any): PromiseLike<void>;
    createRetainedStream(pattern: string): Readable;
    createRetainedStreamCombi(patterns: string[]): Readable;
}

/** Resolved without waiting for the next microtask, aedes only calls then(onFulfilled, onRejected) */
const AT_ONCE = {
    then(onFulfilled?: (() => unknown) | null) {
        onFulfilled?.();
        return Promise.resolve();
    },
} as PromiseLike<void>;

/**
 * Workaround for https://github.com/moscajs/aedes/issues/1185: aedes numbers a packet, then waits until a retained
 * packet is stored and delivers it afterwards. If another packet overtakes it, connected clients never get the
 * retained one (dropped as a duplicate). Here aedes does not wait: the packets are stored one after the other in the
 * background, and reading retained packets waits for the pending ones.
 *
 * Not even a resolved promise is fast enough: a client may send retained and other packets in one TCP chunk
 * (ESPresense nodes do), aedes handles them in the same tick and the other packet still overtakes. So the answer is
 * a thenable that calls back at once. Packets with QoS 1 or 2 can still be overtaken by QoS 0 packets in the same
 * chunk, that wait is inside aedes.
 *
 * @param persistence aedes persistence, is changed in place
 * @param onError called if a packet could not be stored
 * @returns waits until everything received so far is stored
 */
export function storeRetainedInBackground(
    persistence: RetainedPersistence,
    onError: (topic: string, error: unknown) => void,
): () => Promise<void> {
    const store = persistence.storeRetained.bind(persistence);
    const stream = persistence.createRetainedStream.bind(persistence);
    const streamCombi = persistence.createRetainedStreamCombi.bind(persistence);
    let queue: Promise<void> = Promise.resolve();

    persistence.storeRetained = packet => {
        // aedes goes on working with the packet, so keep its present state
        const copy = { ...packet };
        queue = queue.then(() => store(copy)).catch(e => onError(copy.topic, e));
        return AT_ONCE;
    };

    const afterQueue = (open: () => Readable): Readable =>
        Readable.from(
            (async function* () {
                await queue;
                yield* open();
            })(),
        );
    persistence.createRetainedStream = pattern => afterQueue(() => stream(pattern));
    persistence.createRetainedStreamCombi = patterns => afterQueue(() => streamCombi(patterns));

    return () => queue;
}
