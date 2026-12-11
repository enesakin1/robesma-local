/**
 * Deterministic EN/TR voice-command parser, ported from the Kotlin Robesma
 * app. No LLM, no network: speech can only produce the allowlisted actions,
 * negated commands are refused, and ambiguous/unknown rooms never guess.
 */

export interface VoiceRoom {
  segmentId: number;
  name: string;
}

export type VoiceCommand =
  | {type: 'cleanAll'}
  | {type: 'cleanRooms'; rooms: VoiceRoom[]}
  | {type: 'cleanAllExcept'; rooms: VoiceRoom[]; excluded: VoiceRoom[]}
  | {type: 'dock'}
  | {type: 'pause'}
  | {type: 'resume'}
  | {type: 'stop'}
  | {type: 'remap'}
  | {type: 'speakStatus'}
  | {type: 'speakBattery'}
  | {type: 'ambiguousRooms'; candidates: VoiceRoom[]}
  | {type: 'unknownRoom'}
  | {type: 'unknownExclusion'}
  | {type: 'noRoomsToClean'}
  | {type: 'unknown'};

export type VoiceLanguage = 'en' | 'tr';

/**
 * Room name as it should sound in a spoken sentence. Roborock's cloud names
 * are often accusative ("Mutfağı", "Çalışma odasını"); speaking
 * "Temizleniyor Mutfağı" sounds broken, so Turkish names are converted to
 * their nominative form for speech only (display names are untouched).
 */
export function spokenRoomName(name: string, language: VoiceLanguage): string {
  if (language !== 'tr') return name;
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 0) return name;
  let last = words[words.length - 1];
  // Possessive + buffer-n accusative: odasını -> odası. The sI before the
  // buffer n is required, so plain -nI words like "Salonu" stay intact.
  if (/s[ıiuü]n[ıiuü]$/.test(last) && last.length > 4) {
    last = last.slice(0, -2);
  } else if (/y[ıiuü]$/.test(last) && last.length > 3) {
    // -yI accusative: antreyi -> antre
    last = last.slice(0, -2);
  } else if (/ğ[ıiuü]$/.test(last) && last.length > 3) {
    // -k softening accusative: mutfağı -> mutfak
    last = last.slice(0, -2) + 'k';
  } else if (/[bcçdfghjklmnprsştvyz][ıiuü]$/.test(last) && last.length > 4) {
    // plain vowel accusative on a consonant-final stem, excluding
    // possessive-looking endings (odası, salonu) which must stay intact:
    // only strip when the stem would end in k/p/ç/t (consonant alternation
    // targets) — handled by the ğ case above; keep others untouched.
    last = last;
  }
  words[words.length - 1] = last;
  return words.join(' ');
}

export function normalizeLanguage(tag: string | null | undefined): VoiceLanguage {
  if (!tag) return 'en';
  const primary = tag.split(/[-_]/)[0]?.toLowerCase();
  return primary === 'tr' ? 'tr' : 'en';
}

export function normalize(text: string, language: VoiceLanguage): string {
  const lowered = text.toLocaleLowerCase(language === 'tr' ? 'tr' : 'en');
  const decomposed = lowered.normalize('NFD');
  let out = '';
  for (const char of decomposed) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "'" || char === '’') continue;
    if (code >= 0x0300 && code <= 0x036f) continue;
    let folded = char;
    if (language === 'tr') {
      if (char === 'ı') folded = 'i';
      else if (char === 'ş') folded = 's';
      else if (char === 'ğ') folded = 'g';
      else if (char === 'ü') folded = 'u';
      else if (char === 'ö') folded = 'o';
      else if (char === 'ç') folded = 'c';
    }
    out += /[a-z0-9]/.test(folded) ? folded : ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function wordsOf(text: string, language: VoiceLanguage): string[] {
  return normalize(text, language).split(' ').filter(Boolean);
}

// ---------------------------------------------------------------- room matcher

const SEPARATORS_TR = new Set(['ve', 'ile', 'veya', 'arti', 'hem']);
const SEPARATORS_EN = new Set(['and', 'with', 'or', 'plus', 'also']);

function stemEnglish(word: string): string {
  let result = word;
  if (result.length > 4 && result.endsWith('ies')) result = result.slice(0, -3) + 'y';
  else if (result.length > 3 && result.endsWith('ses')) result = result.slice(0, -2);
  else if (result.length > 3 && result.endsWith('s') && !result.endsWith('ss')) result = result.slice(0, -1);
  return result;
}

