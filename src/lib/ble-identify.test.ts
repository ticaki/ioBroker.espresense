import { expect } from 'chai';
import {
    addressKind,
    BleAddress,
    DeviceDirectory,
    maskIrk,
    matchesIrk,
    normalizeName,
    parseAdvertisement,
    type Identity,
} from './ble-identify';

/** made-up addresses */
const PUB = 'a1b2c3d4e5f60';
const MAC = PUB.slice(0, 12);
const STATIC = 'c1b2c3d4e5f61';
const NONRES = '01b2c3d4e5f61';
/** sample data of the Bluetooth Core Specification, function ah */
const IRK = 'ec0234a357c8ad05341010a60a397d9b';
const RPA = '7081940dfbaa1';

const ad = (type: number, data: string): string =>
    (data.length / 2 + 1).toString(16).padStart(2, '0') + type.toString(16).padStart(2, '0') + data;
const mfr = (company: string, rest: string): string => ad(0xff, company + rest);
const txt = (s: string): string => Buffer.from(s).toString('hex');
const zeros = (n: number): string => '00'.repeat(n);
const uuid128 = (u: string): string => Buffer.from(u.replace(/-/g, ''), 'hex').reverse().toString('hex');
const TX12 = ad(0x0a, '0c');

const UUID = '00112233445566778899aabbccddeeff';
const UUID_TEXT = '00112233-4455-6677-8899-aabbccddeeff';
const iBeacon = (rssi = 'c5'): string => mfr('4c00', `0215${UUID}000100ff${rssi}`);

function identify(packets: string[], key = NONRES, directory = new DeviceDirectory()): Identity | undefined {
    const address = new BleAddress(key, 0);
    packets.forEach(p => address.addPacket(p));
    return address.identify(directory, -65);
}

describe('ble-identify: every row of the id tables', () => {
    const mac = NONRES.slice(0, 12);
    const rows: [string, string, string | undefined][] = [
        // manufacturer data
        ['iBeacon', iBeacon(), `iBeacon:${UUID_TEXT}-1-255`],
        ['iBeacon with 1 m value 3', iBeacon('03'), undefined],
        ['Apple 0x10 with tx power', TX12 + mfr('4c00', `1005${zeros(5)}`), 'apple:1005:9-12'],
        ['Apple 0x10 without tx power', mfr('4c00', `1006${zeros(5)}`), 'apple:1006:9'],
        ['Apple 0x10 too short', mfr('4c00', '10'), undefined],
        ['Apple FindMy', mfr('4c00', `1219${zeros(25)}`), 'apple:findmy'],
        ['Apple 0x12 with another length', mfr('4c00', `1202${zeros(2)}`), undefined],
        ['Apple other', mfr('4c00', `0c0e${zeros(14)}`), undefined],
        ['AltBeacon', mfr('acbe', `beac${UUID}00020003c500`), `altBeacon:${UUID_TEXT}-2-3`],
        ['Sonos manufacturer', mfr('a705', '01'), `sonos:${mac}`],
        ['Garmin', mfr('8700', '01'), `garmin:${mac}`],
        ['MikroTik', mfr('4f09', '01'), `mikrotik:${mac}`],
        ['iTrack', mfr('4b4d', '01'), `iTrack:${mac}`],
        ['Mi Fit', mfr('5701', '01'), `mifit:${mac}`],
        ['Microsoft', mfr('0600', `01092a03${zeros(23)}`), 'msft:cdp:0903'],
        ['Samsung', mfr('7500', '01'), `samsung:${mac}`],
        ['manufacturer 0', mfr('0000', '01'), undefined],
        ['other manufacturer', mfr('9a02', '010203'), 'md:029a:5'],
        ['other manufacturer with tx power', mfr('9a02', '010203') + ad(0x0a, 'fc'), 'md:029a:54'],
        // advertised services
        ['Tile', ad(0x03, 'edfe'), `tile:${mac}`],
        ['Sonos service', ad(0x03, '07fe'), `sonos:${mac}`],
        ['OneKey', ad(0x07, uuid128('a3e68a83-4c4d-4778-bd0a-829fb434a7a1')), `onekey:${mac}`],
        ['iTag', ad(0x02, 'e0ff'), `itag:${mac}`],
        ['TrackR', ad(0x03, '3e0f'), `trackr:${mac}`],
        ['Tractive', ad(0x07, uuid128('20130001-0719-4b6e-be5d-158ab92fa5a4')), `tractive:${mac}`],
        ['VanMoof', ad(0x06, uuid128('6acc5540-e631-4069-944d-b8ca7598ad50')), `vanmoof:${mac}`],
        ['Meater', ad(0x07, uuid128('a75cc7fc-c956-488f-ac2a-2dbc08b63a04')), `meater:${mac}`],
        ['Nut', ad(0x03, '0318'), `nut:${mac}`],
        ['Flora', ad(0x03, '95fe'), `flora:${mac}`],
        ['Dexcom', ad(0x03, 'bcfe'), `dexa:${mac}`],
        ['Tile in the 128 bit form', ad(0x07, uuid128('0000feed-0000-1000-8000-00805f9b34fb')), `tile:${mac}`],
        ['other services', ad(0x03, '9ffe0a18') + TX12, 'ad:0xfe9f0x180a-12'],
        [
            'other 128 bit service',
            ad(0x07, uuid128('12345678-9ABC-def0-1234-56789abcdef0')),
            'ad:12345678-9abc-def0-1234-56789abcdef0',
        ],
        // service data
        [
            'Eddystone UID',
            ad(0x16, `aafe00e7${'00112233445566778899'}0102030405060000`),
            'eddy:0011223344445566778899-010203040506',
        ],
        ['Eddystone URL', ad(0x16, 'aafe10e700'), undefined],
        ['Eddystone TLM', ad(0x16, `aafe20${zeros(13)}`), undefined],
        ['exposure notification', ad(0x16, `6ffd${zeros(20)}`), 'exp:20'],
        ['SmartTag', ad(0x16, `5afd${zeros(20)}`), 'smarttag:20'],
        ['Mi thermometer 13', ad(0x16, `1a18${zeros(13)}`), `miTherm:${mac}`],
        ['Mi thermometer 15', ad(0x16, `1a18${zeros(15)}`), `miTherm:${mac}`],
        ['181A with another length', ad(0x16, `1a18${zeros(6)}`), 'sd:0x181a'],
        ['BTHome', ad(0x16, 'd2fc400164'), `bthome:${mac}`],
        ['BTHome encrypted', ad(0x16, 'd2fc410164'), 'sd:0xfcd2'],
        ['other service data', ad(0x16, '9ffe01') + TX12, 'sd:0xfe9f-12'],
        // name
        ['name', ad(0x09, txt('  Tims Uhr_2 (neu)! ')), 'name:tims-uhr_2-neu'],
        ['name without usable characters', ad(0x09, txt('äöü')), undefined],
        // nothing
        ['flags only', ad(0x01, '1a'), undefined],
    ];
    for (const [title, packet, id] of rows) {
        it(`${title} -> ${id ?? 'no id'}`, () => {
            expect(identify([packet])?.id).to.equal(id);
        });
    }
});

