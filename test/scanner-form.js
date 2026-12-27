'use strict';

/**
 * Form of an advertising payload, reference for the protocol nlui-ble (docs/protocol-nlui-ble.md).
 * Two payloads have the same form if this returns the same text.
 *
 * @param {string} hex the payload as hex, AD structures one after the other
 * @returns {string} the form
 */
function formOf(hex) {
    const bytes = Buffer.from(hex, 'hex');
    const parts = [];
    let pos = 0;
    while (pos + 1 < bytes.length && bytes[pos] !== 0) {
        // the length counts the type byte; a cut off packet ends with what is left
        const field = Math.min(bytes[pos], bytes.length - pos - 1);
        const type = bytes[pos + 1];
        const data = bytes.subarray(pos + 2, pos + 1 + field);
        let want = 0;
        if (type === 0xff) {
            // company id and the byte after it; for an iBeacon also UUID, major and minor, not the power byte
            const iBeacon = data.length >= 4 && data.subarray(0, 4).toString('hex') === '4c000215';
            want = iBeacon ? 24 : 3;
        } else if (type === 0x16) {
            want = 2; // service data, 16 bit UUID
        } else if (type === 0x20) {
            want = 4; // 32 bit UUID
        } else if (type === 0x21) {
            want = 16; // 128 bit UUID
        }
        parts.push(`${type.toString(16)}:${data.subarray(0, want).toString('hex')}`);
        pos += 1 + field;
    }
    return parts.join(' ');
}

module.exports = { formOf };
