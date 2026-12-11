import {NativeEventEmitter, NativeModules, PermissionsAndroid, Platform} from 'react-native';

interface VoiceModuleNative {
  startListening: (locale: string) => Promise<string>;
  stopListening: () => void;
  speak: (text: string, locale: string) => Promise<void>;
  stopSpeaking: () => void;
  isDeviceSecure: () => Promise<boolean>;
  promptDeviceUnlock: (title: string, subtitle: string) => Promise<boolean>;
  randomBytesHex: (count: number) => Promise<string>;
  getDeviceLocale: () => Promise<string>;
  addListener: (eventName: string) => void;
  removeListeners: (count: number) => void;
}

const Voice = NativeModules.RobesmaVoice as VoiceModuleNative | undefined;

export function isVoiceAvailable(): boolean {
  return Voice !== undefined;
}

export async function ensureMicrophonePermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export function startListening(locale: string): Promise<string> {
  if (!Voice) return Promise.reject(new Error('Voice module unavailable'));
  return Voice.startListening(locale);
}

export function stopListening(): void {
  Voice?.stopListening();
}

export async function speak(text: string, locale: string): Promise<void> {
  try {
    await Voice?.speak(text, locale);
  } catch {
    // Speech output is best effort; the on-screen message still stands.
  }
}

export function stopSpeaking(): void {
  Voice?.stopSpeaking();
}

/** Whether the phone has a screen lock (PIN/pattern/password/biometric). */
export async function isDeviceSecure(): Promise<boolean> {
  try {
    return (await Voice?.isDeviceSecure()) ?? false;
  } catch {
    return false;
  }
}

/**
 * Shows the system credential prompt (existing PIN/pattern/password or
 * biometric, whatever the phone has). Resolves true on success.
 */
export async function promptDeviceUnlock(title: string, subtitle: string): Promise<boolean> {
  if (!Voice) throw new Error('Voice module unavailable');
  return Voice.promptDeviceUnlock(title, subtitle);
}

/** Device locale tag (e.g. "tr-TR"), or "" when unavailable. */
export async function getDeviceLocale(): Promise<string> {
  try {
    return (await Voice?.getDeviceLocale()) ?? '';
  } catch {
    return '';
  }
}

/** CSPRNG bytes (lowercase hex) from the platform SecureRandom. */
export async function getSecureRandomHex(count: number): Promise<string> {
  if (!Voice) throw new Error('Voice module unavailable');
  return Voice.randomBytesHex(count);
}

/** Subscribes to microphone level events (0..1). Returns unsubscribe. */
export function onRmsLevel(callback: (level: number) => void): () => void {
  if (!Voice) return () => undefined;
  const emitter = new NativeEventEmitter(Voice);
  const subscription = emitter.addListener('RobesmaVoiceRms', (event: unknown) => {
    const db = (event as {db: number}).db;
    const level = Number.isNaN(db) ? 0 : Math.min(1, Math.max(0, (db + 2) / 12));
    callback(level);
  });
  return () => subscription.remove();
}

/** Subscribes to partial transcripts. Returns an unsubscribe function. */
export function onPartialTranscript(callback: (text: string) => void): () => void {
  if (!Voice) return () => undefined;
  const emitter = new NativeEventEmitter(Voice);
  const subscription = emitter.addListener('RobesmaVoicePartial', (event: unknown) => {
    callback((event as {text: string}).text);
  });
  return () => subscription.remove();
}
