export type room = {
    status: string;
    restart: boolean;
    max_distance: number;
    max_distance_ioBroker: number;
    absorption: number;
    tx_ref_rssi: number;
    rx_adj_rssi: number;
    rx_offset_rssi: number;
    ref_rssi: number;
    forget_ms: number;
    update_error: string;
    include: string;
    query: string;
    exclude: string;
    known_macs: string;
    count_ids: string;
    arduino_ota: boolean;
    auto_update: boolean;
    prerelease: boolean;
    motion: boolean;
    switch: boolean;
    button: boolean;
    pir_timeout: number;
    radar_timeout: number;
    button_1: boolean;
    switch_1_timeout: number;
    switch_2_timeout: number;
    button_1_timeout: number;
    button_2_timeout: number;
    known_irks: string;
    led_1: {
        state: boolean;
        brightness: number;
        color: {
            r: number;
            g: number;
            b: number;
        };
    };
    telemetry: {
        ip: string;
        uptime: number;
        firm: string;
        rssi: number;
        ver: string;
        count: number;
        adverts: number;
        seen: number;
        reported: number;
        freeHeap: number;
        maxHeap: number;
        scanStack: number;
        loopStack: number;
        bleStack: number;
    };
    positionsArray: string;
};

export type device = {
    mac: string;
    id: string;
    name: string;
    disc: string;
    idType: number;
    'rssi@1m': number;
    rawRssi: number;
    rssiVar: number;
    calibrate2m: boolean;
    rssi: number;
    raw: number;
    distance: number;
    friendlyRoomName: string;
    var: number;
    int: number;
    close: boolean;
};

export type additionalDevice = {
    convert: number;
    distanceConverted: number;
    convertFactor: number;
} & device;

export type settings = {
    id: string;
    name: string;
    rssi_at_1m: number;
};
