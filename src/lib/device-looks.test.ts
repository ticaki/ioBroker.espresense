import { expect } from 'chai';
import {
    DEVICE_ICONS,
    DeviceLooks,
    iconSvg,
    iconUri,
    isQualityColor,
    LOOK_COLORS,
    lookChange,
    parseLooks,
    suggestIcon,
    type DeviceLook,
} from './device-looks';

describe('looks of the devices', () => {
    const create = (looks: DeviceLook[] = []): { looks: DeviceLooks; saved: DeviceLook[][] } => {
        const saved: DeviceLook[][] = [];
        const result = new DeviceLooks(l => saved.push(l));
        result.load(looks);
        return { looks: result, saved };
    };

    it('icon after name and id', () => {
        const expected: [string, string | undefined, string][] = [
            ['phone:tim', undefined, 'phone'],
            ['phone:tim', 'Tims Uhr', 'watch'],
            ['phone:tim', 'Tim', 'phone'],
            ['apple:iphone15-2', undefined, 'phone'],
            ['apple:ipad13-4', undefined, 'tablet'],
            ['x', 'iPad von Anna', 'tablet'],
            ['x', 'Galaxy Tab S9', 'tablet'],
            ['watch_anna', undefined, 'watch'],
            ['x', 'AirPods Pro', 'headphones'],
            ['x', 'Air Pods', 'headphones'],
            ['x', 'Headphones', 'headphones'],
            ['x', 'Kopfhörer', 'headphones'],
            ['tile:d8f3', undefined, 'key'],
            ['x', 'AirTag', 'key'],
            ['x', 'Autoschlüssel', 'key'],
            ['x', 'Handtasche', 'bag'],
            ['x', 'Rucksack', 'bag'],
            ['x', 'Hund Bello', 'dog'],
            ['x', 'Katze', 'cat'],
            ['x', 'Auto', 'car'],
            ['x', 'Location', 'phone'],
            ['iBeacon:e5ca1ade-f007-ba11-0000-000000000000-1-2', undefined, 'phone'],
        ];
        for (const [id, name, icon] of expected) {
            expect(suggestIcon(name, id), `${name} ${id}`).to.equal(icon);
        }
    });

    it('no colour looks like the quality of a room', () => {
        expect(LOOK_COLORS.filter(isQualityColor)).to.deep.equal([]);
        for (const color of ['#2e7d32', '#fbc02d', '#d32f2f', '#ff9800', '#1b5e20', '#7f0000', '#cddc39', '#00ff00']) {
            expect(isQualityColor(color), color).to.equal(true);
        }
        for (const color of ['#000000', '#ffffff', '#9e9e9e', '#0000ff']) {
            expect(isQualityColor(color), color).to.equal(false);
        }
    });

    it('every device gets another colour and keeps it', () => {
        const { looks, saved } = create();
        const devices = LOOK_COLORS.map((_, i) => `d${i}`);
        expect(devices.map(device => looks.ensure({ device }).color)).to.deep.equal(LOOK_COLORS);
        expect(saved).to.have.length(devices.length);
        // more devices than colours
        expect(looks.ensure({ device: 'more' }).color).to.equal(LOOK_COLORS[0]);
        expect(looks.ensure({ device: 'even_more' }).color).to.equal(LOOK_COLORS[1]);
        const count = saved.length;
        expect(looks.ensure({ device: 'd3', name: 'Watch' })).to.deep.equal({
            device: 'd3',
            icon: 'phone',
            color: LOOK_COLORS[3],
        });
        expect(saved).to.have.length(count);
        const again = create(parseLooks(JSON.parse(JSON.stringify(saved.at(-1)))));
        expect(again.looks.list).to.deep.equal(looks.list);
    });

    it('proposals are different from each other and not stored', () => {
        const { looks, saved } = create();
        looks.ensure({ device: 'phone' });
        const list = looks.propose([
            { device: 'watch', id: 'watch:1' },
            { device: 'phone' },
            { device: 'b', name: 'Bag' },
        ]);
        expect(list).to.deep.equal([
            { device: 'watch', icon: 'watch', color: LOOK_COLORS[1] },
            { device: 'phone', icon: 'phone', color: LOOK_COLORS[0] },
            { device: 'b', icon: 'bag', color: LOOK_COLORS[2] },
        ]);
        expect(looks.list).to.have.length(1);
        expect(saved).to.have.length(1);
    });

    it('the user chooses icon or colour, unusable ones are refused', () => {
        const { looks, saved } = create();
        const device = { device: 'phone' };
        expect(looks.choose(device, 'dog', undefined)).to.equal(undefined);
        expect(looks.get('phone')).to.deep.equal({ device: 'phone', icon: 'dog', color: LOOK_COLORS[0] });
        expect(looks.choose(device, undefined, '#ABCDEF')).to.equal(undefined);
        expect(looks.get('phone')).to.deep.equal({ device: 'phone', icon: 'dog', color: '#abcdef' });
        const count = saved.length;
        expect(looks.choose(device, 'house', undefined)).to.equal('icon');
        for (const color of ['red', '#fff', 1, '#e53935']) {
            expect(looks.choose(device, undefined, color), String(color)).to.equal('color');
        }
        expect(saved).to.have.length(count);
        // nothing chosen: the proposal becomes fixed
        expect(looks.choose({ device: 'w', name: 'Watch' }, undefined, undefined)).to.equal(undefined);
        expect(looks.get('w')).to.include({ icon: 'watch' });
    });

    it('unusable stored looks are dropped', () => {
        const good = { device: 'a', icon: 'cat', color: '#1e88e5' };
        expect(
            parseLooks([good, good, null, 1, { ...good, device: '' }, { ...good, device: 'b', color: 'x' }]),
        ).to.deep.equal([good]);
        expect(parseLooks([{ ...good, icon: 'later' }])).to.deep.equal([{ ...good, icon: 'phone' }]);
        expect(parseLooks({})).to.equal(undefined);
    });

    it('the icon is a small SVG', () => {
        for (const icon of DEVICE_ICONS) {
            const uri = iconUri(icon, '#1e88e5');
            expect(uri).to.match(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/);
            expect(uri.length, icon).to.be.lessThan(1500);
            expect(atob(uri.split(',')[1])).to.equal(iconSvg(icon, '#1e88e5'));
        }
        // stands out from light and dark colours
        expect(iconSvg('dog', '#4dd0e1')).to.include('stroke="#212121"');
        expect(iconSvg('dog', '#1a237e')).to.include('stroke="#ffffff"');
    });

    describe('object of the device', () => {
        const look: DeviceLook = { device: 'a', icon: 'cat', color: '#1e88e5' };
        const uri = iconUri('cat', '#1e88e5');
        const native = { look: { icon: 'cat', color: '#1e88e5' } };

        it('gets icon and colour, then nothing is written any more', () => {
            expect(lookChange({}, undefined, look, false)).to.deep.equal({
                common: { icon: uri, color: '#1e88e5' },
                native,
            });
            expect(lookChange({ icon: uri, color: '#1e88e5' }, native.look, look, false)).to.equal(undefined);
        });

        it('what the adapter wrote follows a change', () => {
            const before = { icon: iconUri('dog', '#8e24aa'), color: '#8e24aa' };
            expect(lookChange(before, { icon: 'dog', color: '#8e24aa' }, look, false)).to.deep.equal({
                common: { icon: uri, color: '#1e88e5' },
                native,
            });
        });

        it('what the user set in ioBroker stays, until they choose in the admin', () => {
            const own = { icon: '/icons/tim.png', color: '#ff0000' };
            expect(lookChange(own, undefined, look, false)).to.equal(undefined);
            expect(lookChange(own, native.look, look, false)).to.equal(undefined);
            expect(lookChange({ icon: own.icon }, undefined, look, false)?.common).to.deep.equal({ color: '#1e88e5' });
            expect(lookChange(own, native.look, look, true)?.common).to.deep.equal({ icon: uri, color: '#1e88e5' });
        });
    });
});
