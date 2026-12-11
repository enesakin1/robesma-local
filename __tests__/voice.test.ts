import {
  matchRooms,
  normalize,
  normalizeLanguage,
  parseConfirmation,
  parseVoiceCommand,
  spokenRoomName,
  type VoiceRoom,
} from '../src/voice/parser';
import {stateText} from '../src/roborock/client';
import {extractSegmentMap} from '../src/roborock/client';

const enRooms: VoiceRoom[] = [
  {segmentId: 17, name: 'Living room'},
  {segmentId: 18, name: 'Kitchen'},
  {segmentId: 19, name: 'Bedroom'},
  {segmentId: 20, name: 'Bathroom'},
];

const trRooms: VoiceRoom[] = [
  {segmentId: 17, name: 'Salon'},
  {segmentId: 18, name: 'Mutfak'},
  {segmentId: 19, name: 'Yatak odası'},
];

describe('language + normalization', () => {
  it('maps tags to en/tr with en default', () => {
    expect(normalizeLanguage('tr-TR')).toBe('tr');
    expect(normalizeLanguage('en_US')).toBe('en');
    expect(normalizeLanguage('de-DE')).toBe('en');
    expect(normalizeLanguage(null)).toBe('en');
  });

  it('folds Turkish dotted/dotless I', () => {
    expect(normalize('IĞDIR İSTANBUL', 'tr')).toBe('igdir istanbul');
  });

  it('strips apostrophes in English', () => {
    expect(normalize("Don't stop!", 'en')).toBe('dont stop');
  });
});

describe('english commands', () => {
  const parse = (text: string) => parseVoiceCommand(text, enRooms, 'en');

  it('cleans rooms', () => {
    expect(parse('Clean the kitchen.')).toEqual({type: 'cleanRooms', rooms: [enRooms[1]]});
    expect(parse('Clean the living room and the kitchen.')).toEqual({
      type: 'cleanRooms',
      rooms: [enRooms[0], enRooms[1]],
    });
  });

  it('whole house and exclusion', () => {
    expect(parse('Clean the whole house.')).toEqual({type: 'cleanAll'});
    expect(parse('Clean all rooms except the kitchen.')).toEqual({
      type: 'cleanAllExcept',
      rooms: [enRooms[0], enRooms[2], enRooms[3]],
      excluded: [enRooms[1]],
    });
    expect(parse('Clean everything other than the bathroom.')).toEqual({
      type: 'cleanAllExcept',
      rooms: [enRooms[0], enRooms[1], enRooms[2]],
      excluded: [enRooms[3]],
    });
  });

  it('controls', () => {
    expect(parse('Go home.')).toEqual({type: 'dock'});
    expect(parse('Go to the charger.')).toEqual({type: 'dock'});
    expect(parse('What is the charge level?')).toEqual({type: 'speakBattery'});
    expect(parse('Hold on.')).toEqual({type: 'pause'});
    expect(parse('Keep cleaning.')).toEqual({type: 'resume'});
    expect(parse('Halt.')).toEqual({type: 'stop'});
    expect(parse('Where are you?')).toEqual({type: 'speakStatus'});
    expect(parse('Redo the map.')).toEqual({type: 'remap'});
  });

  it('unknown room and negations never execute', () => {
    expect(parse('Clean the attic.')).toEqual({type: 'unknownRoom'});
    expect(parse("Don't clean the kitchen.")).toEqual({type: 'unknown'});
    expect(parse('Never remap the map.')).toEqual({type: 'unknown'});
    expect(parse('Make me a coffee.')).toEqual({type: 'unknown'});
  });

  it('ambiguous duplicate names ask instead of guessing', () => {
    const dup: VoiceRoom[] = [
      {segmentId: 31, name: 'Living room'},
      {segmentId: 32, name: 'Living room'},
    ];
    expect(parseVoiceCommand('Clean the living room.', dup, 'en')).toEqual({
      type: 'ambiguousRooms',
      candidates: dup,
    });
  });
});

