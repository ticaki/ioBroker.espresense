// This file extends the AdapterConfig type from "@types/iobroker"

// Augment the globally declared type ioBroker.AdapterConfig
declare global {
    namespace ioBroker {
        interface AdapterConfig {
            MQTTServerIp: string;
            MQTTUsername: string;
            MQTTPassword: string;
            MQTTServerPort: number;
            MQTTUseServer: boolean;
            unseenTime: number;
            MQTTHandleInterval: number;
            stateDetails: 'off' | 'slow' | 'live';
            stateFullRate: boolean;
            statePositionLive: boolean;
            selectedDevices: { name: string; id: string; entryRoom?: string }[];
            retainGlobal: boolean;
            roomHysteresis: number;
            roomMinDwell: number;
            entryRoom: string;
            doorSensorId: string;
            presenceLeaveTimeout: number;
            presenceDoorWindow: number;
            presenceFallback: number;
            entrances: { name: string; rooms: string[]; sensors: string[]; invert?: boolean }[];
            insideSeconds: number;
            homeStates: {
                device: string;
                state: string;
                away: 'take' | 'require' | 'off';
                present: 'take' | 'require' | 'off';
                gps?: { longitude?: string; accuracy?: string; radius: number };
            }[];
            nodeTuning: '' | 'default' | 'balanced' | 'fast' | 'custom';
            nodeSkipMs: number;
            nodeRssiWindowMs: number;
            nodeSkipDistance: number;
            panelsEnabled: boolean;
            panelsOwnFirmware: boolean;
            panelsIp: string;
            panelsPort: number;
            panelsUsername: string;
            panelsPassword: string;
            panelsTls: boolean;
            panelsVerifyTls: boolean;
            panelsSource: string;
            panelsScanner: boolean;
            panelsBeacon: number;
            panels: { mac: string; name: string }[];
            panelsKnownMacs: string;
            panelsIrks: string;
            panelsRefRssi: number;
            panelsRssiWindowMs: number;
            panelsSkipMs: number;
            panelsSkipDistance: number;
        }
    }
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
