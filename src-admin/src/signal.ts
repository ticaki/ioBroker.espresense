/** A short sound and a vibration: something has to be done now. Both only help, the page shows the same. */

let audio: AudioContext | undefined;

/** Browsers allow sounds only after a tap: call this in its handler. */
export function allowSignal(): void {
    try {
        audio ??= new AudioContext();
        void audio.resume().catch(() => {});
    } catch {
        // no sound then
    }
}

export function signal(): void {
    navigator.vibrate?.([300, 150, 300]);
    if (audio?.state !== 'running') {
        return;
    }
    for (const start of [0, 0.35]) {
        const tone = audio.createOscillator();
        const volume = audio.createGain();
        tone.frequency.value = 880;
        volume.gain.setValueAtTime(0.25, audio.currentTime + start);
        volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + start + 0.3);
        tone.connect(volume).connect(audio.destination);
        tone.start(audio.currentTime + start);
        tone.stop(audio.currentTime + start + 0.3);
    }
}