const TR_SUFFIXES = [
  'larindan', 'lerinden', 'larini', 'lerini', 'larin', 'lerin',
  'lari', 'leri', 'lar', 'ler',
  'ndan', 'nden', 'dan', 'den', 'tan', 'ten',
  'nin', 'nun', 'in', 'un',
  'ya', 'ye', 'yi', 'yu', 'da', 'de', 'ta', 'te',
  'la', 'le', 'ca', 'ce', 'u', 'i', 'e', 'a',
].sort((a, b) => b.length - a.length);

function unvoice(word: string): string {
  if (!word) return word;
  const head = word.slice(0, -1);
  const last = word[word.length - 1];
  if (last === 'g') return head + 'k';
  if (last === 'b') return head + 'p';
  if (last === 'd') return head + 't';
  return word;
}

function stemTurkish(word: string): string {
  let result = word;
  for (const suffix of TR_SUFFIXES) {
    if (result.length > suffix.length + 2 && result.endsWith(suffix)) {
      result = result.slice(0, -suffix.length);
      break;
    }
  }
  return unvoice(result);
}

function stem(word: string, language: VoiceLanguage): string {
  return language === 'tr' ? stemTurkish(word) : stemEnglish(word);
}

function wordMatches(token: string, word: string, language: VoiceLanguage): boolean {
  if (token === word) return true;
  if (word.startsWith(token)) return true;
  if (word.length >= 4 && token.startsWith(word)) return true;
  const tokenStem = stem(token, language);
  const wordStem = stem(word, language);
  if (tokenStem.length < 3 || wordStem.length < 3) return false;
  return (
    tokenStem === wordStem ||
    wordStem.startsWith(tokenStem) ||
    tokenStem.startsWith(wordStem)
  );
}

function tokensOf(room: VoiceRoom, language: VoiceLanguage): string[] {
  return normalize(room.name, language).split(' ').filter(Boolean);
}

export interface RoomMatchResult {
  rooms: VoiceRoom[];
  ambiguousCandidates: VoiceRoom[];
}

export function matchRooms(
  input: string,
  rooms: VoiceRoom[],
  language: VoiceLanguage,
): RoomMatchResult {
  if (rooms.length === 0) return {rooms: [], ambiguousCandidates: []};
  const separators = language === 'tr' ? SEPARATORS_TR : SEPARATORS_EN;

  const segments: string[][] = [];
  for (const part of input.split(/[;,:]/)) {
    let current: string[] = [];
    for (const word of wordsOf(part, language)) {
      if (separators.has(word)) {
        if (current.length) segments.push(current);
        current = [];
      } else {
        current.push(word);
      }
    }
    if (current.length) segments.push(current);
  }

  const selected = new Map<number, VoiceRoom>();
  for (const segment of segments) {
    if (segment.length === 0) continue;
    const matches = rooms.filter(room =>
      tokensOf(room, language).every(token =>
        segment.some(word => wordMatches(token, word, language)),
      ),
    );
    const specific = mostSpecific(matches, language);
    if (specific.length > 1) {
      if (isConfusable(specific, language)) {
        return {rooms: [], ambiguousCandidates: specific};
      }
      specific.forEach(room => selected.set(room.segmentId, room));
      continue;
    }
    if (specific[0]) selected.set(specific[0].segmentId, specific[0]);
  }
  return {rooms: Array.from(selected.values()), ambiguousCandidates: []};
}

function mostSpecific(matches: VoiceRoom[], language: VoiceLanguage): VoiceRoom[] {
  if (matches.length <= 1) return matches;
  const tokens = new Map(matches.map(room => [room.segmentId, tokensOf(room, language)]));
  return matches.filter(room => {
    const own = tokens.get(room.segmentId) ?? [];
    return !matches.some(
      other =>
        other.segmentId !== room.segmentId &&
        (tokens.get(other.segmentId) ?? []).length > own.length &&
        (tokens.get(other.segmentId) ?? []).every(t => own.includes(t)),
    );
  });
}