describe('turkish commands', () => {
  const parse = (text: string) => parseVoiceCommand(text, trRooms, 'tr');

  it('rooms and whole home', () => {
    expect(parse('Mutfağı temizle.')).toEqual({type: 'cleanRooms', rooms: [trRooms[1]]});
    expect(parse('Bütün evi temizle.')).toEqual({type: 'cleanAll'});
    expect(parse('Temizliği başlat.')).toEqual({type: 'cleanAll'});
  });

  it('exclusion and controls', () => {
    expect(parse('Mutfak hariç tüm odaları temizle.')).toEqual({
      type: 'cleanAllExcept',
      rooms: [trRooms[0], trRooms[2]],
      excluded: [trRooms[1]],
    });
    expect(parse('Eve dön.')).toEqual({type: 'dock'});
    expect(parse('Kaldığın yerden.')).toEqual({type: 'resume'});
  });

  it('negations never execute', () => {
    expect(parse('Mutfağı temizleme.')).toEqual({type: 'unknown'});
    expect(parse('İstasyona gitme.')).toEqual({type: 'unknown'});
  });
});

describe('room matcher', () => {
  it('english plural still matches', () => {
    const result = matchRooms('clean the kitchens', enRooms, 'en');
    expect(result.rooms.map(r => r.segmentId)).toEqual([18]);
  });

  it('turkish suffix and softening', () => {
    const result = matchRooms('mutfağı temizle', trRooms, 'tr');
    expect(result.rooms.map(r => r.segmentId)).toEqual([18]);
  });
});

describe('confirmation', () => {
  it('english yes/no', () => {
    expect(parseConfirmation('Yes.', 'en')).toBe('confirm');
    expect(parseConfirmation('go ahead', 'en')).toBe('confirm');
    expect(parseConfirmation("don't do it", 'en')).toBe('cancel');
    expect(parseConfirmation('yes, no', 'en')).toBe('cancel');
    expect(parseConfirmation('clean the kitchen', 'en')).toBeNull();
  });

  it('turkish yes/no', () => {
    expect(parseConfirmation('Evet.', 'tr')).toBe('confirm');
    expect(parseConfirmation('Hayır.', 'tr')).toBe('cancel');
    expect(parseConfirmation('onaylamıyorum', 'tr')).toBe('cancel');
  });
});

describe('localized state text', () => {
  it('turkish labels', () => {
    expect(stateText(5, 'tr')).toBe('Temizlik yapıyor');
    expect(stateText(8, 'tr')).toBe('Şarj oluyor');
    expect(stateText(null, 'tr')).toBe('Durum bilinmiyor');
  });

  it('english labels', () => {
    expect(stateText(5, 'en')).toBe('Cleaning');
    expect(stateText(null, 'en')).toBe('Status unknown');
  });
});

describe('room mapping parsing formats', () => {
  it('accepts a JSON string result', () => {
    expect(extractSegmentMap('[["17","iot-a"],["18","iot-b"]]')).toEqual(
      new Map([
        [17, 'iot-a'],
        [18, 'iot-b'],
      ]),
    );
  });

  it('accepts an object keyed by segment id', () => {
    expect(extractSegmentMap({'17': 'iot-a', '20': 'iot-c'})).toEqual(
      new Map([
        [17, 'iot-a'],
        [20, 'iot-c'],
      ]),
    );
  });
});

describe('spoken room names (turkish)', () => {
  it('converts accusative cloud names to nominative for speech', () => {
    expect(spokenRoomName('Mutfağı', 'tr')).toBe('Mutfak');
    expect(spokenRoomName('Antreyi', 'tr')).toBe('Antre');
    expect(spokenRoomName('Çalışma odasını', 'tr')).toBe('Çalışma odası');
    expect(spokenRoomName('Ebeveyn yatak odasını', 'tr')).toBe('Ebeveyn yatak odası');
  });

  it('leaves nominative/possessive names untouched', () => {
    expect(spokenRoomName('Oturma odası', 'tr')).toBe('Oturma odası');
    expect(spokenRoomName('Yatak odası', 'tr')).toBe('Yatak odası');
    expect(spokenRoomName('Salonu', 'tr')).toBe('Salonu');
    expect(spokenRoomName('Mutfak', 'tr')).toBe('Mutfak');
  });

  it('never rewrites english names', () => {
    expect(spokenRoomName('Kitchen', 'en')).toBe('Kitchen');
  });
});
