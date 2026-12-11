# Robesma Local — Roborock control from your phone, no server

Control your Roborock vacuum (V1 protocol models, e.g. Q7 Max) directly from
this app: sign in with the code emailed by Roborock, and talk to the vacuum
over Roborock's cloud MQTT — **no backend server to run, host or pay for**.
Everything (login session, device choice, room names) stays on your phone.

This is the sibling of the main Robesma project (Kotlin app + FastAPI
backend): same job, different architecture. Use this repo if you don't want
to set up a server.

```
[This app] --HTTPS login--> Roborock cloud ( REST )
[This app] --MQTTS + AES--> Roborock cloud ( MQTT ) --> [your vacuum]
```

## What it does

- Email-code sign-in (no password stored anywhere; Roborock sends a code)
- Robot status + battery, room list with tap-to-clean and long-press rename
- Clean whole house / selected rooms, dock, pause, resume (continues the
  same job after a charging break), stop
- Multiple maps: picker when the robot has 2+ maps, with a per-map delete
  (two confirmations) — handy for removing an empty leftover map
- Remap (delete map + quick mapping) behind a confirmation dialog
- Optional child lock using the phone's own screen lock (PIN, pattern or
  biometric), off by default

## Supported robots

Roborock vacuums on the **V1 protocol** (`pv = "1.0"`): S4/S5/S6/S7/S8
families, Q5/Q7/Q8, Q Revo, Saros, G10 lines and similar. The protocol/crypto
layer is unit-tested byte-for-byte against `python-roborock` 7.13.0 vectors.
Not supported: B01 models (newer Q7/Q10 with `sc`/`ss` model codes) and A01
devices (Dyad/Zeo).

## Build and run

Requires Node 22+, JDK 17, Android SDK (platform 34+), and for iOS a Mac
with Xcode.

```bash
npm install
npm test             # protocol/crypto unit tests (no device needed)
npm run android      # build + install on a connected device/emulator
# or: cd android && ./gradlew assembleDebug
```

The app uses a native TCP/TLS module (`react-native-tcp-socket`) for the
MQTT connection, so it needs a development build — Expo Go is not enough.

For a release APK you can sign with your own key: generate a keystore, put
`android/keystore.properties` next to it (both are git-ignored, never commit
them), and release builds will use it instead of the debug signing config:

```bash
keytool -genkeypair -keystore android/app/robesma-release.keystore \
  -alias robesma -keyalg RSA -keysize 2048 -validity 10000
# android/keystore.properties:
# storePassword=...  keyPassword=...  keyAlias=robesma
# storeFile=robesma-release.keystore
cd android && ./gradlew assembleRelease
```

Keep the keystore and its passwords backed up somewhere safe — without them
you cannot ship updates for an installed copy.

## How it works

`src/roborock/` is a TypeScript port of the parts of `python-roborock`
this app needs:

- `api.ts` — region discovery (`getUrlByEmail`), email-code login
  (`loginWithCode`), home/device discovery and Hawk-signed REST calls
- `protocol.ts` — V1 frame encode/decode (AES-128-ECB payloads, CRC32,
  DPS envelope), RPC request/response correlation
- `mqtt.ts` — a minimal MQTT 3.1.1 client over TLS TCP
- `client.ts` — status/rooms/maps parsing and the clean/dock/pause/
  resume/stop/remap commands
- `crypto.ts` — MD5/SHA-256/HMAC and AES-ECB in pure JS

The session (`UserData` from login) is stored in AsyncStorage on the phone
only. Nothing is sent anywhere except Roborock's own cloud.

## Known limits

- Unofficial, reverse-engineered Roborock protocol — a Roborock-side
  change can break it until the port is updated.
- The LAN-local channel of `python-roborock` is not implemented; commands
  go over the cloud MQTT connection, so the robot needs internet access.
- Voice control works through Android's built-in speech recognition and
  text-to-speech (toogle EN/TR in the header); recogniser quality depends
  on the Google app's language pack for your language.
- On-device verification (real login + cleaning) is still pending for this
  build; please report issues with the exact error shown on screen.

## License

MIT (see [LICENSE](LICENSE)).