describe('ble-identify: addresses', () => {
    it('kinds', () => {
        expect(addressKind(PUB)).to.equal('public');
        expect(addressKind(`${MAC}2`)).to.equal('public');
        expect(addressKind(STATIC)).to.equal('static');
        expect(addressKind(`${STATIC.slice(0, 12)}3`)).to.equal('static');
        expect(addressKind(RPA)).to.equal('resolvable');
        expect(addressKind(NONRES)).to.equal('nonResolvable');
        // reserved
        expect(addressKind('81b2c3d4e5f61')).to.equal('nonResolvable');
    });
    it('public and static addresses are ids, others not', () => {
        expect(identify(['020106'], PUB)?.id).to.equal(MAC);
        expect(identify(['020106'], STATIC)?.id).to.equal(STATIC.slice(0, 12));
        expect(identify(['020106'], RPA)).to.equal(undefined);
        expect(identify(['020106'], NONRES)).to.equal(undefined);
    });
    it('IRK: sample data of the Core Specification', () => {
        expect(matchesIrk('7081940dfbaa', Buffer.from(IRK, 'hex'))).to.equal(true);
        expect(matchesIrk('7081940dfbab', Buffer.from(IRK, 'hex'))).to.equal(false);
        const dir = new DeviceDirectory();
        dir.set(`irk:${IRK}`, { id: 'phone:test', name: 'Test' });
        const result = identify(['020106'], RPA, dir);
        expect(result).to.include({ id: 'phone:test', name: 'Test', source: `irk:${IRK}`, secret: false });
        // the same bytes as a public address are not resolved
        expect(identify(['020106'], `${RPA.slice(0, 12)}0`, dir)?.id).to.equal('7081940dfbaa');
    });
    it('IRK without alias is found but marked as secret', () => {
        const dir = new DeviceDirectory();
        dir.set(`irk:${IRK}`, { id: `irk:${IRK}` });
        expect(identify(['020106'], RPA, dir)).to.include({ id: `irk:${IRK}`, secret: true });
    });
    it('IRK from the adapter configuration; ESPresense settings have priority', () => {
        const dir = new DeviceDirectory(new Set(), [{ irk: IRK, id: 'phone:config' }]);
        expect(identify(['020106'], RPA, dir)?.id).to.equal('phone:config');
        dir.set(`irk:${IRK}`, { id: `irk:${IRK}` });
        expect(identify(['020106'], RPA, dir)?.id).to.equal('phone:config');
        dir.set(`irk:${IRK}`, { id: 'phone:mqtt' });
        expect(identify(['020106'], RPA, dir)?.id).to.equal('phone:mqtt');
    });
    it('known addresses', () => {
        expect(identify([iBeacon()], PUB, new DeviceDirectory(new Set([MAC])))?.id).to.equal(`known:${MAC}`);
    });
    it('keys never reach the log', () => {
        expect(maskIrk(`settings/irk:${IRK}/config, settings.irk_${IRK}`)).to.not.include(IRK);
        expect(maskIrk(`espresense/rooms/x/known_irks: ${IRK} ${IRK}`)).to.not.include(IRK);
    });
});

