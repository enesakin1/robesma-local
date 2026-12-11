import {NativeEventEmitter, NativeModules, PermissionsAndroid, Platform} from 'react-native';

interface VoiceModuleNative {
  startListening: (locale: string) => Promise<string>;
  stopListening: () => void;
  speak: (text: string, locale: string) => Promise<void>;
  stopSpeaking: () => void;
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

/** Subscribes to partial transcripts. Returns an unsubscribe function. */
export function onPartialTranscript(callback: (text: string) => void): () => void {
  if (!Voice) return () => undefined;
  const emitter = new NativeEventEmitter(Voice);
  const subscription = emitter.addListener('RobesmaVoicePartial', (event: unknown) => {
    callback((event as {text: string}).text);
  });
  return () => subscription.remove();
}
