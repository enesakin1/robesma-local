import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {RoborockApi, type UserData, type VacuumDevice} from './src/roborock/api';
import {RoborockClient, stateText, type MapInfo, type RobotStatus, type Room} from './src/roborock/client';
import {
  clearSession,
  loadCustomRoomNames,
  loadSelectedDuid,
  loadSession,
  saveCustomRoomName,
  saveSelectedDuid,
  saveSession,
} from './src/roborock/storage';

type Screen = 'login' | 'control';

export default function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>('login');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>('');
  const [status, setStatus] = useState<RobotStatus | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [maps, setMaps] = useState<MapInfo[]>([]);
  const [devices, setDevices] = useState<VacuumDevice[]>([]);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');

  const clientRef = useRef<RoborockClient | null>(null);
  const apiRef = useRef<RoborockApi | null>(null);
  const deviceRef = useRef<VacuumDevice | null>(null);
  const userDataRef = useRef<UserData | null>(null);

  const refreshAll = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const [freshStatus, freshRooms] = await Promise.all([
        client.getStatus(),
        client.getRooms(),
      ]);
      setStatus(freshStatus);
      const duid = deviceRef.current?.duid;
      const custom = duid ? await loadCustomRoomNames(duid) : {};
      setRooms(
        freshRooms.map(room => ({...room, name: custom[room.segmentId] ?? room.name})),
      );
      try {
        setMaps(await client.getMaps());
      } catch {
        setMaps([]);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const enterControl = useCallback(
    async (username: string, userData: UserData) => {
      const api = new RoborockApi(username);
      apiRef.current = api;
      userDataRef.current = userData;
      const {devices: found} = await api.getHomeData(userData);
      const v1 = found.filter(d => d.pv === '1.0');
      if (v1.length === 0) {
        throw new Error(
          'No V1-protocol vacuum found in this account. Robesma Local supports V1 models (e.g. Q7 Max) only.',
        );
      }
      setDevices(v1);
      const savedDuid = await loadSelectedDuid();
      const device = v1.find(d => d.duid === savedDuid) ?? v1[0];
      deviceRef.current = device;
      const roomNames = await api.getRoomNames(userData);
      clientRef.current?.disconnect();
      clientRef.current = new RoborockClient(userData, device, roomNames);
      setScreen('control');
      await refreshAll();
    },
    [refreshAll],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const session = await loadSession();
      if (!session || cancelled) return;
      try {
        await enterControl(session.username, session.userData);
      } catch (error) {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : String(error));
        }
      }
    })();
    return () => {
      cancelled = true;
      clientRef.current?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendCode = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setMessage('Enter your Roborock email address first.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      apiRef.current = new RoborockApi(trimmed.toLowerCase());
      await apiRef.current.requestCode();
      setCodeSent(true);
      setMessage('Code sent. Check your email inbox.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async () => {
    if (!apiRef.current) return;
    setBusy(true);
    setMessage('');
    try {
      const userData = await apiRef.current.codeLogin(code.trim());
      await saveSession(email.trim().toLowerCase(), userData);
      await enterControl(email.trim().toLowerCase(), userData);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (label: string, action: () => Promise<void>) => {
    setBusy(true);
    setMessage(label);
    try {
      await action();
      setMessage('Done.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      await refreshAll();
    }
  };

  const chooseDevice = async (device: VacuumDevice) => {
    const userData = userDataRef.current;
    const api = apiRef.current;
    if (!userData || !api) return;
    setBusy(true);
    try {
      await saveSelectedDuid(device.duid);
      deviceRef.current = device;
      const roomNames = await api.getRoomNames(userData);
      clientRef.current?.disconnect();
      clientRef.current = new RoborockClient(userData, device, roomNames);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    clientRef.current?.disconnect();
    clientRef.current = null;
    await clearSession();
    setScreen('login');
    setStatus(null);
    setRooms([]);
    setMaps([]);
    setDevices([]);
    setCodeSent(false);
    setCode('');
  };

  if (screen === 'login') {
    return (
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.title}>Robesma Local</Text>
        <Text style={styles.subtitle}>
          Control your Roborock vacuum directly from this phone — no server needed.
        </Text>
        <TextInput
          style={styles.input}
          placeholder="Roborock email address"
          keyboardType="email-address"
          autoCapitalize="none"
          value={email}
          onChangeText={setEmail}
        />
        <Pressable style={styles.button} disabled={busy} onPress={sendCode}>
          <Text style={styles.buttonText}>{busy ? 'Working…' : 'Send code'}</Text>
        </Pressable>
        {codeSent ? (
          <>
            <TextInput
              style={styles.input}
              placeholder="Code from your email"
              keyboardType="numeric"
              value={code}
              onChangeText={setCode}
            />
            <Pressable style={styles.button} disabled={busy} onPress={verifyCode}>
              <Text style={styles.buttonText}>Sign in</Text>
            </Pressable>
          </>
        ) : null}
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {busy ? <ActivityIndicator style={styles.spinner} /> : null}
      </ScrollView>
    );
  }

  const client = clientRef.current;
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>Robot Vacuum</Text>
      <Text style={styles.subtitle}>
        {deviceRef.current?.name ?? 'Roborock'}
        {status ? ` · ${stateText(status.stateCode)}` : ''}
        {status?.battery !== null && status?.battery !== undefined
          ? ` · Battery ${status.battery}%`
          : ''}
      </Text>

      {devices.length > 1 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Robot</Text>
          {devices.map(device => (
            <Pressable
              key={device.duid}
              disabled={busy}
              style={styles.chip}
              onPress={() => chooseDevice(device)}>
              <Text>
                {device.name}
                {device.duid === deviceRef.current?.duid ? ' ✓' : ''}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Rooms</Text>
        {rooms.length === 0 ? (
          <Text style={styles.hint}>No rooms on the active map yet. Refresh, or pick another map below.</Text>
        ) : null}
        {rooms.map(room =>
          renamingId === room.segmentId ? (
            <View key={room.segmentId} style={styles.renameRow}>
              <TextInput
                style={[styles.input, styles.renameInput]}
                value={renameText}
                onChangeText={setRenameText}
                autoFocus
              />
              <Pressable
                style={styles.smallButton}
                onPress={async () => {
                  const duid = deviceRef.current?.duid;
                  if (duid && renameText.trim()) {
                    await saveCustomRoomName(duid, room.segmentId, renameText.trim());
                  }
                  setRenamingId(null);
                  await refreshAll();
                }}>
                <Text style={styles.buttonText}>Save</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              key={room.segmentId}
              disabled={busy}
              style={styles.roomButton}
              onPress={() =>
                client &&
                runAction(`Cleaning ${room.name}…`, () => client.cleanRooms([room.segmentId]))
              }
              onLongPress={() => {
                setRenamingId(room.segmentId);
                setRenameText(room.name);
              }}>
              <Text style={styles.roomButtonText}>{room.name}</Text>
            </Pressable>
          ),
        )}
        <Text style={styles.hint}>Tap a room to clean it. Long-press to rename it on this phone.</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Cleaning</Text>
        <Pressable
          style={styles.button}
          disabled={busy || !client}
          onPress={() => client && runAction('Cleaning the whole house…', () => client.cleanAll())}>
          <Text style={styles.buttonText}>Clean whole house</Text>
        </Pressable>
        <View style={styles.row}>
          <Pressable
            style={[styles.button, styles.half]}
            disabled={busy || !client}
            onPress={() => client && runAction('Pausing…', () => client.pause())}>
            <Text style={styles.buttonText}>Pause</Text>
          </Pressable>
          <Pressable
            style={[styles.button, styles.half]}
            disabled={busy || !client}
            onPress={() => client && runAction('Resuming…', () => client.resume())}>
            <Text style={styles.buttonText}>Resume</Text>
          </Pressable>
        </View>
        <View style={styles.row}>
          <Pressable
            style={[styles.button, styles.half]}
            disabled={busy || !client}
            onPress={() => client && runAction('Returning to dock…', () => client.dock())}>
            <Text style={styles.buttonText}>Return to dock</Text>
          </Pressable>
          <Pressable
            style={[styles.button, styles.half, styles.danger]}
            disabled={busy || !client}
            onPress={() => client && runAction('Stopping…', () => client.stop())}>
            <Text style={styles.buttonText}>Stop</Text>
          </Pressable>
        </View>
        <Pressable
          style={[styles.button, styles.outline]}
          disabled={busy}
          onPress={() => refreshAll()}>
          <Text style={styles.outlineText}>Refresh status</Text>
        </Pressable>
      </View>

      {maps.length > 1 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Maps</Text>
          {maps.map((map, index) => (
            <Pressable
              key={map.mapFlag}
              disabled={busy || !client}
              style={styles.chip}
              onPress={() =>
                client &&
                runAction(`Switching to map ${index + 1}…`, async () => {
                  await client.setCurrentMap(map.mapFlag);
                })
              }>
              <Text>
                Map {index + 1}
                {map.mapFlag === status?.currentMap ? ' · active' : ''}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={styles.section}>
        <Pressable
          style={[styles.button, styles.outline]}
          disabled={busy || !client}
          onPress={() =>
            Alert.alert('Delete map and rescan?', 'The current map will be deleted and the robot will map the home again.', [
              {text: 'Cancel', style: 'cancel'},
              {
                text: 'Remap',
                style: 'destructive',
                onPress: () => client && runAction('Starting a new map…', () => client.remap()),
              },
            ])
          }>
          <Text style={styles.outlineText}>Remap (delete map + rescan)</Text>
        </Pressable>
        <Pressable style={styles.textButton} onPress={logout}>
          <Text style={styles.hint}>Sign out</Text>
        </Pressable>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}
      {busy ? <ActivityIndicator style={styles.spinner} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {padding: 20, paddingTop: 48, backgroundColor: '#F7FAFC', flexGrow: 1},
  title: {fontSize: 28, fontWeight: 'bold', color: '#0F1E26'},
  subtitle: {fontSize: 15, color: '#41535C', marginTop: 4, marginBottom: 8},
  section: {marginTop: 22},
  sectionTitle: {fontSize: 13, fontWeight: 'bold', letterSpacing: 1, color: '#0F4C63', marginBottom: 8},
  input: {
    borderWidth: 1,
    borderColor: '#C2D2D9',
    borderRadius: 10,
    padding: 12,
    marginTop: 10,
    backgroundColor: '#FFFFFF',
    fontSize: 16,
  },
  button: {
    backgroundColor: '#0F4C63',
    borderRadius: 14,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginTop: 10,
  },
  buttonText: {color: '#FFFFFF', fontSize: 16, fontWeight: '600'},
  danger: {backgroundColor: '#B3261E'},
  outline: {backgroundColor: 'transparent', borderWidth: 1, borderColor: '#0F4C63'},
  outlineText: {color: '#0F4C63', fontSize: 16, fontWeight: '600'},
  half: {flex: 1},
  row: {flexDirection: 'row', gap: 10},
  chip: {
    borderWidth: 1,
    borderColor: '#C2D2D9',
    borderRadius: 12,
    padding: 12,
    marginTop: 8,
    backgroundColor: '#FFFFFF',
  },
  roomButton: {
    backgroundColor: '#CBEAF2',
    borderRadius: 14,
    paddingVertical: 15,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginTop: 8,
  },
  roomButtonText: {color: '#05262E', fontSize: 16, fontWeight: '600'},
  renameRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8},
  renameInput: {flex: 1, marginTop: 0},
  smallButton: {
    backgroundColor: '#0F4C63',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  textButton: {alignItems: 'center', marginTop: 14},
  hint: {color: '#41535C', fontSize: 13, marginTop: 8},
  message: {color: '#0F1E26', marginTop: 16, fontSize: 15},
  spinner: {marginTop: 14},
});
