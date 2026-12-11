import AsyncStorage from '@react-native-async-storage/async-storage';
import type {UserData} from './api';

const KEY_USER = 'robesma.userData';
const KEY_USERNAME = 'robesma.username';
const KEY_DUID = 'robesma.duid';
const KEY_ROOM_NAMES = 'robesma.roomNames';

export async function saveSession(username: string, userData: UserData): Promise<void> {
  await Promise.all([
    AsyncStorage.setItem(KEY_USERNAME, username),
    AsyncStorage.setItem(KEY_USER, JSON.stringify(userData)),
  ]);
}

export async function loadSession(): Promise<{username: string; userData: UserData} | null> {
  const [username, raw] = await Promise.all([
    AsyncStorage.getItem(KEY_USERNAME),
    AsyncStorage.getItem(KEY_USER),
  ]);
  if (!username || !raw) return null;
  try {
    return {username, userData: JSON.parse(raw) as UserData};
  } catch {
    return null;
  }
}

export async function saveSelectedDuid(duid: string): Promise<void> {
  await AsyncStorage.setItem(KEY_DUID, duid);
}

export async function loadSelectedDuid(): Promise<string | null> {
  return AsyncStorage.getItem(KEY_DUID);
}

export async function clearSession(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(KEY_USERNAME),
    AsyncStorage.removeItem(KEY_USER),
    AsyncStorage.removeItem(KEY_DUID),
  ]);
}

export async function loadLanguage(): Promise<string | null> {
  return AsyncStorage.getItem('robesma.lang');
}

export async function saveLanguage(language: string): Promise<void> {
  await AsyncStorage.setItem('robesma.lang', language);
}

const KEY_LOCK_ENABLED = 'robesma.lockEnabled';
const KEY_LOCK_SALT = 'robesma.lockSalt';
const KEY_LOCK_HASH = 'robesma.lockHash';
const KEY_LOCK_LEN = 'robesma.lockLen';

export interface LockState {
  enabled: boolean;
  salt: string | null;
  hash: string | null;
  pinLength: number | null;
}

export async function loadLockState(): Promise<LockState> {
  const [enabled, salt, hash, len] = await Promise.all([
    AsyncStorage.getItem(KEY_LOCK_ENABLED),
    AsyncStorage.getItem(KEY_LOCK_SALT),
    AsyncStorage.getItem(KEY_LOCK_HASH),
    AsyncStorage.getItem(KEY_LOCK_LEN),
  ]);
  const pinLength = len ? Number(len) : null;
  return {
    // The child lock now uses the device's own screen lock (pattern/PIN/
    // biometric); the stored flag alone decides whether it is on.
    enabled: enabled === 'true',
    salt,
    hash,
    pinLength: pinLength !== null && Number.isFinite(pinLength) && pinLength > 0 ? pinLength : null,
  };
}

export async function saveLockPin(salt: string, hash: string, pinLength: number): Promise<void> {
  await Promise.all([
    AsyncStorage.setItem(KEY_LOCK_SALT, salt),
    AsyncStorage.setItem(KEY_LOCK_HASH, hash),
    AsyncStorage.setItem(KEY_LOCK_LEN, String(pinLength)),
    AsyncStorage.setItem(KEY_LOCK_ENABLED, 'true'),
  ]);
}

export async function setLockEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(KEY_LOCK_ENABLED, enabled ? 'true' : 'false');
}

export async function clearLock(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(KEY_LOCK_ENABLED),
    AsyncStorage.removeItem(KEY_LOCK_SALT),
    AsyncStorage.removeItem(KEY_LOCK_HASH),
    AsyncStorage.removeItem(KEY_LOCK_LEN),
  ]);
}

export async function loadCustomRoomNames(duid: string): Promise<Record<number, string>> {
  const raw = await AsyncStorage.getItem(`${KEY_ROOM_NAMES}.${duid}`);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    const out: Record<number, string> = {};
    for (const [key, value] of Object.entries(parsed)) out[Number(key)] = value;
    return out;
  } catch {
    return {};
  }
}

export async function saveCustomRoomName(
  duid: string,
  segmentId: number,
  name: string,
): Promise<void> {
  const existing = await loadCustomRoomNames(duid);
  existing[segmentId] = name;
  await AsyncStorage.setItem(`${KEY_ROOM_NAMES}.${duid}`, JSON.stringify(existing));
}
