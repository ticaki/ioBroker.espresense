/** Background sketch of the floorplan: geometry, image preparation and storage in the files of the instance. */

/** Where the sketch lies in the plan. Metres, y upwards like the node positions. */
export interface SketchPlacement {
    /** centre */
    x: number;
    y: number;
    /** width in metres, the height follows from the image */
    width: number;
    /** degrees, clockwise */
    rotation: number;
    /** 0..1 */
    opacity: number;
}

export interface Sketch extends SketchPlacement {
    /** height / width of the image */
    aspect: number;
    /** data URL */
    url: string;
    /** file name in the storage; undefined = not stored yet */
    file?: string;
}

/** The parts of the admin socket that are needed here */
export interface SketchSocket {
    fileExists(adapter: string, file: string): Promise<boolean>;
    readFile(adapter: string, file: string, base64?: boolean): Promise<{ file: string; mimeType: string }>;
    writeFile64(adapter: string, file: string, data: ArrayBuffer): Promise<void>;
    deleteFile(adapter: string, file: string): Promise<void>;
}

const INFO_FILE = 'floorplan/sketch.json';
const MIN_WIDTH = 0.2;
const MAX_WIDTH = 500;
/** larger bitmaps are scaled down: enough to read a plan, small enough for the file storage */
const MAX_PIXELS = 2500;
const EXTENSIONS: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
};
export const SKETCH_ACCEPT = Object.keys(EXTENSIONS).join(',');

const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);
const round = (v: number, digits: number): number => Number(v.toFixed(digits));

/** Keeps all values in a usable range. */
export function normalizePlacement(p: SketchPlacement): SketchPlacement {
    const rotation = round(((((p.rotation + 180) % 360) + 360) % 360) - 180, 1);
    return {
        x: round(p.x, 3),
        y: round(p.y, 3),
        width: round(clamp(p.width, MIN_WIDTH, MAX_WIDTH), 3),
        rotation: rotation === -180 ? 180 : rotation,
        opacity: round(clamp(p.opacity, 0.05, 1), 2),
    };
}

/** World position of a point given relative to the centre of the unrotated sketch. */
export function sketchPoint(p: SketchPlacement, lx: number, ly: number): [number, number] {
    const a = (p.rotation * Math.PI) / 180;
    return [p.x + lx * Math.cos(a) + ly * Math.sin(a), p.y - lx * Math.sin(a) + ly * Math.cos(a)];
}

/** The four corners in world coordinates. */
export function sketchCorners(p: SketchPlacement, aspect: number): [number, number][] {
    const w = p.width / 2;
    const h = w * aspect;
    return [sketchPoint(p, -w, h), sketchPoint(p, w, h), sketchPoint(p, w, -h), sketchPoint(p, -w, -h)];
}

/** Resizes by dragging the corner (sx, sy = ±1) by (dx, dy); the opposite corner stays where it is. */
export function scaleSketch(
    p: SketchPlacement,
    aspect: number,
    corner: [number, number],
    dx: number,
    dy: number,
): SketchPlacement {
    const at = (width: number, sign: number): [number, number] =>
        sketchPoint({ ...p, width }, (sign * corner[0] * width) / 2, (sign * corner[1] * width * aspect) / 2);
    const fixed = at(p.width, -1);
    const start = at(p.width, 1);
    const diagonal = [start[0] - fixed[0], start[1] - fixed[1]];
    const length2 = diagonal[0] ** 2 + diagonal[1] ** 2;
    const factor = 1 + (dx * diagonal[0] + dy * diagonal[1]) / length2;
    const width = clamp(p.width * factor, MIN_WIDTH, MAX_WIDTH);
    const k = width / p.width / 2;
    return { ...p, width, x: fixed[0] + diagonal[0] * k, y: fixed[1] + diagonal[1] * k };
}

/** Rotation so that the upper edge points to the world position; snaps to right angles. */
export function rotationTo(p: SketchPlacement, x: number, y: number): number {
    const deg = (Math.atan2(x - p.x, y - p.y) * 180) / Math.PI;
    const right = Math.round(deg / 90) * 90;
    return Math.abs(deg - right) < 2 ? right : deg;
}

function loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('invalid image'));
        img.src = url;
    });
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error ?? new Error('read error'));
        reader.readAsDataURL(blob);
    });
}

/** Reads an image chosen by the user. Throws if the browser cannot show it. */
export async function prepareImage(file: File): Promise<{ url: string; aspect: number }> {
    if (!EXTENSIONS[file.type]) {
        throw new Error(`unsupported type "${file.type}"`);
    }
    const url = await blobToDataUrl(file);
    const img = await loadImage(url);
    let width = img.naturalWidth;
    let height = img.naturalHeight;
    if (file.type === 'image/svg+xml') {
        // without width/height browsers report a default size or 0, the viewBox has the real proportions
        const root = new DOMParser().parseFromString(await file.text(), 'image/svg+xml').documentElement;
        const box = (root.getAttribute('viewBox') ?? '')
            .trim()
            .split(/[\s,]+/)
            .map(Number);
        if (!(root.hasAttribute('width') && root.hasAttribute('height')) && box[2] > 0 && box[3] > 0) {
            [, , width, height] = box;
        }
    }
    if (!(width > 0 && height > 0)) {
        throw new Error('image without size');
    }
    const aspect = height / width;
    const scale = MAX_PIXELS / Math.max(width, height);
    if (file.type === 'image/svg+xml' || scale >= 1) {
        return { url, aspect };
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    // a browser without webp encoder delivers png here
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.9));
    return { url: blob ? await blobToDataUrl(blob) : url, aspect };
}

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

/** Loads the stored sketch, undefined if there is none. */
export async function loadSketch(socket: SketchSocket, ns: string): Promise<Sketch | undefined> {
    if (!(await socket.fileExists(ns, INFO_FILE).catch(() => false))) {
        return undefined;
    }
    const text = new TextDecoder().decode(decodeBase64((await socket.readFile(ns, INFO_FILE, true)).file));
    // the admin delivers json files URI encoded inside the base64
    const info = JSON.parse(text.startsWith('%') ? decodeURIComponent(text) : text) as Omit<Sketch, 'url'>;
    const numbers = [info.x, info.y, info.width, info.rotation, info.opacity, info.aspect];
    const type = Object.keys(EXTENSIONS).find(t => info.file?.endsWith(`.${EXTENSIONS[t]}`));
    if (!info.file || !type || !numbers.every(n => Number.isFinite(n)) || !(info.aspect > 0)) {
        throw new Error(`${INFO_FILE}: invalid content`);
    }
    const image = await socket.readFile(ns, info.file, true);
    return {
        ...normalizePlacement(info),
        aspect: info.aspect,
        file: info.file,
        url: `data:${type};base64,${image.file}`,
    };
}

/** Stores the sketch. A new image gets a new name, the old one is only deleted when everything else is written. */
export async function saveSketch(socket: SketchSocket, ns: string, sketch: Sketch, oldFile?: string): Promise<Sketch> {
    let file = sketch.file;
    if (!file) {
        const [head, data] = sketch.url.split(',');
        const type = head.slice('data:'.length).split(';')[0];
        file = `floorplan/sketch-${Date.now()}.${EXTENSIONS[type]}`;
        await socket.writeFile64(ns, file, decodeBase64(data).buffer);
    }
    const info = { ...normalizePlacement(sketch), aspect: sketch.aspect, file };
    await socket.writeFile64(ns, INFO_FILE, new TextEncoder().encode(JSON.stringify(info)).buffer);
    if (oldFile && oldFile !== file) {
        await socket.deleteFile(ns, oldFile).catch(() => {});
    }
    return { ...info, url: sketch.url };
}

export async function deleteSketch(socket: SketchSocket, ns: string, file?: string): Promise<void> {
    await socket.deleteFile(ns, INFO_FILE);
    if (file) {
        await socket.deleteFile(ns, file).catch(() => {});
    }
}
