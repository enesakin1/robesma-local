import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  NativeModules,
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
  loadLanguage,
  loadSelectedDuid,
  loadSession,
  saveCustomRoomName,
  saveLanguage,
  saveSelectedDuid,
  saveSession,
} from './src/roborock/storage';
import {
  ensureMicrophonePermission,
  onPartialTranscript,
  speak as speakNative,
  startListening,
  stopListening,
  stopSpeaking,
} from './src/voice/native';
import {
  normalizeLanguage,
  parseConfirmation,
  parseVoiceCommand,
  type VoiceLanguage,
} from './src/voice/parser';

type Screen = 'login' | 'control';

const VOICE_STRINGS = {
  en: {
    speak: '🎙 Speak',
    listening: 'Listening… tap to cancel',
    heard: 'Heard',
    permissionDenied: 'Microphone permission denied. You can still use the buttons.',
    noMatch: 'I could not understand you. Please try again or use the buttons.',
    voiceError: 'Could not hear you. Please try again.',
    confirmRemap: 'Say yes to delete the map and remap. Say no to cancel.',
    confirmRetry: 'I did not understand. Say yes to confirm, no to cancel.',
    confirmCancelled: 'Cancelled.',
    confirmFailed: 'I could not get your confirmation. Nothing was done.',
    chooseRoom: 'Which room?',
    unknownRoom: 'I do not know that name. Please pick the room.',
    unknownCommand: 'I did not understand that command.',
    unknownExclusion: 'I did not understand which room to exclude.',
    noRoomsLeft: 'No rooms are left after excluding that room.',
    cleaningRooms: 'Cleaning',
    cleaningAll: 'Cleaning the whole house.',
    dockDone: 'Returning to the dock.',
    pauseDone: 'Cleaning paused.',
    resumeDone: 'Resuming cleaning.',
    stopDone: 'Cleaning stopped.',
    batteryUnknown: 'Could not read the battery level.',
  },
  tr: {
    speak: '🎙 Konuş',
    listening: 'Dinliyorum… iptal için dokunun',
    heard: 'Duyduğum',
    permissionDenied: 'Mikrofon izni verilmedi. Düğmeleri kullanabilirsiniz.',
    noMatch: 'Sizi anlayamadım. Tekrar söyleyin veya düğmeleri kullanın.',
    voiceError: 'Ses alınamadı. Tekrar deneyin.',
    confirmRemap: 'Haritayı silip yeniden haritalandırmak için evet deyin. Vazgeçmek için hayır deyin.',
    confirmRetry: 'Anlayamadım. Onaylamak için evet, vazgeçmek için hayır deyin.',
    confirmCancelled: 'İptal edildi.',
    confirmFailed: 'Onay alamadım. İşlem yapılmadı.',
    chooseRoom: 'Hangi oda?',
    unknownRoom: 'Bu adı bilmiyorum. Lütfen listeden odayı seçin.',
    unknownCommand: 'Bu komutu anlayamadım.',
    unknownExclusion: 'Hangi odayı hariç tutacağınızı anlayamadım.',
    noRoomsLeft: 'Hariç tutulan odadan sonra temizlenecek oda kalmadı.',
    cleaningRooms: 'Temizleniyor',
    cleaningAll: 'Tüm ev temizleniyor.',
    dockDone: 'Robot istasyona dönüyor.',
    pauseDone: 'Temizlik duraklatıldı.',
    resumeDone: 'Temizliğe devam ediliyor.',
    stopDone: 'Temizlik durduruldu.',
    batteryUnknown: 'Pil bilgisi alınamadı.',
  },
} as const;