describe('ble-identify: order of the ids', () => {
    const name = ad(0x09, txt('Beacon'));
    const steps: [string, string][] = [
        ['ad:0x180a', ad(0x03, '0a18')],
        ['sd:0xfe9f', ad(0x16, '9ffe01')],
        ['md:029a:3', mfr('9a02', '01')],
        [`bthome:${MAC}`, ad(0x16, 'd2fc400164')],
        [`samsung:${MAC}`, mfr('7500', '01')],
        ['apple:findmy', mfr('4c00', `1219${zeros(25)}`)],
        ['name:beacon', name],
        ['msft:cdp:0903', mfr('0600', `01092a03${zeros(23)}`)],
        [MAC, ''],
        [`sonos:${MAC}`, ad(0x03, '07fe')],
        [`garmin:${MAC}`, mfr('8700', '01')],
        [`mikrotik:${MAC}`, mfr('4f09', '01')],
        [`miTherm:${MAC}`, ad(0x16, `1a18${zeros(13)}`)],
        [`mifit:${MAC}`, mfr('5701', '01')],
        ['exp:20', ad(0x16, `6ffd${zeros(20)}`)],
        ['smarttag:20', ad(0x16, `5afd${zeros(20)}`)],
        [`itag:${MAC}`, ad(0x03, 'e0ff')],
        [`iTrack:${MAC}`, mfr('4b4d', '01')],
        [`nut:${MAC}`, ad(0x03, '0318')],
        [`flora:${MAC}`, ad(0x03, '95fe')],
        [`trackr:${MAC}`, ad(0x03, '3e0f')],
        [`tile:${MAC}`, ad(0x03, 'edfe')],
        [`meater:${MAC}`, ad(0x07, uuid128('a75cc7fc-c956-488f-ac2a-2dbc08b63a04'))],
        [`tractive:${MAC}`, ad(0x07, uuid128('20130001-0719-4b6e-be5d-158ab92fa5a4'))],
        [`vanmoof:${MAC}`, ad(0x07, uuid128('6acc5540-e631-4069-944d-b8ca7598ad50'))],
        [`dexa:${MAC}`, ad(0x03, 'bcfe')],
        ['apple:1005:9', mfr('4c00', `1005${zeros(5)}`)],
        ['eddy:0011223344445566778899-010203040506', ad(0x16, `aafe00e7${'00112233445566778899'}0102030405060000`)],
        [`altBeacon:${UUID_TEXT}-2-3`, mfr('acbe', `beac${UUID}00020003c500`)],
        [`iBeacon:${UUID_TEXT}-1-255`, iBeacon()],
        [`onekey:${MAC}`, ad(0x07, uuid128('a3e68a83-4c4d-4778-bd0a-829fb434a7a1'))],
    ];
    const publicRank = steps.findIndex(s => s[0] === MAC);
    for (let i = 1; i < steps.length; i++) {
        const [weak, weakPacket] = steps[i - 1];
        const [strong, strongPacket] = steps[i];
        // a public address is an id of its own: use a random one for everything below it
        const key = i >= publicRank ? PUB : `${MAC}1`.replace(/^a/, '0');
        const fix = (s: string): string => s.replace(MAC, key.slice(0, 12));
        it(`${strong} beats ${weak}, in any order`, () => {
            expect(identify([weakPacket, strongPacket], key)?.id).to.equal(fix(strong));
            expect(identify([strongPacket, weakPacket], key)?.id).to.equal(fix(strong));
        });
    }
    it('everything beats a static random address', () => {
        expect(identify([steps[0][1]], STATIC)?.id).to.equal('ad:0x180a');
    });
    it('an alias beats everything, also for a weak id', () => {
        const dir = new DeviceDirectory();
        dir.set('name:beacon', { id: 'key:tim', name: 'Schlüssel' });
        expect(identify([iBeacon(), name], PUB, dir)).to.include({ id: 'key:tim', name: 'Schlüssel' });
        expect(identify([name, iBeacon()], PUB, dir)?.id).to.equal('key:tim');
        dir.set('name:beacon', '');
        expect(identify([name, iBeacon()], PUB, dir)?.id).to.equal(`iBeacon:${UUID_TEXT}-1-255`);
    });
    it('keys of the settings are compared without upper/lower case', () => {
        const dir = new DeviceDirectory();
        dir.set(`iBeacon:${UUID_TEXT.toUpperCase()}-1-255`, { id: 'bag' });
        expect(identify([iBeacon()], PUB, dir)?.id).to.equal('bag');
    });
});

