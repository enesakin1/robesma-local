import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  NativeModules,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  Vibration,
  View,
} from 'react-native';
import {SafeAreaProvider, useSafeAreaInsets} from 'react-native-safe-area-context';
import {isValidEmailBasic, RoborockApi, type UserData, type VacuumDevice} from './src/roborock/api';
import {
  RoborockClient,
  stateText,
  type MapDetail,
  type RobotStatus,
  type Room,
} from './src/roborock/client';
import {
  clearLock,
  clearSession,
  loadCustomRoomNames,
  loadLanguage,
  loadLockState,
  loadSelectedDuid,
  loadSession,
  saveCustomRoomName,
  saveLanguage,
  setLockEnabled as persistLockEnabled,
  saveSelectedDuid,
  saveSession,
} from './src/roborock/storage';
import {primeSecureRandom, setNativeRandomSource} from './src/roborock/crypto';
import {
  ensureMicrophonePermission,
  getDeviceLocale,
  getSecureRandomHex,
  isDeviceSecure,
  onPartialTranscript,
  onRmsLevel,
  promptDeviceUnlock,
  speak as speakNative,
  startListening,
  stopListening,
  stopSpeaking,
} from './src/voice/native';
import {
  normalizeLanguage,
  parseConfirmation,
  parseVoiceCommand,
  spokenRoomName,
  type VoiceLanguage,
} from './src/voice/parser';
import {VoiceWave} from './src/voice/VoiceWave';

// Hermes has no crypto.getRandomValues; feed the crypto pool from the
// platform SecureRandom instead (see src/roborock/crypto.ts).
setNativeRandomSource(getSecureRandomHex);

type Screen = 'loading' | 'lock' | 'login' | 'control' | 'settings';
type LanguageChoice = 'system' | VoiceLanguage;