function joinNames(names: string[], language: VoiceLanguage): string {
  const conjunction = language === 'tr' ? 've' : 'and';
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} ${conjunction} ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} ${conjunction} ${names[names.length - 1]}`;
}

export default function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>('login');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState<string>('');
  const [status, setStatus] = useState<RobotStatus | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [maps, setMaps] = useState<MapInfo[]>([]);
  const [devices, setDevices] = useState<VacuumDevice[]>([]);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const [language, setLanguage] = useState<VoiceLanguage>(() =>
    normalizeLanguage(NativeModules.I18nManager?.localeIdentifier),
  );
  const [listening, setListening] = useState(false);
  const [heardText, setHeardText] = useState('');

  const clientRef = useRef<RoborockClient | null>(null);
  const apiRef = useRef<RoborockApi | null>(null);
  const deviceRef = useRef<VacuumDevice | null>(null);
  const userDataRef = useRef<UserData | null>(null);
  const listeningRef = useRef(false);
  const languageRef = useRef(language);
  const roomsRef = useRef<Room[]>([]);
  const busyRef = useRef(false);

  languageRef.current = language;
  roomsRef.current = rooms;
  busyRef.current = busy;

  const strings = VOICE_STRINGS[language];

  const speak = useCallback(async (text: string) => {
    // Never talk over an open microphone: the recogniser would hear the
    // app's own voice and could treat it as a command.
    if (listeningRef.current || !text) return;
    await speakNative(text, languageRef.current === 'tr' ? 'tr-TR' : 'en-US');
  }, []);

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
        const foundList =
          found.length > 0
            ? found.map(d => `${d.name} (model ${d.productModel || '?'}, pv=${d.pv ?? '?'})`).join(', ')
            : 'no devices at all';
        throw new Error(
          `No V1-protocol vacuum found in this account. Found: ${foundList}. Robesma Local supports V1 models (e.g. Q7 Max) only.`,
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
      const savedLanguage = await loadLanguage();
      if (savedLanguage === 'en' || savedLanguage === 'tr') {
        setLanguage(savedLanguage);
      }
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

  useEffect(() => {
    const unsubscribe = onPartialTranscript(text => {
      if (listeningRef.current) setHeardText(text);
    });
    return unsubscribe;
  }, []);

  const changeLanguage = async (next: VoiceLanguage) => {
    setLanguage(next);
    languageRef.current = next;
    await saveLanguage(next);
  };

  const sendCode = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setMessage('Enter your Roborock email address first.');
      return;
    }
    setSendingCode(true);
    setMessage('');
    try {
      apiRef.current = new RoborockApi(trimmed.toLowerCase());
      await apiRef.current.requestCode();
      setCodeSent(true);
      setMessage('Code sent. Check your email inbox.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSendingCode(false);
    }
  };

  const verifyCode = async () => {
    if (!email.trim()) {
      setMessage('Enter your email address first, then request a code.');
      return;
    }
    if (!apiRef.current) return;
    setVerifying(true);
    setMessage('');
    try {
      const userData = await apiRef.current.codeLogin(code.trim());
      await saveSession(email.trim().toLowerCase(), userData);
      await enterControl(email.trim().toLowerCase(), userData);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setVerifying(false);
    }
  };

  const runAction = async (label: string, action: () => Promise<void>, successText?: string) => {
    setBusy(true);
    setMessage(label);
    try {
      await action();
      setMessage(successText ?? 'Done.');
      if (successText) void speak(successText);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setMessage(text);
      void speak(text);
    } finally {
      setBusy(false);
      await refreshAll();
    }
  };

  // ------------------------------------------------------------ voice handling

  const listenOnce = useCallback(async (): Promise<string> => {
    stopSpeaking();
    // Give the audio route a moment after silencing TTS (echo guard).
    await new Promise<void>(resolve => setTimeout(() => resolve(), 280));
    listeningRef.current = true;
    setListening(true);
    try {
      return await startListening(languageRef.current === 'tr' ? 'tr-TR' : 'en-US');
    } finally {
      listeningRef.current = false;
      setListening(false);
    }
  }, []);

  const askConfirmation = useCallback(
    async (onConfirm: () => Promise<void>): Promise<void> => {
      const t = VOICE_STRINGS[languageRef.current];
      await speak(t.confirmRemap);
      for (let attempt = 0; attempt < 2; attempt++) {
        let transcript = '';
        try {
          transcript = await listenOnce();
        } catch {
          break;
        }
        setHeardText(transcript);
        const answer = parseConfirmation(transcript, languageRef.current);
        if (answer === 'confirm') {
          await onConfirm();
          return;
        }
        if (answer === 'cancel') {
          setMessage(t.confirmCancelled);
          void speak(t.confirmCancelled);
          return;
        }
        setMessage(t.confirmRetry);
        await speak(t.confirmRetry);
      }
      setMessage(t.confirmFailed);
      void speak(t.confirmFailed);
    },
    [listenOnce, speak],
  );

  const handleTranscript = useCallback(
    async (transcript: string) => {
      const client = clientRef.current;
      if (!client) return;
      const t = VOICE_STRINGS[languageRef.current];
      const lang = languageRef.current;
      const command = parseVoiceCommand(transcript, roomsRef.current, lang);

      switch (command.type) {
        case 'cleanAll':
          await runAction('…', () => client.cleanAll(), t.cleaningAll);
          break;
        case 'cleanRooms':
          await runAction(
            '…',
            () => client.cleanRooms(command.rooms.map(r => r.segmentId)),
            `${t.cleaningRooms} ${joinNames(command.rooms.map(r => r.name), lang)}.`,
          );
          break;
        case 'cleanAllExcept':
          await runAction(
            '…',
            () => client.cleanRooms(command.rooms.map(r => r.segmentId)),
            `${t.cleaningRooms} ${joinNames(command.rooms.map(r => r.name), lang)}.`,
          );
          break;
        case 'dock':
          await runAction('…', () => client.dock(), t.dockDone);
          break;
        case 'pause':
          await runAction('…', () => client.pause(), t.pauseDone);
          break;
        case 'resume':
          await runAction('…', () => client.resume(), t.resumeDone);
          break;
        case 'stop':
          await runAction('…', () => client.stop(), t.stopDone);
          break;
        case 'speakBattery': {
          const fresh = await client.getStatus().catch(() => null);
          setStatus(fresh ?? status);
          const text =
            fresh?.battery !== null && fresh?.battery !== undefined
              ? `${lang === 'tr' ? 'Pil' : 'Battery'} %${fresh.battery}.`
              : t.batteryUnknown;
          setMessage(text);
          void speak(text);
          break;
        }
        case 'speakStatus': {
          const fresh = await client.getStatus().catch(() => null);
          if (fresh) setStatus(fresh);
          const text = `${stateText(fresh?.stateCode ?? status?.stateCode ?? null)}${
            fresh?.battery !== null && fresh?.battery !== undefined
              ? ` ${lang === 'tr' ? 'Pil' : 'Battery'} %${fresh.battery}.`
              : '.'
          }`;
          setMessage(text);
          void speak(text);
          break;
        }
        case 'remap':
          await askConfirmation(() =>
            runAction('…', () => client.remap(), lang === 'tr' ? 'Harita yeniden oluşturuluyor.' : 'Remapping started.'),
          );
          break;
        case 'ambiguousRooms':
        case 'unknownRoom': {
          void speak(t.chooseRoom);
          const candidates = command.type === 'ambiguousRooms' ? command.candidates : roomsRef.current;
          Alert.alert(
            t.chooseRoom,
            undefined,
            candidates.map(room => ({
              text: room.name,
              onPress: () =>
                client &&
                runAction('…', () => client.cleanRooms([room.segmentId]), `${t.cleaningRooms} ${room.name}.`),
            })),
          );
          break;
        }
        case 'unknownExclusion':
          setMessage(t.unknownExclusion);
          void speak(t.unknownExclusion);
          break;
        case 'noRoomsToClean':
          setMessage(t.noRoomsLeft);
          void speak(t.noRoomsLeft);
          break;
        default:
          setMessage(t.unknownCommand);
          void speak(t.unknownCommand);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [askConfirmation, runAction, speak],
  );

  const toggleListening = useCallback(async () => {
    if (listeningRef.current) {
      stopListening();
      return;
    }
    if (busyRef.current) return;
    stopSpeaking();
    const granted = await ensureMicrophonePermission();
    if (!granted) {
      const text = VOICE_STRINGS[languageRef.current].permissionDenied;
      setMessage(text);
      void speak(text);
      return;
    }
    setHeardText('');
    try {
      const transcript = await listenOnce();
      setHeardText(transcript);
      await handleTranscript(transcript);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      const text =
        code.includes('ERROR_NO_MATCH') || code.includes('ERROR_SPEECH_TIMEOUT')
          ? VOICE_STRINGS[languageRef.current].noMatch
          : code === 'CANCELLED'
            ? ''
            : VOICE_STRINGS[languageRef.current].voiceError;
      if (text) {
        setMessage(text);
        void speak(text);
      }
    }
  }, [handleTranscript, listenOnce, speak]);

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
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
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
          onChangeText={text => {
            setEmail(text);
            if (codeSent || code) {
              setCode('');
              setCodeSent(false);
            }
          }}
        />
        <Pressable style={styles.button} disabled={sendingCode || verifying} onPress={sendCode}>
          <Text style={styles.buttonText}>{sendingCode ? 'Working…' : 'Send email code'}</Text>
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
            <Pressable style={styles.button} disabled={verifying || sendingCode} onPress={verifyCode}>
              <Text style={styles.buttonText}>{verifying ? 'Working…' : 'Sign in'}</Text>
            </Pressable>
          </>
        ) : null}
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {sendingCode || verifying ? <ActivityIndicator style={styles.spinner} /> : null}
      </ScrollView>
    );
  }

  const client = clientRef.current;
  return (
    <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <View style={styles.headerRow}>
        <Text style={styles.title}>Robot Vacuum</Text>
        <View style={styles.langRow}>
          <Pressable
            style={[styles.langChip, language === 'en' && styles.langChipActive]}
            onPress={() => changeLanguage('en')}>
            <Text style={language === 'en' ? styles.langChipTextActive : undefined}>EN</Text>
          </Pressable>
          <Pressable
            style={[styles.langChip, language === 'tr' && styles.langChipActive]}
            onPress={() => changeLanguage('tr')}>
            <Text style={language === 'tr' ? styles.langChipTextActive : undefined}>TR</Text>
          </Pressable>
        </View>
      </View>
      <Text style={styles.subtitle}>
        {deviceRef.current?.name ?? 'Roborock'}
        {status ? ` · ${stateText(status.stateCode)}` : ''}
        {status?.battery !== null && status?.battery !== undefined
          ? ` · Battery ${status.battery}%`
          : ''}
      </Text>

      <Pressable
        style={[styles.speakButton, listening && styles.speakButtonActive]}
        disabled={busy && !listening}
        onPress={toggleListening}>
        <Text style={styles.speakButtonText}>{listening ? strings.listening : strings.speak}</Text>
      </Pressable>
      {heardText ? (
        <Text style={styles.heard}>
          {strings.heard}: “{heardText}”
        </Text>
      ) : null}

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
  headerRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  langRow: {flexDirection: 'row', gap: 6},
  langChip: {
    borderWidth: 1,
    borderColor: '#C2D2D9',
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: '#FFFFFF',
  },
  langChipActive: {backgroundColor: '#0F4C63', borderColor: '#0F4C63'},
  langChipTextActive: {color: '#FFFFFF', fontWeight: 'bold'},
  title: {fontSize: 28, fontWeight: 'bold', color: '#0F1E26'},
  subtitle: {fontSize: 15, color: '#41535C', marginTop: 4, marginBottom: 8},
  speakButton: {
    backgroundColor: '#0F4C63',
    borderRadius: 20,
    paddingVertical: 18,
    alignItems: 'center',
    marginTop: 10,
  },
  speakButtonActive: {backgroundColor: '#1E7F94'},
  speakButtonText: {color: '#FFFFFF', fontSize: 19, fontWeight: 'bold'},
  heard: {color: '#0F1E26', marginTop: 10, fontSize: 15},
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
