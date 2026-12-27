/*
    ioBroker.espresense: widgets for vis and vis-2

    Device map: asks the adapter every few seconds where the devices are (message widgetMap) and draws them on the plan.
    Plan and icons are only sent again if they changed. Written without build step and for old browsers of wall tablets.
*/
/* global $, vis, systemDictionary */
'use strict';

// names of the attributes in the editor
$.extend(true, systemDictionary, {
    instance: {
        en: 'Instance',
        de: 'Instanz',
        ru: 'Экземпляр',
        pt: 'Instância',
        nl: 'Instantie',
        fr: 'Instance',
        it: 'Istanza',
        es: 'Instancia',
        pl: 'Instancja',
        uk: 'Екземпляр',
        'zh-cn': '实例',
    },
    floor: {
        en: 'Floor (name, empty: base floor)',
        de: 'Etage (Name, leer: Basisetage)',
        ru: 'Этаж (название, пусто: базовый)',
        pt: 'Piso (nome, vazio: piso base)',
        nl: 'Verdieping (naam, leeg: basisverdieping)',
        fr: 'Étage (nom, vide : étage de base)',
        it: 'Piano (nome, vuoto: piano base)',
        es: 'Planta (nombre, vacío: planta base)',
        pl: 'Piętro (nazwa, puste: piętro bazowe)',
        uk: 'Поверх (назва, порожньо: базовий)',
        'zh-cn': '楼层（名称，留空：基准楼层）',
    },
    floorSelect: {
        en: 'Choose the floor',
        de: 'Etagenauswahl',
        ru: 'Выбор этажа',
        pt: 'Escolher o piso',
        nl: 'Verdieping kiezen',
        fr: "Choix de l'étage",
        it: 'Scelta del piano',
        es: 'Elegir la planta',
        pl: 'Wybór piętra',
        uk: 'Вибір поверху',
        'zh-cn': '选择楼层',
    },
    onlyDevices: {
        en: 'Only these devices (names, comma separated)',
        de: 'Nur diese Geräte (Namen, mit Komma getrennt)',
        ru: 'Только эти устройства (имена через запятую)',
        pt: 'Apenas estes dispositivos (nomes, separados por vírgula)',
        nl: 'Alleen deze apparaten (namen, gescheiden door komma)',
        fr: 'Seulement ces appareils (noms, séparés par des virgules)',
        it: 'Solo questi dispositivi (nomi, separati da virgola)',
        es: 'Solo estos dispositivos (nombres, separados por comas)',
        pl: 'Tylko te urządzenia (nazwy, oddzielone przecinkami)',
        uk: 'Лише ці пристрої (назви через кому)',
        'zh-cn': '仅这些设备（名称，用逗号分隔）',
    },
    roomNames: {
        en: 'Names of the rooms',
        de: 'Raumnamen',
        ru: 'Названия комнат',
        pt: 'Nomes das divisões',
        nl: 'Namen van de kamers',
        fr: 'Noms des pièces',
        it: 'Nomi delle stanze',
        es: 'Nombres de las habitaciones',
        pl: 'Nazwy pomieszczeń',
        uk: 'Назви кімнат',
        'zh-cn': '房间名称',
    },
    deviceNames: {
        en: 'Names of the devices',
        de: 'Gerätenamen',
        ru: 'Названия устройств',
        pt: 'Nomes dos dispositivos',
        nl: 'Namen van de apparaten',
        fr: 'Noms des appareils',
        it: 'Nomi dei dispositivi',
        es: 'Nombres de los dispositivos',
        pl: 'Nazwy urządzeń',
        uk: 'Назви пристроїв',
        'zh-cn': '设备名称',
    },
    furniture: {
        en: 'Furniture',
        de: 'Möbel',
        ru: 'Мебель',
        pt: 'Móveis',
        nl: 'Meubels',
        fr: 'Meubles',
        it: 'Mobili',
        es: 'Muebles',
        pl: 'Meble',
        uk: 'Меблі',
        'zh-cn': '家具',
    },
    darkColors: {
        en: 'Dark colours',
        de: 'Dunkle Farben',
        ru: 'Тёмные цвета',
        pt: 'Cores escuras',
        nl: 'Donkere kleuren',
        fr: 'Couleurs sombres',
        it: 'Colori scuri',
        es: 'Colores oscuros',
        pl: 'Ciemne kolory',
        uk: 'Темні кольори',
        'zh-cn': '深色',
    },
});