const STRINGS = {
  en: {
    appTitle: 'Robesma Local',
    loginSubtitle: 'Control your Roborock vacuum directly from this phone — no server needed.',
    emailPlaceholder: 'Roborock email address',
    sendEmailCode: 'Send email code',
    codePlaceholder: 'Code from your email',
    signIn: 'Sign in',
    working: 'Working…',
    codeSent: 'Code sent. Check your email inbox.',
    enterEmailFirst: 'Enter your Roborock email address first.',
    invalidEmail: 'That does not look like a valid email address.',
    enterEmailForCode: 'Enter your email address first, then request a code.',
    loading: 'Opening Robesma…',
    lockTitle: 'Child lock on',
    lockSubtitle: 'Use your phone screen lock to open Robesma',
    lockUnlock: 'Unlock',
    lockWrongPin: 'Wrong PIN. Try again.',
    lockUseDevice: 'Unlock with device lock',
    lockUseDeviceHint: 'Use your phone screen lock (PIN, pattern or fingerprint).',
    lockEnable: 'Enable child lock',
    lockNeedDevice: 'Set a screen lock on this phone first (PIN, pattern or biometric in system settings), then enable the child lock.',
    lockFailed: 'Unlock cancelled or failed. Try again.',
    opening: 'Opening…',
    deleteMap: 'Delete map',
    deleteMapTitle: 'Delete this map?',
    deleteMapMessage: 'Rooms on this map will be gone. This cannot be undone.',
    deleteMapFinal: 'Are you absolutely sure? The map will be deleted from the robot.',
    mapDeleted: 'Map deleted.',
    pinPlaceholder: '4-8 digit PIN',
    settings: 'Settings',
    settingsBack: 'Back',
    language: 'Language',
    langSystem: 'System default',
    langEn: 'English',
    langTr: 'Türkçe',
    childLock: 'Child lock',
    childLockOn: 'On - little hands cannot start the robot by accident.',
    childLockOff: 'Ask for the phone screen lock when the app opens, so little hands cannot start the robot by accident.',
    setPin: 'Save PIN',
    changePin: 'Change PIN',
    disableLock: 'Turn off child lock',
    pinTooShort: 'PIN must be at least 4 digits',
    pinSaved: 'Child lock is on. Robesma will ask for your phone screen lock next time it opens.',
    lockOff: 'Child lock is off.',
    account: 'Account',
    signOut: 'Sign out',
    about: 'About',
    aboutText: 'Robesma Local 0.1.0 — talks directly to Roborock cloud (V1 vacuum models).',
    robotVacuum: 'Robot Vacuum',
    rooms: 'Rooms',
    roomsHint: 'Tap a room to clean it. Long-press to rename it on this phone.',
    noRoomsGeneric: 'No rooms on the active map yet. Refresh, or pick another map below.',
    mapNoRooms: 'This map has no rooms yet. Finish mapping or delete this map in the Roborock app.',
    cleaning: 'Cleaning',
    cleanAll: 'Clean whole house',
    pause: 'Pause',
    resume: 'Resume',
    dock: 'Return to dock',
    stop: 'Stop',
    refresh: 'Refresh status',
    remap: 'Remap (delete map + rescan)',
    remapTitle: 'Delete map and rescan?',
    remapMessage: 'The current map will be deleted and the robot will map the home again.',
    cancel: 'Cancel',
    maps: 'Maps',
    mapLabel: 'Map',
    roomsWord: 'rooms',
    mapActive: 'active',
    robot: 'Robot',
    battery: 'Battery',
    save: 'Save',
    done: 'Done.',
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
    switchMap: 'Switching map…',
    remapStarted: 'Remapping started.',
  },
  tr: {
    appTitle: 'Robesma Local',
    loginSubtitle: 'Roborock süpürgenizi doğrudan bu telefondan kontrol edin — sunucu gerekmez.',
    emailPlaceholder: 'Roborock e-posta adresi',
    sendEmailCode: 'E-posta kodu gönder',
    codePlaceholder: 'E-postaya gelen kod',
    signIn: 'Giriş yap',
    working: 'Çalışıyor…',
    codeSent: 'Kod gönderildi. E-postanızı kontrol edin.',
    enterEmailFirst: 'Önce Roborock e-posta adresinizi yazın.',
    invalidEmail: 'Geçerli bir e-posta adresi girin.',
    enterEmailForCode: 'Önce e-posta adresinizi yazın, sonra kod isteyin.',
    loading: 'Robesma açılıyor…',
    lockTitle: 'Çocuk kilidi açık',
    lockSubtitle: "Robesma'yı açmak için telefonunuzun ekran kilidini kullanın",
    lockUnlock: 'Kilidi aç',
    lockWrongPin: 'PIN hatalı. Tekrar deneyin.',
    lockUseDevice: 'Cihaz kilidiyle aç',
    lockUseDeviceHint: 'Telefonunuzdaki ekran kilidini (PIN, desen veya parmak izi) kullanın.',
    lockEnable: 'Çocuk kilidini aç',
    lockNeedDevice: 'Önce bu telefona ekran kilidi koyun (sistem ayarlarından PIN, desen veya biyometrik), sonra çocuk kilidini açın.',
    lockFailed: 'Kilit açma iptal edildi veya başarısız. Tekrar deneyin.',
    opening: 'Açılıyor…',
    deleteMap: 'Haritayı sil',
    deleteMapTitle: 'Bu harita silinsin mi?',
    deleteMapMessage: 'Bu haritadaki odalar gidecek. Bu işlem geri alınamaz.',
    deleteMapFinal: 'Emin misin? Harita robottan silinecek.',
    mapDeleted: 'Harita silindi.',
    pinPlaceholder: '4-8 haneli PIN',
    settings: 'Ayarlar',
    settingsBack: 'Geri',
    language: 'Dil',
    langSystem: 'Sistem varsayılanı',
    langEn: 'English',
    langTr: 'Türkçe',
    childLock: 'Çocuk kilidi',
    childLockOn: 'Açık - küçük eller robotu yanlışlıkla çalıştıramaz.',
    childLockOff: 'Küçük eller robotu yanlışlıkla çalıştırmasın diye uygulama açılırken telefon kilidini iste.',
    setPin: 'PIN’i kaydet',
    changePin: 'PIN’i değiştir',
    disableLock: 'Çocuk kilidini kapat',
    pinTooShort: 'PIN en az 4 hane olmalı',
    pinSaved: 'Çocuk kilidi açık. Robesma bir sonraki açılışında telefon kilidinizi soracak.',
    lockOff: 'Çocuk kilidi kapalı.',
    account: 'Hesap',
    signOut: 'Çıkış yap',
    about: 'Hakkında',
    aboutText: 'Robesma Local 0.1.0 — Roborock bulutuna doğrudan konuşur (V1 süpürge modelleri).',
    robotVacuum: 'Robot Süpürge',
    rooms: 'Odalar',
    roomsHint: 'Temizlemek için odaya dokunun. Bu telefonda yeniden adlandırmak için basılı tutun.',
    noRoomsGeneric: 'Aktif haritada henüz oda yok. Yenileyin veya aşağıdan başka harita seçin.',
    mapNoRooms: 'Bu haritada henüz oda yok. Roborock uygulamasında haritalandırmayı bitirin veya bu haritayı silin.',
    cleaning: 'Temizlik',
    cleanAll: 'Tüm evi temizle',
    pause: 'Duraklat',
    resume: 'Devam et',
    dock: 'İstasyona dön',
    stop: 'Durdur',
    refresh: 'Durumu yenile',
    remap: 'Yeniden haritalandır (sil + tara)',
    remapTitle: 'Harita silinip yeniden taransın mı?',
    remapMessage: 'Mevcut harita silinecek ve robot evi yeniden haritalandıracak.',
    cancel: 'Vazgeç',
    maps: 'Haritalar',
    mapLabel: 'Harita',
    roomsWord: 'oda',
    mapActive: 'aktif',
    robot: 'Robot',
    battery: 'Pil',
    save: 'Kaydet',
    done: 'Tamam.',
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
    switchMap: 'Harita değiştiriliyor…',
    remapStarted: 'Harita yeniden oluşturuluyor.',
  },
} as const;

interface Palette {
  bg: string;
  card: string;
  text: string;
  subtext: string;
  primary: string;
  onPrimary: string;
  chipBg: string;
  chipText: string;
  border: string;
  danger: string;
  success: string;
  wave: string;
  rippleFill: string;
  rippleLight: string;
}

const LIGHT: Palette = {
  bg: '#F7FAFC', card: '#FFFFFF', text: '#0F1E26', subtext: '#41535C',
  primary: '#0F4C63', onPrimary: '#FFFFFF', chipBg: '#CBEAF2', chipText: '#05262E',
  border: '#C2D2D9', danger: '#B3261E', success: '#137333', wave: '#0F4C63', rippleFill: '#26FFFFFF', rippleLight: '#330F4C63',
};
const DARK: Palette = {
  bg: '#0B141B', card: '#13222E', text: '#E6F2F7', subtext: '#9FB8C4',
  primary: '#1E7F94', onPrimary: '#FFFFFF', chipBg: '#173A4A', chipText: '#CDEFF8',
  border: '#2A4A5A', danger: '#D92D20', success: '#4CC38A', wave: '#7FD8F2', rippleFill: '#26FFFFFF', rippleLight: '#337FD8F2',
};

