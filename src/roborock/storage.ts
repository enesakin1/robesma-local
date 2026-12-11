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
// Legacy keys from the old app-PIN child lock; cleared on disable.
const LEGACY_LOCK_KEYS = ['robesma.lockSalt', 'robesma.lockHash', 'robesma.lockLen'];

export interface LockState {
  enabled: boolean;
}

export async function loadLockState(): Promise<LockState> {
  // The child lock uses the device's own screen lock (pattern/PIN/
  // biometric); this flag alone decides whether it is on.
  const enabled = await AsyncStorage.getItem(KEY_LOCK_ENABLED);
  return {enabled: enabled === 'true'};
}

export async function setLockEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(KEY_LOCK_ENABLED, enabled ? 'true' : 'false');
}

export async function clearLock(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(KEY_LOCK_ENABLED),
    ...LEGACY_LOCK_KEYS.map(key => AsyncStorage.removeItem(key)),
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
