# Older changes
## 1.0.0 (2026-12-18)
- (ticaki) **BREAKING**: Node.js >= 22.19 and admin >= 7.6.20 are required
- (ticaki) **BREAKING**: ESPresense firmware v5 is required (calibration model, settings, inputs/outputs/LEDs); the adapter warns about older nodes
- (ticaki) **BREAKING**: `positionQuality` is now the residual of the position fit in metres (0 = perfect) instead of an internal value (default -100); the position is calculated differently (see below)
- (ticaki) **BREAKING**: removed `global.positionsArray`, `global.status`, `settings.<id>.max_distance_ioBroker`; `rooms.<node>.status` is read-only
- (ticaki) **BREAKING**: retained `espresense/rooms/*/<key>/set` messages are no longer cleared on adapter start (clearing restarted and reset all nodes); remove old retained commands with an MQTT tool if needed
- (ticaki) New position calculation: weighted least squares over all nodes (from 3 nodes, also nodes along a hallway), Kalman smoothing that follows real moves immediately
- (ticaki) Room assignment with hysteresis: `devices.<id>.room` / `roomDistance`, `rooms.<node>.devices` / `occupancy`
- (ticaki) Coming home: entry room per device, optional door contact, `devices.<id>.home` / `presenceEvent` (fixed #74)
- (ticaki) Calibration: per-device rssi@1m (`settings.<id>.config.rssi_at_1m`) and calibration button `devices.<id>.<node>.calibrate2m`
- (ticaki) Complete ESPresense v5 MQTT API: all node settings (rx_offset_rssi, ref_rssi, skip_*, rssi_window_ms, requery_ms, count_*, forget_ms, ...), name, update, enroll/cancelEnroll, input_<n>, output_<n>, led_<n> control, energy meter and sensors; commands are never retained
- (ticaki) Node tuning profiles (report rate / RSSI smoothing) in the instance settings
- (ticaki) Floorplan / calibration tab in the instance settings: drag nodes, compare plan and measured node distances, device positions and distance circles
- (ticaki) Port field suggests the next free port for the built-in MQTT server; the port is reported to the used-resources registry of js-controller 8
- (ticaki) Built-in MQTT server: aedes 2.1 with current security fixes, max. 100 subscriptions per client
- (ticaki) Fixed: every adapter start restarted all ESPresense nodes and reset their settings
- (ticaki) Fixed crash when a device alias is removed in ESPresense (fixed #166)
- (ticaki) Fixed crashes on malformed MQTT messages (payloads that are not JSON objects, topics with missing levels, device ids like `__proto__`)
- (ticaki) Fixed: a new instance did not start until the settings were saved once (missing default for the MQTT port)
- (ticaki) Fixed: writing `max_distance_ioBroker` also sent a useless MQTT command to the node
- (ticaki) Dependencies updated, @iobroker/testing 6 (fixed #228), Node.js 26 added to the tests (fixed #222)
- (ticaki) Removed obsolete pull_request_target workflow (fixed #225), npm release via trusted publishing (fixed #133)
- (ticaki) English documentation in the README

## 0.6.3 (2025-02-06)
* (ticaki) Position quality added. 0 is best value

## 0.6.1 (2025-02-06)
* (ticaki) downgrade level to 8.0.1

## 0.6.0 (2025-02-05)
* (ticaki) Position determination with permitted massive deviation added.

## 0.5.0 (2025-01-28)
* (ticaki) Simple room detection integrated
* (ticaki) Friendly room name added to devices
* (ticaki) global commands now work.
* (ticaki) Data point var added.

## 0.4.8 (2025-01-18)
* (ticaki) Devices can be renamed in the configuration.
* (ticaki) Removing devices works now!.

## 0.4.7 (2025-01-17)
* (ticaki) Removing devices now works.

## 0.4.6 (2024-11-29)
* (ticaki) repository checker problems fixed

## 0.4.5 (2024-11-29)
* (ticaki) dependencies updated

## 0.4.4 (2024-01-18)
* (ticaki) The time period over which incoming Mqtt messages are collected can be configured. min. 1 sec max. (2^31-1) / 1000 sec

## 0.4.3 (2024-01-14)
* (ticaki) Collect incoming MQTT messages and process them every 5 seconds

## 0.4.2 (2024-01-05)
* (ticaki) New state for actual distance/conversion factor and calculated distance

## 0.4.1 (2023-12-30)
* (ticaki) fixed: no names. (2. try)

## 0.4.0 (2023-12-30)
* (ticaki) fixed: no names.
* (ticaki) Added: global esp32 configuration (retained)

## 0.3.0 (2023-12-23)
* (ticaki) Breaking Change: move datadir from node_modules/iobroker.espresense/mydp to iobroker-data/espresense.0 (instance). move the files there and use iobroker fix after it.

## 0.2.1 (2023-12-21)
* (ticaki) fixed: object not exist sometimes.

## 0.2.0 (2023-12-21)
* (ticaki) Add/Remove Devices

## 0.1.3 (2023-12-21)
* (ticaki) prepare for lastest

## 0.1.2 (2023-12-21)
* (ticaki) add common.name to states

## 0.1.1 (2023-12-20)
* (ticaki) fixed: sometimes adapter crashed after login.

## 0.1.0 (2023-12-20)
* (ticaki) Added: send configuration datapoints to esp

## 0.0.3 (2023-12-19)
* (ticaki) Added: Mqtt Server with file db

## 0.0.2 (2023-12-18)
* (ticaki) initial release