function joinNames(names: string[], language: VoiceLanguage): string {
  const conjunction = language === 'tr' ? 've' : 'and';
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} ${conjunction} ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} ${conjunction} ${names[names.length - 1]}`;
}

/** Short tactile feedback so a press visibly registers. */
function buzz(): void {
  try {
    Vibration.vibrate(12);
  } catch {
    // Haptics are best-effort.
  }
}

function AppInner(): React.JSX.Element {
  const systemScheme = useColorScheme();
  const insets = useSafeAreaInsets();
  const palette = systemScheme === 'dark' ? DARK : LIGHT;
  const styles = useMemo(() => makeStyles(palette), [palette]);

  const [screen, setScreen] = useState<Screen>('loading');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState<string>('');
  const [messageKind, setMessageKind] = useState<'success' | 'error' | 'info'>('info');
  const showMessage = useCallback(
    (text: string, kind: 'success' | 'error' | 'info' = 'info') => {
      setMessage(text);
      setMessageKind(kind);
    },
    [],
  );
  const [status, setStatus] = useState<RobotStatus | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [maps, setMaps] = useState<MapDetail[]>([]);
  const [devices, setDevices] = useState<VacuumDevice[]>([]);
  const [selectedMapFlag, setSelectedMapFlag] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const [languageChoice, setLanguageChoice] = useState<LanguageChoice>('system');
  const [listening, setListening] = useState(false);
  const [heardText, setHeardText] = useState('');
  const [lockError, setLockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [lockEnabled, setLockEnabled] = useState(false);
  const [deviceSecure, setDeviceSecure] = useState(false);
  const [settingsReturn, setSettingsReturn] = useState<'login' | 'control'>('control');

  const clientRef = useRef<RoborockClient | null>(null);
  const apiRef = useRef<RoborockApi | null>(null);
  const deviceRef = useRef<VacuumDevice | null>(null);
  const userDataRef = useRef<UserData | null>(null);
  const listeningRef = useRef(false);
  const busyRef = useRef(false);
  const roomsRef = useRef<Room[]>([]);
  const selectedMapFlagRef = useRef<number | null>(null);
  const levelRef = useRef(0);
  const unlockedRef = useRef(false);
  const pendingSessionRef = useRef<{username: string; userData: UserData} | null>(null);

  const [systemLanguage, setSystemLanguage] = useState<VoiceLanguage>(() =>
    normalizeLanguage(NativeModules.I18nManager?.localeIdentifier),
  );
  const language: VoiceLanguage = languageChoice === 'system' ? systemLanguage : languageChoice;
  const languageRef = useRef(language);
  languageRef.current = language;
  roomsRef.current = rooms;
  busyRef.current = busy;
  selectedMapFlagRef.current = selectedMapFlag;

  const t = STRINGS[language];

  const speak = useCallback(async (text: string) => {
    if (listeningRef.current || !text) return;
    await speakNative(text, languageRef.current === 'tr' ? 'tr-TR' : 'en-US');
  }, []);

  const refreshAll = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    let freshStatus: RobotStatus | null = null;
    try {
      freshStatus = await client.getStatus();
      setStatus(freshStatus);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error), 'error');
    }
    try {
      const page = await client.getRoomsPage(
        freshStatus?.currentMap ?? null,
        selectedMapFlagRef.current,
      );
      setMaps(page.maps);
      if (page.mapFlag !== null) {
        selectedMapFlagRef.current = page.mapFlag;
        setSelectedMapFlag(page.mapFlag);
      }
      const duid = deviceRef.current?.duid;
      const custom = duid ? await loadCustomRoomNames(duid) : {};
      setRooms(page.rooms.map(room => ({...room, name: custom[room.segmentId] ?? room.name})));
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [showMessage]);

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
    primeSecureRandom();
    let cancelled = false;
    (async () => {
      try {
        const [savedLanguage, session, lock] = await Promise.all([
          loadLanguage(),
          loadSession(),
          loadLockState(),
        ]);
        if (cancelled) return;
        if (savedLanguage === 'en' || savedLanguage === 'tr' || savedLanguage === 'system') {
          setLanguageChoice(savedLanguage);
        }
        setLockEnabled(lock.enabled);
        if (lock.enabled) {
          pendingSessionRef.current = session;
          setScreen('lock');
          return;
        }
        if (session) {
          await enterControl(session.username, session.userData);
        } else {
          setScreen('login');
        }
      } catch (error) {
        if (!cancelled) {
          showMessage(error instanceof Error ? error.message : String(error), 'error');
          setScreen('login');
        }
      }
    })();
    return () => {
      cancelled = true;
      clientRef.current?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // NativeModules.I18nManager is unavailable in the new architecture, so
  // ask the platform for the device locale once at startup.
  useEffect(() => {
    void getDeviceLocale().then(tag => {
      if (tag) setSystemLanguage(normalizeLanguage(tag));
    });
  }, []);

  useEffect(() => {
    const release = onRmsLevel(level => {
      levelRef.current = level;
    });
    return release;
  }, []);

  useEffect(() => {
    const unsubscribe = onPartialTranscript(text => {
      if (listeningRef.current) setHeardText(text);
    });
    return unsubscribe;
  }, []);

  const setLanguage = async (choice: LanguageChoice) => {
    setLanguageChoice(choice);
    await saveLanguage(choice);
  };

  const unlockWithDevice = async () => {
    if (unlocking) return;
    setUnlocking(true);
    setLockError('');
    try {
      const ok = await promptDeviceUnlock(t.lockTitle, t.lockSubtitle);
      if (!ok) throw new Error('cancelled');
      unlockedRef.current = true;
      setLockError('');
      const pending = pendingSessionRef.current;
      if (pending) {
        pendingSessionRef.current = null;
        try {
          // enterControl fetches the home data over the network before it
          // switches screens; the lock screen shows the spinner meanwhile.
          await enterControl(pending.username, pending.userData);
        } catch (error) {
          showMessage(error instanceof Error ? error.message : String(error), 'error');
          setScreen('login');
        }
      } else {
        setScreen('login');
      }
    } catch {
      setLockError(t.lockFailed);
      try {
        Vibration.vibrate([0, 70, 60, 70]);
      } catch {
        // ignore
      }
    } finally {
      setUnlocking(false);
    }
  };

  // Open the device prompt right away when the lock screen appears; the
  // button stays as a retry after a cancellation.
  useEffect(() => {
    if (screen === 'lock') {
      void unlockWithDevice();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  const enableLock = async () => {
    if (!deviceSecure) {
      showMessage(t.lockNeedDevice, 'error');
      return;
    }
    await persistLockEnabled(true);
    setLockEnabled(true);
    unlockedRef.current = true;
    showMessage(t.pinSaved, 'success');
  };

  const disableLock = async () => {
    await clearLock();
    setLockEnabled(false);
    unlockedRef.current = false;
    showMessage(t.lockOff, 'success');
  };

  const sendCode = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      showMessage(t.enterEmailFirst, 'error');
      return;
    }
    if (!isValidEmailBasic(trimmed)) {
      showMessage(t.invalidEmail, 'error');
      return;
    }
    buzz();
    setSendingCode(true);
    setMessage('');
    try {
      apiRef.current = new RoborockApi(trimmed.toLowerCase());
      await apiRef.current.requestCode();
      setCodeSent(true);
      showMessage(t.codeSent, 'success');
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setSendingCode(false);
    }
  };

  const verifyCode = async () => {
    if (!email.trim()) {
      showMessage(t.enterEmailForCode, 'error');
      return;
    }
    if (!isValidEmailBasic(email.trim())) {
      showMessage(t.invalidEmail, 'error');
      return;
    }
    buzz();
    if (!apiRef.current) return;
    setVerifying(true);
    setMessage('');
    try {
      const userData = await apiRef.current.codeLogin(code.trim());
      await saveSession(email.trim().toLowerCase(), userData);
      await enterControl(email.trim().toLowerCase(), userData);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setVerifying(false);
    }
  };

  const runAction = async (label: string, action: () => Promise<void>, successText?: string) => {
    buzz();
    setBusy(true);
    showMessage(label);
    try {
      await action();
      showMessage(successText ?? t.done, 'success');
      if (successText) void speak(successText);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      showMessage(text, 'error');
      void speak(text);
    } finally {
      setBusy(false);
      await refreshAll();
    }
  };

  const listenOnce = useCallback(async (): Promise<string> => {
    stopSpeaking();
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
      const strings = STRINGS[languageRef.current];
      await speak(strings.confirmRemap);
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
          showMessage(strings.confirmCancelled);
          void speak(strings.confirmCancelled);
          return;
        }
        showMessage(strings.confirmRetry);
        await speak(strings.confirmRetry);
      }
      showMessage(strings.confirmFailed, 'error');
      void speak(strings.confirmFailed);
    },
    [listenOnce, speak, showMessage],
  );

  const cleaningSuccessText = (names: string[]): string => {
    if (languageRef.current === 'tr') {
      const spoken = names.map(name => spokenRoomName(name, 'tr')).join(', ');
      return `${spoken} temizleniyor.`;
    }
    return `Cleaning: ${joinNames(names, 'en')}.`;
  };

  const handleTranscript = useCallback(
    async (transcript: string) => {
      const client = clientRef.current;
      if (!client) return;
      const strings = STRINGS[languageRef.current];
      const lang = languageRef.current;
      const command = parseVoiceCommand(transcript, roomsRef.current, lang);

      switch (command.type) {
        case 'cleanAll':
          await runAction('…', () => client.cleanAll(), strings.cleaningAll);
          break;
        case 'cleanRooms':
          await runAction(
            '…',
            () => client.cleanRooms(command.rooms.map(r => r.segmentId)),
            cleaningSuccessText(command.rooms.map(r => r.name)),
          );
          break;
        case 'cleanAllExcept':
          await runAction(
            '…',
            () => client.cleanRooms(command.rooms.map(r => r.segmentId)),
            cleaningSuccessText(command.rooms.map(r => r.name)),
          );
          break;
        case 'dock':
          await runAction('…', () => client.dock(), strings.dockDone);
          break;
        case 'pause':
          await runAction('…', () => client.pause(), strings.pauseDone);
          break;
        case 'resume':
          await runAction('…', () => client.resume(), strings.resumeDone);
          break;
        case 'stop':
          await runAction('…', () => client.stop(), strings.stopDone);
          break;
        case 'speakBattery': {
          const fresh = await client.getStatus().catch(() => null);
          if (fresh) setStatus(fresh);
          const text =
            fresh?.battery !== null && fresh?.battery !== undefined
              ? `${lang === 'tr' ? 'Pil' : 'Battery'} %${fresh.battery}.`
              : strings.batteryUnknown;
          showMessage(text, 'info');
          void speak(text);
          break;
        }
        case 'speakStatus': {
          const fresh = await client.getStatus().catch(() => null);
          if (fresh) setStatus(fresh);
          const text = `${stateText(fresh?.stateCode ?? status?.stateCode ?? null, lang)}${
            fresh?.battery !== null && fresh?.battery !== undefined
              ? ` ${lang === 'tr' ? 'Pil' : 'Battery'} %${fresh.battery}.`
              : '.'
          }`;
          showMessage(text, 'info');
          void speak(text);
          break;
        }
        case 'remap':
          await askConfirmation(() =>
            runAction('…', () => client.remap(), strings.remapStarted),
          );
          break;
        case 'ambiguousRooms':
        case 'unknownRoom': {
          void speak(strings.chooseRoom);
          const candidates = command.type === 'ambiguousRooms' ? command.candidates : roomsRef.current;
          Alert.alert(
            strings.chooseRoom,
            undefined,
            candidates.map(room => ({
              text: room.name,
              onPress: () =>
                client &&
                runAction('…', () => client.cleanRooms([room.segmentId]), cleaningSuccessText([room.name])),
            })),
          );
          break;
        }
        case 'unknownExclusion':
          showMessage(strings.unknownExclusion, 'error');
          void speak(strings.unknownExclusion);
          break;
        case 'noRoomsToClean':
          showMessage(strings.noRoomsLeft, 'error');
          void speak(strings.noRoomsLeft);
          break;
        default:
          showMessage(strings.unknownCommand, 'error');
          void speak(strings.unknownCommand);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [askConfirmation, runAction, speak],
  );

  const toggleListening = useCallback(async () => {
    buzz();
    if (listeningRef.current) {
      stopListening();
      return;
    }
    if (busyRef.current) return;
    stopSpeaking();
    const granted = await ensureMicrophonePermission();
    if (!granted) {
      const text = STRINGS[languageRef.current].permissionDenied;
      showMessage(text, 'error');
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
          ? STRINGS[languageRef.current].noMatch
          : code === 'CANCELLED'
            ? ''
            : STRINGS[languageRef.current].voiceError;
      if (text) {
        showMessage(text, 'error');
        void speak(text);
      }
    }
  }, [handleTranscript, listenOnce, speak, showMessage]);

  const chooseDevice = async (device: VacuumDevice) => {
    const userData = userDataRef.current;
    const api = apiRef.current;
    if (!userData || !api) return;
    setBusy(true);
    try {
      await saveSelectedDuid(device.duid);
      deviceRef.current = device;
      selectedMapFlagRef.current = null;
      setSelectedMapFlag(null);
      const roomNames = await api.getRoomNames(userData);
      clientRef.current?.disconnect();
      clientRef.current = new RoborockClient(userData, device, roomNames);
      await refreshAll();
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error), 'error');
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
    setSelectedMapFlag(null);
    setCodeSent(false);
    setCode('');
  };

  const openSettings = (from: 'login' | 'control') => {
    setMessage('');
    setSettingsReturn(from);
    setScreen('settings');
    void isDeviceSecure().then(setDeviceSecure);
  };

  if (screen === 'loading') {
    return (
      <View style={[styles.container, styles.centered]}>
        <Text style={styles.title}>{t.appTitle}</Text>
        <ActivityIndicator style={styles.spinner} color={palette.primary} />
        <Text style={styles.hint}>{t.loading}</Text>
      </View>
    );
  }

  if (screen === 'lock') {
    return (
      <ScrollView
        contentContainerStyle={[styles.container, {paddingBottom: 24 + insets.bottom}]}
        keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>{t.lockTitle}</Text>
        <Text style={styles.subtitle}>{t.lockSubtitle}</Text>
        <Text style={styles.hint}>{t.lockUseDeviceHint}</Text>
        {lockError ? <Text style={styles.errorText}>{lockError}</Text> : null}
        {unlocking ? (
          <>
            <ActivityIndicator style={styles.spinner} color={palette.primary} />
            <Text style={styles.hint}>{t.opening}</Text>
          </>
        ) : null}
        <Pressable
          android_ripple={{color: palette.rippleFill}}
          style={({pressed}) => [
            styles.button,
            unlocking && styles.buttonDisabled,
            pressed && styles.buttonPressed,
          ]}
          disabled={unlocking}
          onPress={unlockWithDevice}>
          <Text style={styles.buttonText}>{t.lockUseDevice}</Text>
        </Pressable>
      </ScrollView>
    );
  }

  if (screen === 'settings') {
    return (
      <ScrollView contentContainerStyle={[styles.container, {paddingBottom: 24 + insets.bottom}]} keyboardShouldPersistTaps="handled">
        <View style={styles.headerRow}>
          <Text style={styles.title}>{t.settings}</Text>
          <Pressable
            style={({pressed}) => pressed && styles.buttonPressed}
            onPress={() => setScreen(settingsReturn)}>
            <Text style={styles.gearText}>‹ {t.settingsBack}</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.language}</Text>
          <View style={styles.row}>
            {(
              [
                ['system', t.langSystem],
                ['en', t.langEn],
                ['tr', t.langTr],
              ] as [LanguageChoice, string][]
            ).map(([choice, label]) => (
              <Pressable
                key={choice}
                android_ripple={{color: palette.rippleLight}}
                style={({pressed}) => [
                  styles.langChip,
                  languageChoice === choice && styles.langChipActive,
                  pressed && styles.buttonPressed,
                ]}
                onPress={() => setLanguage(choice)}>
                <Text style={languageChoice === choice ? styles.langChipTextActive : styles.chipText}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.childLock}</Text>
          <Text style={styles.hint}>
            {lockEnabled ? t.childLockOn : deviceSecure ? t.childLockOff : t.lockNeedDevice}
          </Text>
          {!lockEnabled ? (
            <Pressable
              android_ripple={{color: palette.rippleFill}}
              style={({pressed}) => [
                styles.button,
                !deviceSecure && styles.buttonDisabled,
                pressed && styles.buttonPressed,
              ]}
              disabled={!deviceSecure}
              onPress={enableLock}>
              <Text style={styles.buttonText}>{t.lockEnable}</Text>
            </Pressable>
          ) : (
            <Pressable
              android_ripple={{color: palette.rippleFill}}
              style={({pressed}) => [styles.button, styles.danger, pressed && styles.buttonPressed]}
              onPress={disableLock}>
              <Text style={styles.buttonText}>{t.disableLock}</Text>
            </Pressable>
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.account}</Text>
          <Pressable
              android_ripple={{color: palette.rippleLight}}
              style={({pressed}) => [styles.button, styles.outline, pressed && styles.buttonPressed]}
              onPress={logout}>
            <Text style={styles.outlineText}>{t.signOut}</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.about}</Text>
          <Text style={styles.hint}>{t.aboutText}</Text>
        </View>

        {message ? (
          <Text
            style={[
              styles.message,
              messageKind === 'success' && styles.messageSuccess,
              messageKind === 'error' && styles.messageError,
            ]}>
            {message}
          </Text>
        ) : null}
      </ScrollView>
    );
  }

  if (screen === 'login') {
    return (
      <ScrollView contentContainerStyle={[styles.container, {paddingBottom: 24 + insets.bottom}]} keyboardShouldPersistTaps="handled">
        <View style={styles.headerRow}>
          <Text style={styles.title}>{t.appTitle}</Text>
          <Pressable
            style={({pressed}) => pressed && styles.buttonPressed}
            onPress={() => openSettings('login')}>
            <Text style={styles.gearText}>⚙</Text>
          </Pressable>
        </View>
        <Text style={styles.subtitle}>{t.loginSubtitle}</Text>
        <TextInput
          style={styles.input}
          placeholder={t.emailPlaceholder}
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
        <Pressable
          android_ripple={{color: palette.rippleFill}}
          style={({pressed}) => [styles.button, pressed && styles.buttonPressed]}
          disabled={sendingCode || verifying}
          onPress={sendCode}>
          <Text style={styles.buttonText}>{sendingCode ? t.working : t.sendEmailCode}</Text>
        </Pressable>
        {codeSent ? (
          <>
            <TextInput
              style={styles.input}
              placeholder={t.codePlaceholder}
              keyboardType="numeric"
              value={code}
              onChangeText={setCode}
            />
            <Pressable
              android_ripple={{color: palette.rippleFill}}
              style={({pressed}) => [styles.button, pressed && styles.buttonPressed]}
              disabled={verifying || sendingCode}
              onPress={verifyCode}>
              <Text style={styles.buttonText}>{verifying ? t.working : t.signIn}</Text>
            </Pressable>
          </>
        ) : null}
        {message ? (
          <Text
            style={[
              styles.message,
              messageKind === 'success' && styles.messageSuccess,
              messageKind === 'error' && styles.messageError,
            ]}>
            {message}
          </Text>
        ) : null}
        {sendingCode || verifying ? (
          <ActivityIndicator style={styles.spinner} color={palette.primary} />
        ) : null}
      </ScrollView>
    );
  }

  const client = clientRef.current;
  const selectedMapHasRooms = maps.some(m => m.mapFlag === selectedMapFlag && m.roomCount > 0);
  return (
    <ScrollView contentContainerStyle={[styles.container, {paddingBottom: 24 + insets.bottom}]} keyboardShouldPersistTaps="handled">
      <View style={styles.headerRow}>
        <Text style={styles.title}>{t.robotVacuum}</Text>
        <Pressable
          style={({pressed}) => pressed && styles.buttonPressed}
          onPress={() => openSettings('control')}>
          <Text style={styles.gearText}>⚙</Text>
        </Pressable>
      </View>
      <Text style={styles.subtitle}>
        {deviceRef.current?.name ?? 'Roborock'}
        {status ? ` · ${stateText(status.stateCode, language)}` : ''}
        {status?.battery !== null && status?.battery !== undefined
          ? ` · ${t.battery} %${status.battery}`
          : ''}
      </Text>

      <VoiceWave active={listening} levelRef={levelRef} color={palette.wave} />
      <Pressable
        android_ripple={{color: palette.wave}}
        style={({pressed}) => [
          styles.speakButton,
          listening && styles.speakButtonActive,
          pressed && styles.buttonPressed,
        ]}
        disabled={busy && !listening}
        onPress={toggleListening}>
        <Text style={styles.speakButtonText}>{listening ? t.listening : t.speak}</Text>
      </Pressable>
      {heardText ? (
        <Text style={styles.heard}>
          {t.heard}: “{heardText}”
        </Text>
      ) : null}
      {message ? (
          <Text
            style={[
              styles.message,
              messageKind === 'success' && styles.messageSuccess,
              messageKind === 'error' && styles.messageError,
            ]}>
            {message}
          </Text>
        ) : null}
      {busy ? <ActivityIndicator style={styles.spinner} color={palette.primary} /> : null}

      {devices.length > 1 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.robot}</Text>
          {devices.map(device => (
            <Pressable
              key={device.duid}
              disabled={busy}
              android_ripple={{color: palette.rippleLight}}
              style={({pressed}) => [styles.chip, pressed && styles.buttonPressed]}
              onPress={() => chooseDevice(device)}>
              <Text style={styles.chipText}>
                {device.name}
                {device.duid === deviceRef.current?.duid ? ' ✓' : ''}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t.rooms}</Text>
        {rooms.length === 0 ? (
          <Text style={styles.hint}>
            {maps.length > 1 && selectedMapHasRooms === false ? t.mapNoRooms : t.noRoomsGeneric}
          </Text>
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
                android_ripple={{color: palette.rippleFill}}
                style={({pressed}) => [styles.smallButton, pressed && styles.buttonPressed]}
                onPress={async () => {
                  const duid = deviceRef.current?.duid;
                  if (duid && renameText.trim()) {
                    await saveCustomRoomName(duid, room.segmentId, renameText.trim());
                  }
                  setRenamingId(null);
                  await refreshAll();
                }}>
                <Text style={styles.buttonText}>{t.save}</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              key={room.segmentId}
              disabled={busy}
              android_ripple={{color: palette.rippleLight}}
              style={({pressed}) => [styles.roomButton, pressed && styles.buttonPressed]}
              onPress={() =>
                client &&
                runAction(`…`, () => client.cleanRooms([room.segmentId]))
              }
              onLongPress={() => {
                setRenamingId(room.segmentId);
                setRenameText(room.name);
              }}>
              <Text style={styles.roomButtonText}>{room.name}</Text>
            </Pressable>
          ),
        )}
        <Text style={styles.hint}>{t.roomsHint}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t.cleaning}</Text>
        <Pressable
          android_ripple={{color: palette.rippleFill}}
          style={({pressed}) => [styles.button, pressed && styles.buttonPressed]}
          disabled={busy || !client}
          onPress={() => client && runAction('…', () => client.cleanAll())}>
          <Text style={styles.buttonText}>{t.cleanAll}</Text>
        </Pressable>
        <View style={styles.row}>
          <Pressable
            android_ripple={{color: palette.rippleFill}}
            style={({pressed}) => [styles.button, styles.half, pressed && styles.buttonPressed]}
            disabled={busy || !client}
            onPress={() => client && runAction('…', () => client.pause())}>
            <Text style={styles.buttonText}>{t.pause}</Text>
          </Pressable>
          <Pressable
            android_ripple={{color: palette.rippleFill}}
            style={({pressed}) => [styles.button, styles.half, pressed && styles.buttonPressed]}
            disabled={busy || !client}
            onPress={() => client && runAction('…', () => client.resume())}>
            <Text style={styles.buttonText}>{t.resume}</Text>
          </Pressable>
        </View>
        <View style={styles.row}>
          <Pressable
            android_ripple={{color: palette.rippleFill}}
            style={({pressed}) => [styles.button, styles.half, pressed && styles.buttonPressed]}
            disabled={busy || !client}
            onPress={() => client && runAction('…', () => client.dock())}>
            <Text style={styles.buttonText}>{t.dock}</Text>
          </Pressable>
          <Pressable
            android_ripple={{color: palette.rippleFill}}
            style={({pressed}) => [styles.button, styles.half, styles.danger, pressed && styles.buttonPressed]}
            disabled={busy || !client}
            onPress={() => client && runAction('…', () => client.stop())}>
            <Text style={styles.buttonText}>{t.stop}</Text>
          </Pressable>
        </View>
        <Pressable
          android_ripple={{color: palette.rippleLight}}
          style={({pressed}) => [styles.button, styles.outline, pressed && styles.buttonPressed]}
          disabled={busy}
          onPress={() => refreshAll()}>
          <Text style={styles.outlineText}>{t.refresh}</Text>
        </Pressable>
      </View>

      {maps.length > 1 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.maps}</Text>
          {maps.map((map, index) => (
            <View key={map.mapFlag} style={styles.mapRow}>
              <Pressable
                disabled={busy || !client}
                android_ripple={{color: palette.rippleLight}}
                style={({pressed}) => [
                  styles.chip,
                  styles.mapChip,
                  map.mapFlag === selectedMapFlag && styles.chipSelected,
                  pressed && styles.buttonPressed,
                ]}
                onPress={() => {
                  if (map.mapFlag === selectedMapFlag) return;
                  selectedMapFlagRef.current = map.mapFlag;
                  setSelectedMapFlag(map.mapFlag);
                  void refreshAll();
                }}>
                <Text style={map.mapFlag === selectedMapFlag ? styles.chipTextSelected : styles.chipText}>
                  {t.mapLabel} {index + 1} · {map.roomCount} {t.roomsWord}
                  {map.current ? ` · ${t.mapActive}` : ''}
                </Text>
              </Pressable>
              <Pressable
                disabled={busy || !client}
                style={({pressed}) => [styles.deleteMapButton, pressed && styles.buttonPressed]}
                onPress={() => {
                  if (!client) return;
                  Alert.alert(t.deleteMapTitle, t.deleteMapMessage, [
                    {text: t.cancel, style: 'cancel'},
                    {
                      text: t.deleteMap,
                      style: 'destructive',
                      onPress: () =>
                        Alert.alert(t.deleteMapTitle, t.deleteMapFinal, [
                          {text: t.cancel, style: 'cancel'},
                          {
                            text: t.deleteMap,
                            style: 'destructive',
                            onPress: () => {
                              if (selectedMapFlagRef.current === map.mapFlag) {
                                selectedMapFlagRef.current = null;
                                setSelectedMapFlag(null);
                              }
                              void runAction('…', () => client.deleteMap(map.mapFlag), t.mapDeleted);
                            },
                          },
                        ]),
                    },
                  ]);
                }}>
                <Text style={styles.deleteMapText}>{t.deleteMap}</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.section}>
        <Pressable
          android_ripple={{color: palette.rippleLight}}
          style={({pressed}) => [styles.button, styles.outline, pressed && styles.buttonPressed]}
          disabled={busy || !client}
          onPress={() =>
            Alert.alert(t.remapTitle, t.remapMessage, [
              {text: t.cancel, style: 'cancel'},
              {
                text: t.remap,
                style: 'destructive',
                onPress: () => client && runAction('…', () => client.remap()),
              },
            ])
          }>
          <Text style={styles.outlineText}>{t.remap}</Text>
        </Pressable>
      </View>

    </ScrollView>
  );
}

export default function App(): React.JSX.Element {
  return (
    <SafeAreaProvider>
      <AppInner />
    </SafeAreaProvider>
  );
}

function makeStyles(p: Palette) {
  return StyleSheet.create({
    container: {padding: 20, paddingTop: 48, backgroundColor: p.bg, flexGrow: 1},
    centered: {alignItems: 'center', justifyContent: 'center'},
    headerRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
    gearText: {fontSize: 24, color: p.subtext, paddingHorizontal: 6},
    langChip: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 999,
      paddingVertical: 6,
      paddingHorizontal: 12,
      backgroundColor: p.card,
    },
    langChipActive: {backgroundColor: p.primary, borderColor: p.primary},
    langChipTextActive: {color: p.onPrimary, fontWeight: 'bold'},
    title: {fontSize: 28, fontWeight: 'bold', color: p.text},
    subtitle: {fontSize: 15, color: p.subtext, marginTop: 4, marginBottom: 8},
    speakButton: {
      backgroundColor: p.primary,
      borderRadius: 20,
      paddingVertical: 18,
      alignItems: 'center',
      marginTop: 6,
    },
    speakButtonActive: {backgroundColor: p.wave},
    speakButtonText: {color: p.onPrimary, fontSize: 19, fontWeight: 'bold'},
    heard: {color: p.text, marginTop: 10, fontSize: 15},
    section: {marginTop: 22},
    sectionTitle: {fontSize: 13, fontWeight: 'bold', letterSpacing: 1, color: p.primary === p.wave ? p.wave : p.primary, marginBottom: 8},
    input: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 10,
      padding: 12,
      marginTop: 10,
      backgroundColor: p.card,
      color: p.text,
      fontSize: 16,
    },
    button: {
      backgroundColor: p.primary,
      borderRadius: 14,
      paddingVertical: 13,
      paddingHorizontal: 16,
      alignItems: 'center',
      marginTop: 10,
    },
    buttonText: {color: p.onPrimary, fontSize: 16, fontWeight: '600'},
    danger: {backgroundColor: p.danger},
    outline: {backgroundColor: 'transparent', borderWidth: 1, borderColor: p.primary},
    outlineText: {color: p.primary, fontSize: 16, fontWeight: '600'},
    half: {flex: 1},
    row: {flexDirection: 'row', gap: 10},
    chip: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 12,
      padding: 12,
      marginTop: 8,
      backgroundColor: p.card,
    },
    chipSelected: {backgroundColor: p.primary, borderColor: p.primary},
    chipText: {color: p.text},
    chipTextSelected: {color: p.onPrimary, fontWeight: 'bold'},
    roomButton: {
      backgroundColor: p.chipBg,
      borderRadius: 14,
      paddingVertical: 15,
      paddingHorizontal: 16,
      alignItems: 'center',
      marginTop: 8,
    },
    roomButtonText: {color: p.chipText, fontSize: 16, fontWeight: '600'},
    renameRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8},
    renameInput: {flex: 1, marginTop: 0},
    smallButton: {
      backgroundColor: p.primary,
      borderRadius: 10,
      paddingVertical: 10,
      paddingHorizontal: 14,
    },
    hint: {color: p.subtext, fontSize: 13, marginTop: 8},
    message: {color: p.text, marginTop: 16, fontSize: 15, fontWeight: '600'},
    messageSuccess: {color: p.success},
    messageError: {color: p.danger},
    errorText: {color: p.danger, marginTop: 10, fontSize: 14, fontWeight: 'bold'},
    spinner: {marginTop: 14},
    buttonDisabled: {opacity: 0.45},
    buttonPressed: {opacity: 0.72},
    disableText: {color: p.danger, fontSize: 15, fontWeight: '600'},
    textButton: {alignItems: 'center', marginTop: 14},
    mapRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
    mapChip: {flex: 1},
    deleteMapButton: {paddingVertical: 10, paddingHorizontal: 8},
    deleteMapText: {color: p.danger, fontSize: 14, fontWeight: '600'},
  });
}