function isConfusable(rooms: VoiceRoom[], language: VoiceLanguage): boolean {
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const aTokens = tokensOf(rooms[i], language);
      const bTokens = tokensOf(rooms[j], language);
      if (aTokens.some(t => bTokens.includes(t)) || bTokens.some(t => aTokens.includes(t))) {
        return true;
      }
      const aName = normalize(rooms[i].name, language);
      const bName = normalize(rooms[j].name, language);
      if (aName.startsWith(bName) || bName.startsWith(aName)) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------- vocabularies

interface Vocab {
  negations: string[];
  exclusionWords: Set<string>;
  exclusionPhrases: string[];
  allRoomWords: Set<string>;
  allRoomPhrases: string[];
  nonRoomPhrases: string[];
  remap: string[];
  dock: string[];
  battery: string[];
  cleanAll: string[];
  stop: string[];
  pause: string[];
  resume: string[];
  status: string[];
  cleaningVerbs: string[];
}

const TR: Vocab = {
  negations: ['temizleme', 'supurme', 'baslatma', 'yapma', 'gitme', 'donme'],
  exclusionWords: new Set(['haric', 'harici', 'haricinde', 'haricindeki', 'disinda', 'disindaki']),
  exclusionPhrases: [],
  allRoomWords: new Set([
    'tum', 'butun', 'hepsi', 'hepsini', 'hepsinden', 'tumu', 'tumunu',
    'kalan', 'kalanlar', 'kalanlari', 'diger', 'digerleri', 'digerlerini',
    'odalari', 'odalar', 'odalarin', 'evi', 'daireyi',
  ]),
  allRoomPhrases: ['her yeri', 'her yer', 'her yerde'],
  nonRoomPhrases: [
    'tum odalari', 'tum odalarin', 'tum odalar',
    'butun odalari', 'butun odalarin', 'butun odalar',
    'tum evi', 'tum evin', 'tum ev',
    'butun evi', 'butun evin', 'butun ev',
    'tum daireyi', 'tum daire', 'butun daireyi', 'butun daire',
    'her yeri', 'her yer', 'her yerde',
    'diger odalari', 'diger odalar', 'digerlerini', 'digerleri', 'diger',
    'kalan odalari', 'kalan odalar', 'kalanlari', 'kalanlar', 'kalan',
    'hepsini', 'hepsinden', 'hepsi', 'tumunu', 'tumu',
    'odalari', 'odalar', 'odalarin',
    'evi', 'daireyi',
    'temizle', 'temizlesin', 'temizleme', 'temizligi', 'temizlik',
    'supur', 'supursun', 'supurme',
    'yika', 'paspa',
    'lutfen', 'simdi', 'bana', 'hemen', 'bir',
  ].sort((a, b) => b.length - a.length),
  remap: [
    'yeniden haritalandir', 'yeniden haritalama', 'yeniden harita',
    'haritayi yeniden', 'haritayi yenile', 'haritayi guncelle',
    'haritayi sil', 'haritayi sifirla', 'haritayi bastan', 'haritayi tekrar',
    'hizli haritalandir', 'hizli harita', 'bastan haritalandir',
    'bastan tara', 'tekrar haritalandir', 'yeniden tara', 'yeniden tarama',
    'harita olustur', 'harita cikar',
  ],
  dock: [
    'istasyon', 'sarja git', 'sarja gonder', 'sarja don', 'sarj olmaya',
    'sarj et', 'geri don', 'dona don', 'yuvasina', 'yuvalan', 'sarjina don',
    'eve don', 'eve geri don', 'yuvaya don', 'docka git', 'doka don',
  ],
  battery: ['sarj', 'pil', 'batarya', 'enerji'],
  cleanAll: [
    'butun ev', 'tum ev', 'evi temizle', 'evi supur', 'her yeri', 'bastan sona',
    'tum odalar', 'butun odalar', 'ev temizligi', 'butun daire', 'tum daire',
    'temizligi baslat', 'supurmeye basla', 'her tarafi temizle',
  ],
  stop: ['durdur', 'iptal', 'bitir', 'son ver', 'kes'],
  pause: ['duraklat', 'beklet', 'bekle', 'mola', 'ara ver'],
  resume: ['devam', 'kaldigin yerden', 'kaldigi yerden', 'sur dur'],
  status: [
    'durum', 'ne yapiyor', 'nerede', 'nasil gidiyor', 'hazir mi',
    'ne alemde', 'bilgi ver', 'anlat',
  ],
  cleaningVerbs: ['temizle', 'supur', 'temizlik', 'yika', 'paspa'],
};

const EN: Vocab = {
  negations: [
    'dont clean', 'do not clean', 'never clean',
    'dont vacuum', 'do not vacuum', 'never vacuum',
    'dont start', 'do not start', 'never start',
    'dont stop', 'do not stop', 'never stop', 'dont halt', 'never halt',
    'dont dock', 'do not dock', 'never dock',
    'dont remap', 'do not remap', 'never remap',
    'dont pause', 'do not pause', 'never pause',
    'never mind',
  ],
  exclusionWords: new Set(['except', 'excluding']),
  exclusionPhrases: ['except for', 'other than', 'apart from', 'but not'],
  allRoomWords: new Set([
    'all', 'every', 'whole', 'entire', 'remaining', 'rest', 'other', 'others',
    'rooms', 'room', 'house', 'home', 'apartment', 'everything', 'everywhere', 'else',
  ]),
  allRoomPhrases: ['all rooms', 'every room', 'whole house', 'entire house', 'all of them'],
  nonRoomPhrases: [
    'all the rooms', 'all rooms', 'every room', 'the other rooms', 'other rooms',
    'the remaining rooms', 'remaining rooms', 'the rest',
    'the whole house', 'whole house', 'the entire house', 'entire house',
    'all of them', 'everything', 'everywhere',
    'the house', 'house', 'home', 'apartment',
    'clean', 'vacuum', 'sweep', 'mop',
    'please', 'now', 'for me', 'right now', 'the robot', 'robot',
  ].sort((a, b) => b.length - a.length),
  remap: [
    'remap', 'delete the map', 'erase the map', 'reset the map',
    'rebuild the map', 'new map', 'map again', 'scan again',
    'build a map', 'create a map', 'start mapping', 'quick mapping',
    'redo the map', 'recreate the map', 'delete map', 'erase map', 'new mapping',
  ],
  dock: [
    'go to the dock', 'return to the dock', 'back to the dock',
    'go to dock', 'return to dock', 'to the dock', 'dock',
    'to the base', 'back to base', 'base station',
    'charging station', 'go to the charger', 'return to charger',
    'go charge', 'go home', 'return home', 'head home',
  ],
  battery: ['battery', 'charge level', 'battery level', 'how much charge'],
  cleanAll: [
    'clean the whole house', 'clean the entire house', 'clean whole house',
    'clean everything', 'clean all rooms', 'clean all the rooms',
    'clean the house', 'clean everywhere', 'whole house', 'entire house',
    'all rooms', 'every room', 'full clean', 'full house',
  ],
  stop: ['stop', 'cancel', 'abort', 'stop cleaning', 'end cleaning', 'halt'],
  pause: ['pause', 'take a break', 'hold on'],
  resume: ['resume', 'continue', 'carry on', 'keep going', 'keep cleaning', 'start again'],
  status: [
    'status', 'what is it doing', 'what are you doing', 'where is it',
    'how is it going', 'is it ready', 'tell me', 'where are you',
    'are you done', 'is it cleaning',
  ],
  cleaningVerbs: ['clean', 'vacuum', 'sweep', 'mop'],
};

function exclusionAt(words: string[], vocab: Vocab): {index: number; length: number} | null {
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (vocab.exclusionWords.has(word)) return {index, length: 1};
    for (const phrase of vocab.exclusionPhrases) {
      const phraseWords = phrase.split(' ');
      if (phraseWords[0] === word && words.slice(index, index + phraseWords.length).join(' ') === phrase) {
        return {index, length: phraseWords.length};
      }
    }
  }
  return null;
}