vis.binds.espresense = (function () {
    var SVG = 'http://www.w3.org/2000/svg';
    var XLINK = 'http://www.w3.org/1999/xlink';
    /** how often the adapter is asked; it writes positions only every few seconds anyway */
    var POLL_MS = 2000;
    /** an answer that did not come within this time is not waited for any longer */
    var ANSWER_MS = 10000;
    /** free border around the plan (px) */
    var BORDER = 14;
    /** a room gets its name if it is at least this large on the screen (px²) */
    var NAME_AREA = 2500;
    var DOOR = '#c98b4f';
    var WINDOW = '#5aa9e6';
    var COLORS = {
        light: { room: '#ffffff', wall: '#546e7a', text: '#444444', faint: '#888888', halo: '#ffffff' },
        dark: { room: '#2a2a2a', wall: '#9aa4ad', text: '#eeeeee', faint: '#999999', halo: '#1e1e1e' },
    };
    var ATTRIBUTES = [
        'instance',
        'floor',
        'floorSelect',
        'onlyDevices',
        'roomNames',
        'deviceNames',
        'furniture',
        'darkColors',
    ];
    var TEXTS = {
        noAnswer: {
            en: 'The adapter %s does not answer',
            de: 'Der Adapter %s antwortet nicht',
        },
        noMap: {
            en: 'No map yet: add a picture or a plan in the settings of the adapter, tab "Floorplan"',
            de: 'Noch keine Karte: in den Einstellungen des Adapters im Reiter „Grundriss“ ein Bild oder einen Plan hinterlegen',
        },
    };

    function text(key, value) {
        var lang = (typeof vis === 'object' && vis.language) || 'en';
        return (TEXTS[key][lang] || TEXTS[key].en).replace('%s', value === undefined ? '' : value);
    }

    /** Checkboxes arrive as boolean or as text, depending on the version of vis. */
    function isOn(value, fallback) {
        if (value === undefined || value === null || value === '') {
            return fallback;
        }
        return value === true || value === 'true';
    }

    function svg(name, attrs, parent) {
        var node = document.createElementNS(SVG, name);
        for (var key in attrs) {
            if (Object.prototype.hasOwnProperty.call(attrs, key) && attrs[key] !== undefined) {
                node.setAttribute(key, attrs[key]);
            }
        }
        if (parent) {
            parent.appendChild(node);
        }
        return node;
    }

    function image(href, attrs, parent) {
        var node = svg('image', attrs, parent);
        node.setAttribute('href', href);
        node.setAttributeNS(XLINK, 'xlink:href', href);
        return node;
    }

    function clear(node) {
        while (node.firstChild) {
            node.removeChild(node.firstChild);
        }
    }

    /** Corners of the picture behind the plan, see src-admin/src/sketch.ts */
    function sketchCorners(sketch) {
        var a = (sketch.rotation * Math.PI) / 180;
        var w = sketch.width / 2;
        var h = w * sketch.aspect;
        return [
            [-w, h],
            [w, h],
            [w, -h],
            [-w, -h],
        ].map(function (c) {
            return [
                sketch.x + c[0] * Math.cos(a) + c[1] * Math.sin(a),
                sketch.y - c[0] * Math.sin(a) + c[1] * Math.cos(a),
            ];
        });
    }

    function create(el, source) {
        // vis hands over an observable, vis-2 a plain object
        var data = {};
        ATTRIBUTES.forEach(function (name) {
            data[name] = source && typeof source.attr === 'function' ? source.attr(name) : source && source[name];
        });
        var instance = parseInt(data.instance, 10);
        var map = {
            el: el,
            adapter: 'espresense.' + (isFinite(instance) && instance >= 0 ? instance : 0),
            wantedFloor: String(data.floor || '')
                .trim()
                .toLowerCase(),
            floorSelect: isOn(data.floorSelect, true),
            roomNames: isOn(data.roomNames, true),
            deviceNames: isOn(data.deviceNames, true),
            furniture: isOn(data.furniture, false),
            colors: isOn(data.darkColors, false) ? COLORS.dark : COLORS.light,
            only: String(data.onlyDevices || '')
                .split(',')
                .map(function (name) {
                    return name.trim().toLowerCase();
                })
                .filter(function (name) {
                    return !!name;
                }),
            rev: undefined,
            plan: undefined,
            looks: {},
            devices: [],
            /** floor chosen by the user; undefined = the one of the settings */
            floor: undefined,
            width: 0,
            height: 0,
            view: undefined,
            marks: {},
            asked: 0,
            count: 0,
            since: 0,
            started: Date.now(),
            attached: false,
            timer: undefined,
            observer: undefined,
        };

        el.className += isOn(data.darkColors, false) ? ' espresense-map-dark' : '';
        map.floorsEl = document.createElement('div');
        map.floorsEl.className = 'espresense-map-floors';
        map.floorsEl.style.display = 'none';
        map.planEl = document.createElement('div');
        map.planEl.className = 'espresense-map-plan';
        map.noteEl = document.createElement('div');
        map.noteEl.className = 'espresense-map-note';
        map.noteEl.style.display = 'none';
        el.appendChild(map.floorsEl);
        el.appendChild(map.planEl);
        el.appendChild(map.noteEl);
        map.svgEl = svg('svg', {}, map.planEl);
        map.planLayer = svg('g', {}, map.svgEl);
        map.deviceLayer = svg('g', {}, map.svgEl);
        return map;
    }

    /** The floor that is shown; undefined if the plan has only one. */
    function shownFloor(map) {
        var floors = (map.plan && map.plan.floors) || [];
        if (!floors.length) {
            return undefined;
        }
        var i;
        for (i = 0; i < floors.length; i++) {
            if (floors[i].id === map.floor) {
                return map.floor;
            }
        }
        for (i = 0; i < floors.length; i++) {
            if (
                map.wantedFloor &&
                (floors[i].id.toLowerCase() === map.wantedFloor || floors[i].name.toLowerCase() === map.wantedFloor)
            ) {
                return floors[i].id;
            }
        }
        return map.plan.base || floors[0].id;
    }

    /** What is on the shown floor; what does not know its floor is shown on all of them. */
    function onFloor(map, item) {
        var floor = shownFloor(map);
        return floor === undefined || item.floor === undefined || item.floor === floor;
    }

    function wanted(map, device) {
        var look = map.looks[device.id];
        if (!look) {
            return false;
        }
        return (
            !map.only.length ||
            map.only.indexOf(look.name.toLowerCase()) >= 0 ||
            map.only.indexOf(device.id.toLowerCase()) >= 0
        );
    }

    function placed(device) {
        return typeof device.x === 'number' && typeof device.y === 'number';
    }

    /** Scale and offset: the same on all floors, so that nothing jumps when another one is chosen. */
    function fit(map) {
        var plan = map.plan || {};
        var points = [];
        (plan.rooms || []).forEach(function (r) {
            points = points.concat(r.points);
        });
        (plan.walls || []).forEach(function (w) {
            points.push(w.a, w.b);
        });
        if (plan.sketch) {
            points = points.concat(sketchCorners(plan.sketch));
        }
        if (!points.length) {
            // no map at all: around the devices
            map.devices.forEach(function (d) {
                if (placed(d) && wanted(map, d)) {
                    points.push([d.x - 2, d.y - 2], [d.x + 2, d.y + 2]);
                }
            });
        }
        if (!points.length || map.width < 2 * BORDER + 10 || map.height < 2 * BORDER + 10) {
            return undefined;
        }
        var minX = Infinity;
        var maxX = -Infinity;
        var minY = Infinity;
        var maxY = -Infinity;
        points.forEach(function (p) {
            minX = Math.min(minX, p[0]);
            maxX = Math.max(maxX, p[0]);
            minY = Math.min(minY, p[1]);
            maxY = Math.max(maxY, p[1]);
        });
        var spanX = Math.max(maxX - minX, 0.5);
        var spanY = Math.max(maxY - minY, 0.5);
        var scale = Math.min((map.width - 2 * BORDER) / spanX, (map.height - 2 * BORDER) / spanY);
        return {
            scale: scale,
            // y grows upwards in the plan and downwards on the screen
            x: (map.width - spanX * scale) / 2 - minX * scale,
            y: (map.height - spanY * scale) / 2 + maxY * scale,
        };
    }

    function screen(view, p) {
        return [Math.round((view.x + p[0] * view.scale) * 10) / 10, Math.round((view.y - p[1] * view.scale) * 10) / 10];
    }

    function path(view, points) {
        return points
            .map(function (p) {
                return screen(view, p).join(',');
            })
            .join(' ');
    }

    function line(view, part, attrs, parent) {
        var a = screen(view, part.a);
        var b = screen(view, part.b);
        attrs.x1 = a[0];
        attrs.y1 = a[1];
        attrs.x2 = b[0];
        attrs.y2 = b[1];
        return svg('line', attrs, parent);
    }

    function label(content, attrs, colors, parent) {
        attrs.stroke = colors.halo;
        attrs['stroke-width'] = 3;
        attrs['stroke-linejoin'] = 'round';
        attrs['paint-order'] = 'stroke';
        var node = svg('text', attrs, parent);
        node.textContent = content;
        return node;
    }

    function drawPlan(map) {
        var layer = map.planLayer;
        var view = map.view;
        var plan = map.plan;
        var colors = map.colors;
        clear(layer);
        if (!view || !plan) {
            return;
        }
        if (plan.sketch) {
            var centre = screen(view, [plan.sketch.x, plan.sketch.y]);
            var width = plan.sketch.width * view.scale;
            var height = width * plan.sketch.aspect;
            image(
                '../' + map.adapter + '/' + plan.sketch.file,
                {
                    x: centre[0] - width / 2,
                    y: centre[1] - height / 2,
                    width: width,
                    height: height,
                    preserveAspectRatio: 'none',
                    opacity: plan.sketch.opacity,
                    transform: 'rotate(' + plan.sketch.rotation + ' ' + centre[0] + ' ' + centre[1] + ')',
                },
                layer,
            );
        }
        var rooms = plan.rooms.filter(function (r) {
            return onFloor(map, r);
        });
        rooms.forEach(function (r) {
            svg('polygon', { points: path(view, r.points), fill: colors.room, 'fill-opacity': 0.6 }, layer);
        });
        if (map.furniture) {
            plan.furniture.forEach(function (f) {
                if (onFloor(map, f)) {
                    svg(
                        'polygon',
                        {
                            points: path(view, f.points),
                            fill: 'none',
                            stroke: colors.wall,
                            'stroke-width': 1,
                            'stroke-opacity': 0.7,
                        },
                        layer,
                    );
                }
            });
        }
        plan.walls.forEach(function (w) {
            if (onFloor(map, w)) {
                line(
                    view,
                    w,
                    {
                        stroke: colors.wall,
                        'stroke-width': Math.max(w.thickness * view.scale, 2),
                        'stroke-linecap': w.exterior ? 'butt' : 'round',
                    },
                    layer,
                );
            }
        });
        plan.openings.forEach(function (o) {
            if (onFloor(map, o)) {
                line(
                    view,
                    o,
                    { stroke: o.kind === 'door' ? DOOR : WINDOW, 'stroke-width': Math.max(0.12 * view.scale, 3) },
                    layer,
                );
            }
        });
        if (map.roomNames) {
            rooms.forEach(function (r) {
                if (r.area * view.scale * view.scale > NAME_AREA) {
                    var at = screen(view, r.label);
                    label(
                        r.name,
                        { x: at[0], y: at[1], 'font-size': 12, 'text-anchor': 'middle', fill: colors.faint },
                        colors,
                        layer,
                    );
                }
            });
        }
    }

    function drawMark(map, look) {
        var mark = svg('g', { class: 'espresense-map-device' }, map.deviceLayer);
        image(
            'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(look.icon),
            { x: -11, y: -11, width: 22, height: 22 },
            mark,
        );
        var name;
        if (map.deviceNames) {
            name = label(look.name, { x: 15, y: 4, 'font-size': 11, fill: map.colors.text }, map.colors, mark);
        }
        return { node: mark, title: svg('title', {}, mark), name: name };
    }

    /** Devices keep their element, so that they move instead of jumping. */
    function drawDevices(map) {
        var seen = {};
        if (map.view) {
            map.devices.forEach(function (d) {
                if (!placed(d) || !wanted(map, d) || !onFloor(map, d)) {
                    return;
                }
                var look = map.looks[d.id];
                var mark = map.marks[d.id] || (map.marks[d.id] = drawMark(map, look));
                var at = screen(map.view, [d.x, d.y]);
                // as style: only then the browser moves it smoothly
                mark.node.style.transform = 'translate(' + at[0] + 'px,' + at[1] + 'px)';
                mark.title.textContent = look.name + (d.room ? ' (' + d.room + ')' : '');
                seen[d.id] = true;
            });
        }
        for (var id in map.marks) {
            if (Object.prototype.hasOwnProperty.call(map.marks, id) && !seen[id]) {
                map.deviceLayer.removeChild(map.marks[id].node);
                delete map.marks[id];
            }
        }
    }

    /** Everything is drawn again at its place, without movement: another floor, size or plan. */
    function redraw(map) {
        map.view = fit(map);
        drawPlan(map);
        clear(map.deviceLayer);
        map.marks = {};
        drawDevices(map);
    }

    function drawFloors(map) {
        var floors = (map.plan && map.plan.floors) || [];
        var shown = map.floorSelect && floors.length > 1;
        map.floorsEl.style.display = shown ? '' : 'none';
        if (!shown) {
            clear(map.floorsEl);
            return;
        }
        // devices on a floor that is not shown must not simply disappear
        var count = {};
        map.devices.forEach(function (d) {
            if (d.floor && placed(d) && wanted(map, d)) {
                count[d.floor] = (count[d.floor] || 0) + 1;
            }
        });
        var current = shownFloor(map);
        var buttons = map.floorsEl.childNodes;
        if (buttons.length !== floors.length) {
            clear(map.floorsEl);
            floors.forEach(function () {
                var button = document.createElement('button');
                button.type = 'button';
                button.onclick = function () {
                    map.floor = button.getAttribute('data-floor');
                    drawFloors(map);
                    redraw(map);
                };
                map.floorsEl.appendChild(button);
            });
        }
        floors.forEach(function (f, i) {
            var caption = f.name + (count[f.id] ? ' (' + count[f.id] + ')' : '');
            if (buttons[i].textContent !== caption) {
                buttons[i].textContent = caption;
            }
            buttons[i].setAttribute('data-floor', f.id);
            buttons[i].className = 'espresense-map-floor' + (f.id === current ? ' espresense-map-active' : '');
        });
    }

    function note(map, content) {
        if (map.noteEl.textContent !== content) {
            map.noteEl.textContent = content;
        }
        map.noteEl.style.display = content ? '' : 'none';
    }

    /** The size changed, or the bar with the floors appeared: the plan has to fit again. */
    function measure(map) {
        var width = map.planEl.clientWidth;
        var height = map.planEl.clientHeight;
        if (width !== map.width || height !== map.height) {
            map.width = width;
            map.height = height;
            redraw(map);
        }
    }

    function take(map, answer) {
        var changed = false;
        if (answer.plan && answer.looks) {
            map.plan = answer.plan;
            map.looks = {};
            answer.looks.forEach(function (look) {
                map.looks[look.id] = look;
            });
            changed = true;
        }
        map.rev = answer.rev;
        map.devices = answer.devices;
        drawFloors(map);
        var empty =
            !!map.plan &&
            !map.plan.rooms.length &&
            !map.plan.walls.length &&
            !map.plan.sketch &&
            !map.devices.some(function (d) {
                return placed(d) && wanted(map, d);
            });
        note(map, empty ? text('noMap') : '');
        var size = map.width + ' ' + map.height;
        measure(map);
        if (size !== map.width + ' ' + map.height) {
            return; // drawn again already
        }
        if (changed || !map.view) {
            redraw(map);
        } else {
            drawDevices(map);
        }
    }

    function ask(map) {
        var now = Date.now();
        // counted from the first question without answer, not from the time the view was hidden
        map.since = map.since || now;
        if (now - map.since >= ANSWER_MS) {
            note(map, text('noAnswer', map.adapter));
        }
        if (map.asked && now - map.asked < ANSWER_MS) {
            return;
        }
        var count = ++map.count;
        map.asked = now;
        vis.conn.sendTo(map.adapter, 'widgetMap', { rev: map.rev || '' }, function (answer) {
            if (count !== map.count) {
                return; // out of date
            }
            map.asked = 0;
            if (answer && typeof answer.rev === 'string' && Array.isArray(answer.devices)) {
                map.since = 0;
                take(map, answer);
            }
        });
    }

    function stop(map) {
        if (map.timer) {
            clearInterval(map.timer);
            map.timer = undefined;
        }
        if (map.observer) {
            map.observer.disconnect();
            map.observer = undefined;
        }
    }

    function tick(map) {
        var inPage = document.body.contains(map.el);
        if (inPage) {
            map.attached = true;
        } else if (map.attached || Date.now() - map.started > 30000) {
            // the view was closed without telling
            stop(map);
            return;
        }
        // a view that is not shown, or a tab in the background
        if (!inPage || document.hidden || map.el.offsetParent === null) {
            map.since = 0;
            return;
        }
        measure(map);
        ask(map);
    }

    return {
        /**
         * Device map.
         *
         * @param el body of the widget, as element or wrapped by jQuery
         * @param data attributes of the widget
         */
        map: function (el, data) {
            el = $(el)[0];
            if (!el) {
                return;
            }
            var map = create(el, data);
            map.timer = setInterval(function () {
                tick(map);
            }, POLL_MS);
            if (typeof ResizeObserver === 'function') {
                map.observer = new ResizeObserver(function () {
                    measure(map);
                });
                map.observer.observe(map.planEl);
            }
            // the element is put into the page after this call
            setTimeout(function () {
                $(el)
                    .closest('.vis-widget')
                    .data('destroy', function () {
                        stop(map);
                    });
                tick(map);
            }, 0);
        },
    };
})();
