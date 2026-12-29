import { expect } from 'chai';
import { coordinates, distanceM, gpsStates, homeByDistance, isCoordinate, positionOf, radiusOf } from './home-gps';

describe('home by coordinates', () => {
    const states = (roles: { [id: string]: string }): { _id: string; common: { role: string } }[] =>
        Object.entries(roles).map(([_id, role]) => ({ _id, common: { role } }));

    it('distance', () => {
        const berlin = { latitude: 52.52, longitude: 13.405 };
        expect(distanceM(berlin, { latitude: 48.1372, longitude: 11.5755 })).to.be.closeTo(504_000, 2000);
        expect(distanceM(berlin, berlin)).to.equal(0);
    });

    it('unusable coordinates', () => {
        expect(coordinates('50.5', 7)).to.deep.equal({ latitude: 50.5, longitude: 7 });
        expect(coordinates(0, 7)).to.deep.equal({ latitude: 0, longitude: 7 });
        for (const [lat, lon] of [
            [0, 0],
            [null, 7],
            ['', 7],
            [undefined, undefined],
            [91, 7],
            ['x', 7],
        ]) {
            expect(coordinates(lat, lon)).to.equal(undefined);
        }
    });

    it('both in one state', () => {
        const place = { latitude: 49.8, longitude: -7.4 };
        for (const text of ['49.8;-7.4', ' 49.8 ; -7.4 ', '49.8,-7.4', '49.8, -7.4', '49.8 -7.4']) {
            expect(positionOf({}, text, undefined), text).to.deep.equal(place);
        }
        for (const text of ['', '49.8', 49.8, '49.8;', '0;0', '1;2;3', 'at home', null, true]) {
            expect(positionOf({}, text, undefined), String(text)).to.equal(undefined);
        }
        expect(positionOf({ longitude: 'lon' }, 49.8, -7.4)).to.deep.equal(place);
    });

    it('away only if that is certain', () => {
        expect(homeByDistance(150, 150, 5000)).to.equal(true);
        expect(homeByDistance(200, 150, 7)).to.equal(false);
        expect(homeByDistance(1500, 150, 2000)).to.equal(undefined);
        expect(homeByDistance(200, 150)).to.equal(undefined);
        expect(homeByDistance(300, 150, null)).to.equal(false);
    });

    it('radius', () => {
        expect([undefined, 'x', 0, 300, 1e9].map(radiusOf)).to.deep.equal([150, 150, 50, 300, 10_000]);
    });

    it('the states next to the chosen one belong to it', () => {
        const all = states({
            'icloud.0.a.latitude': 'value.gps.latitude',
            'icloud.0.a.longitude': 'value.gps.longitude',
            'icloud.0.a.horizontalAccuracy': 'value.gps.accuracy',
            'icloud.0.a.accuracy': 'value',
            'icloud.0.a.coordinates': 'value.gps',
            'icloud.0.a.sub.longitude': 'value.gps.longitude',
            'icloud.0.b.longitude': 'value.gps.longitude',
        });
        const found = {
            state: 'icloud.0.a.latitude',
            longitude: 'icloud.0.a.longitude',
            accuracy: 'icloud.0.a.horizontalAccuracy',
        };
        expect(gpsStates('icloud.0.a.latitude', all)).to.deep.equal(found);
        expect(gpsStates('icloud.0.a.longitude', all)).to.deep.equal(found);
        expect(gpsStates('icloud.0.a.coordinates', all)).to.deep.equal({
            state: 'icloud.0.a.coordinates',
            accuracy: 'icloud.0.a.horizontalAccuracy',
        });
        expect(gpsStates('icloud.0.b.longitude', all)).to.equal(undefined);
    });

    it('roles', () => {
        const roles = [
            'value.gps.latitude',
            'value.gps.longitude',
            'value.gps',
            'value.gps.elevation',
            'value',
            undefined,
        ];
        expect(roles.map(role => isCoordinate({ common: { role } }))).to.deep.equal([
            true,
            true,
            true,
            false,
            false,
            false,
        ]);
    });
});