function stripNonRoomWords(text: string, vocab: Vocab, language: VoiceLanguage): string {
  let result = ` ${normalize(text, language)} `;
  for (const phrase of vocab.nonRoomPhrases) {
    result = result.replace(new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ');
  }
  return normalize(result, language);
}

export function parseVoiceCommand(
  transcript: string,
  rooms: VoiceRoom[],
  language: VoiceLanguage,
): VoiceCommand {
  const vocab = language === 'tr' ? TR : EN;
  const text = normalize(transcript, language);
  if (!text) return {type: 'unknown'};

  if (vocab.negations.some(n => text.includes(n))) return {type: 'unknown'};
  if (vocab.remap.some(p => text.includes(p))) return {type: 'remap'};
  if (vocab.dock.some(p => text.includes(p))) return {type: 'dock'};
  if (vocab.battery.some(p => text.includes(p))) return {type: 'speakBattery'};

  const words = wordsOf(text, language);
  if (exclusionAt(words, vocab)) {
    return parseExclusion(text, words, rooms, vocab, language);
  }

  if (vocab.cleanAll.some(p => text.includes(p))) return {type: 'cleanAll'};
  if (vocab.stop.some(p => text.includes(p))) return {type: 'stop'};
  if (vocab.pause.some(p => text.includes(p))) return {type: 'pause'};
  if (vocab.resume.some(p => text.includes(p))) return {type: 'resume'};
  if (vocab.status.some(p => text.includes(p))) return {type: 'speakStatus'};

  const match = matchRooms(transcript, rooms, language);
  if (match.ambiguousCandidates.length > 0) {
    return {type: 'ambiguousRooms', candidates: match.ambiguousCandidates};
  }
  if (match.rooms.length > 0) return {type: 'cleanRooms', rooms: match.rooms};
  return vocab.cleaningVerbs.some(p => text.includes(p))
    ? {type: 'unknownRoom'}
    : {type: 'unknown'};
}

function parseExclusion(
  text: string,
  words: string[],
  rooms: VoiceRoom[],
  vocab: Vocab,
  language: VoiceLanguage,
): VoiceCommand {
  const marker = exclusionAt(words, vocab);
  if (!marker) return {type: 'unknown'};

  const allRoomsRequested =
    words.some(w => vocab.allRoomWords.has(w)) ||
    vocab.allRoomPhrases.some(p => text.includes(p));
  if (!allRoomsRequested) return {type: 'unknownExclusion'};
  if (rooms.length === 0) return {type: 'unknownRoom'};

  const candidateWords = [
    ...words.slice(0, marker.index),
    ...words.slice(marker.index + marker.length),
  ];
  const candidate = stripNonRoomWords(candidateWords.join(' '), vocab, language);
  if (!candidate) return {type: 'unknownExclusion'};

  const match = matchRooms(candidate, rooms, language);
  if (match.ambiguousCandidates.length > 0 || match.rooms.length === 0) {
    return {type: 'unknownExclusion'};
  }
  const excludedIds = new Set(match.rooms.map(r => r.segmentId));
  const remaining = rooms.filter(r => !excludedIds.has(r.segmentId));
  if (remaining.length === 0) return {type: 'noRoomsToClean'};
  return {type: 'cleanAllExcept', rooms: remaining, excluded: match.rooms};
}

export type ConfirmationAnswer = 'confirm' | 'cancel' | null;

const CONFIRM_TR = {words: new Set(['evet', 'tamam', 'tamamdir', 'onay', 'onayla', 'onayliyorum', 'basla', 'baslat', 'olur', 'kabul', 'okey', 'ok']), phrases: ['onay veriyorum']};
const CANCEL_TR = {words: new Set(['hayir', 'iptal', 'vazgec', 'vazgectim', 'yapma', 'baslama', 'olmaz', 'istemiyorum', 'etmiyorum', 'vermiyorum', 'onaylamiyorum', 'degil', 'yok', 'dur', 'bekle']), phrases: ['iptal et', 'vazgec', 'temizleme', 'baslatma']};
const CONFIRM_EN = {words: new Set(['yes', 'okay', 'ok', 'sure', 'confirm', 'confirmed', 'go', 'start', 'begin', 'do']), phrases: ['go ahead', 'do it', 'please do']};
const CANCEL_EN = {words: new Set(['no', 'cancel', 'dont', 'not', 'never', 'stop', 'wait']), phrases: ['never mind', 'do not', 'dont do it']};

export function parseConfirmation(transcript: string, language: VoiceLanguage): ConfirmationAnswer {
  const text = normalize(transcript, language);
  if (!text) return null;
  const confirm = language === 'tr' ? CONFIRM_TR : CONFIRM_EN;
  const cancel = language === 'tr' ? CANCEL_TR : CANCEL_EN;
  const wordSet = new Set(text.split(' ').filter(Boolean));
  const isConfirm =
    [...confirm.words].some(w => wordSet.has(w)) || confirm.phrases.some(p => text.includes(p));
  const isCancel =
    [...cancel.words].some(w => wordSet.has(w)) || cancel.phrases.some(p => text.includes(p));
  if (isCancel) return 'cancel';
  if (isConfirm) return 'confirm';
  return null;
}