describe('ble-identify: rssi@1m', () => {
    const r = (packets: string[], key = NONRES, dir?: DeviceDirectory): number | undefined =>
        identify(packets, key, dir)?.rssi1m;
    it('beacon value', () => {
        expect(r([iBeacon()])).to.equal(-59);
        expect(r([mfr('acbe', `beac${UUID}00020003c500`)])).to.equal(-59);
        // Eddystone announces the power in 0 m
        expect(r([ad(0x16, `aafe00e7${zeros(18)}`)])).to.equal(-25 - 41);
    });
    it('by type', () => {
        expect(r([TX12 + mfr('4c00', `1005${zeros(5)}`)])).to.equal(-65);
        expect(r([TX12 + ad(0x03, 'edfe')])).to.equal(-69);
        expect(r([TX12 + ad(0x16, `6ffd${zeros(20)}`)])).to.equal(-77);
        expect(r([ad(0x03, 'e0ff')])).to.equal(-75);
        expect(r([ad(0x03, '95fe')])).to.equal(-75);
        expect(r([ad(0x03, '0318')])).to.equal(-77);
        expect(r([TX12 + ad(0x03, 'e0ff')])).to.equal(-53);
        expect(r([TX12 + ad(0x03, '0318')])).to.equal(-53);
        expect(r([ad(0x09, txt('x'))])).to.equal(-71);
    });
    it('onekey ignores the beacon and always uses the last case', () => {
        const onekey = ad(0x07, uuid128('a3e68a83-4c4d-4778-bd0a-829fb434a7a1'));
        expect(r([iBeacon(), TX12 + onekey])).to.equal(-71);
    });
    it('device settings have priority, also when stored for the alias', () => {
        const dir = new DeviceDirectory();
        dir.set(`iBeacon:${UUID_TEXT}-1-255`, { id: 'bag', 'rssi@1m': -50 });
        expect(r([iBeacon()], NONRES, dir)).to.equal(-50);
        const other = new DeviceDirectory();
        other.set(`iBeacon:${UUID_TEXT}-1-255`, { id: 'bag' });
        other.set('bag', { id: 'bag', 'rssi@1m': -55 });
        expect(r([iBeacon()], NONRES, other)).to.equal(-55);
    });
});

describe('ble-identify: broken data', () => {
    it('AD structures', () => {
        expect(parseAdvertisement('zz')).to.equal(undefined);
        expect(parseAdvertisement('020')).to.equal(undefined);
        expect(parseAdvertisement('')).to.deep.equal([]);
        expect(parseAdvertisement('00')).to.deep.equal([]);
        // length 0 ends the significant part
        expect(parseAdvertisement('0201060002010a')).to.have.length(1);
        // truncated: what came before stays
        expect(parseAdvertisement('02010609ff4c00')).to.have.length(1);
        expect(parseAdvertisement('05')).to.deep.equal([]);
        expect(parseAdvertisement('01ff')).to.have.length(1);
    });
    it('every prefix of real looking packets is survived', () => {
        for (const packet of [iBeacon(), ad(0x16, `aafe00e7${zeros(18)}`), ad(0x07, uuid128(UUID_TEXT)) + TX12]) {
            for (let i = 0; i <= packet.length; i++) {
                expect(() => identify([packet.slice(0, i)])).to.not.throw();
            }
        }
    });
    it('every company and AD type with short data is survived', () => {
        for (let type = 0; type < 256; type++) {
            for (const data of ['', '4c', '4c00', '4c0002', '4c0010', 'aafe', 'aafe00', 'd2fc', 'acbe', '0600']) {
                expect(() => identify([ad(type, data)])).to.not.throw();
            }
        }
    });
    it('names', () => {
        expect(normalizeName('--A  b--')).to.equal('a-b');
        expect(normalizeName('\u0000')).to.equal('');
    });
    it('a wrong packet does not change the id', () => {
        const address = new BleAddress(NONRES, 0);
        address.addPacket(iBeacon());
        expect(address.addPacket('xyz')).to.equal(false);
        expect(address.identify(new DeviceDirectory(), -65)?.id).to.equal(`iBeacon:${UUID_TEXT}-1-255`);
    });
});
