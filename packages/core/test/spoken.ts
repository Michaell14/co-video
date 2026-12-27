/**
 * Somebody who speaks a text, as times: when each word is said, and what a finder of speech makes of it.
 * It goes by other rules than the line-up does (sounds in place of syllables, a mood for every sentence),
 * so that what is measured with it is not only that the line-up agrees with itself.
 */
import { readScript, type ScriptWord } from '../src';
import { numbers } from './signals';

export interface Way {
  name: string;
  /** How long everything takes, 1 being usual, and how much that changes over minutes and from sentence to sentence. */
  rate: number;
  drift: number;
  mood: number;
  /** How likely a pause is at a sign, how likely between two words, and how long they are. */
  pauses: number;
  within: number;
  long: number;
  /** How often there is an "er", a word said twice, a sentence that is not in the text, one that is left out. */
  ers: number;
  twice: number;
  adds: number;
  skips: number;
  /** Seconds of a pause that the finder does not hear, and how often it takes a knock for a word. */
  joins: number;
  knocks: number;
}

const reads: Way = {
  name: 'reads aloud',
  rate: 1,
  drift: 0.05,
  mood: 0.06,
  pauses: 0.92,
  within: 0.03,
  long: 1,
  ers: 0,
  twice: 0,
  adds: 0,
  skips: 0,
  joins: 0.18,
  knocks: 0,
};
const freely: Way = {
  ...reads,
  name: 'speaks freely',
  drift: 0.12,
  mood: 0.14,
  within: 0.08,
  ers: 0.03,
  twice: 0.012,
  pauses: 0.8,
};
export const WAYS: readonly Way[] = [
  reads,
  { ...reads, name: 'slow, with pauses', rate: 1.35, within: 0.1, long: 1.5 },
  { ...reads, name: 'fast, hardly a pause', rate: 0.72, pauses: 0.55, long: 0.6, joins: 0.22 },
  freely,
  { ...freely, name: 'speaks freely and adds sentences', adds: 0.07, skips: 0.03 },
  { ...reads, name: 'a loud room', drift: 0.1, mood: 0.1, joins: 0.45, knocks: 0.03, within: 0.05 },
  { ...reads, name: 'music under it', drift: 0.1, mood: 0.1, joins: 0.8, knocks: 0.05 },
];

const LONG_SOUNDS = 'aeiouyäöüáàâãéèêëíìîóòôõúùûąęаеёиоуыэюяsfzvžšшщчцж';

/** Seconds a word takes, by its sounds. */
function wordSeconds(word: string, chance: () => number): number {
  const w = word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  let sum = 0;
  let before = '';
  for (const c of w) {
    if (/\p{N}/u.test(c)) sum += c === '0' ? 0.12 : 0.33;
    else if (/\p{Script=Han}/u.test(c)) sum += 0.16 + 0.06 * chance();
    else if (/\p{Script=Hangul}/u.test(c)) sum += 0.17;
    else if (/[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(c)) sum += 0.125;
    else if (/\p{M}/u.test(c)) continue;
    else if (/\p{Script=Thai}/u.test(c)) sum += 0.08;
    else sum += (LONG_SOUNDS.includes(c) ? 0.082 : 0.06) * (c === before ? 0.2 : 1);
    before = c;
  }
  if (w.length <= 3 && !/\p{N}/u.test(w)) sum *= 0.72;
  return Math.max(0.06, sum * Math.exp(0.2 * normal(chance)));
}

const normal = (chance: () => number): number =>
  Math.sqrt(-2 * Math.log(chance() + 1e-12)) * Math.cos(2 * Math.PI * chance());

export interface Spoken {
  words: ScriptWord[];
  /** The second each word begins at, NaN for one that is left out. */
  at: number[];
  /** Where somebody is found to speak, in seconds. */
  speech: [number, number][];
  /** How long it goes on. */
  seconds: number;
}

/** The words of `text` as somebody says them. */
export function spoken(text: string, way: Way, seed: number): Spoken {
  const chance = numbers(seed);
  const words = readScript(text).blocks.flatMap((b) => (b.note ? [] : b.words));
  const at: number[] = [];
  const voiced: [number, number][] = [];
  let t = 0.5 + 2 * chance();
  const say = (seconds: number): void => {
    voiced.push([t, t + seconds]);
    t += seconds;
  };
  const wait = (seconds: number): void => {
    t += Math.max(0.05, seconds * way.long * Math.exp(0.55 * normal(chance)));
  };
  const [who, phase] = [Math.exp(0.08 * normal(chance)), 7 * chance()];
  let mood = 0;
  let left = false;
  let begins = true;
  for (const w of words) {
    if (begins) {
      mood = way.mood * normal(chance);
      left = chance() < way.skips;
    }
    begins = w.stop === 'end' || w.stop === 'block';
    if (left) {
      at.push(NaN);
      continue;
    }
    const by = way.rate * who * Math.exp(way.drift * Math.sin(t / 23 + phase) + mood);
    if (chance() < way.ers) {
      if (chance() < 0.6) wait(0.2);
      say(0.2 + 0.3 * chance());
      if (chance() < 0.6) wait(0.25);
    }
    if (chance() < way.twice) say(wordSeconds(w.text, chance) * by);
    at.push(t);
    say(wordSeconds(w.text, chance) * by * (w.stop === 'none' ? 1 : 1.3));
    const likely = { none: way.within, comma: 0.45, part: 0.65, end: 1, block: 1.05 }[w.stop];
    if (chance() < likely * (w.stop === 'none' ? 1 : way.pauses))
      wait({ none: 0.28, comma: 0.3, part: 0.4, end: 0.55, block: 0.9 }[w.stop]);
    if (!begins || chance() >= way.adds) continue;
    for (let n = 1 + Math.floor(3 * chance()); n > 0; n--) {
      say(0.8 + 2.5 * chance());
      wait(0.4);
    }
  }
  const speech: [number, number][] = [];
  const add = (from: number, to: number, close: number): void => {
    const last = speech[speech.length - 1];
    if (last && from - last[1] < close) last[1] = Math.max(last[1], to);
    else speech.push([from, to]);
  };
  for (const [from, to] of voiced) {
    const last = speech[speech.length - 1];
    if (last && from - last[1] > 0.7 && chance() < way.knocks) add(last[1] + 0.25, last[1] + 0.45, 0);
    add(from, to, Math.max(0.12, way.joins * Math.exp(0.35 * normal(chance))));
  }
  return {
    words,
    at,
    speech: speech
      .map(([a, b]): [number, number] => [a - 0.03 + 0.03 * normal(chance), b + 0.04 + 0.03 * normal(chance)])
      .filter(([a, b]) => b - a > 0.12),
    seconds: t,
  };
}

/** What somebody says in front of a camera, in nine languages. */
export const TALKS: Record<string, string[]> = {
  de: [
    'Hallo und willkommen zurück auf meinem Kanal!',
    'Heute zeige ich euch, wie ihr mit ganz einfachen Mitteln ein richtig gutes Brot backen könnt.',
    'Ihr braucht nur vier Zutaten: Mehl, Wasser, Salz und ein bisschen Geduld.',
    'Das klingt erst einmal nach wenig, aber genau darin liegt der Trick.',
    'Viele Leute glauben, dass man dafür eine teure Maschine braucht.',
    'Stimmt nicht!',
    'Ich habe das jahrelang mit einer Schüssel und einem Holzlöffel gemacht, und es hat immer funktioniert.',
    'Wenn der Teig zu klebrig ist, lasst ihn einfach zehn Minuten stehen, bevor ihr weitermacht.',
    'Danach sieht die Welt schon ganz anders aus.',
    'Wichtig ist, dass der Ofen wirklich heiß ist, also mindestens 240 Grad.',
    'Meine Oma hat immer gesagt: Ein gutes Brot erkennt man am Klang.',
    'Man klopft unten drauf, und wenn es hohl klingt, ist es fertig.',
    'Und jetzt kommt der schwierigste Teil: warten.',
    'Schreibt mir gern in die Kommentare, wie es bei euch geworden ist.',
    'Ach so, und vergesst das Salz nicht, das ist mir selbst schon zweimal passiert.',
    'Bis zum nächsten Mal!',
  ],
  en: [
    'Okay, so today I want to talk about something that took me way too long to figure out.',
    'When you start making videos, everybody tells you to buy a better camera.',
    'I think that is wrong.',
    'What people actually notice first is the sound, because bad sound makes you tired after thirty seconds.',
    'So before you spend any money, find a quiet room with a carpet, a couch and some curtains.',
    'Put the microphone close to your mouth, about a hand away, and speak a little slower than you normally would.',
    'You will feel silly.',
    'Everybody does.',
    'The second thing is light, and the good news is that you already own the best one there is: a window.',
    'Sit so that it is in front of you, not behind you, unless you want to look like a witness in a crime show.',
    'Now, editing.',
    'Cut out everything that does not help, even if you love it.',
    'If a sentence works without a word, the word has to go.',
    'My first video was eleven minutes long, and there were maybe three good minutes in it.',
    'I still have it somewhere, and no, you cannot see it.',
    'Thanks for watching, and I will see you next week!',
  ],
  fr: [
    'Bonjour à tous, et bienvenue dans ce nouvel épisode.',
    "Aujourd'hui, nous allons parler d'un sujet qui me tient beaucoup à cœur : les petits villages de montagne.",
    "Quand j'étais enfant, nous y passions tous nos étés, loin du bruit et des voitures.",
    "Il n'y avait pas de télévision, mais il y avait des vaches, des rivières et des histoires.",
    'Chaque soir, mon grand-père racontait la même, et chaque soir elle était différente.',
    'Est-ce que tout était mieux avant ?',
    'Je ne crois pas.',
    "Mais je pense que l'on savait mieux s'ennuyer, et que cela nous rendait plus curieux.",
    'Si vous passez un jour par là, prenez le temps de vous arrêter.',
    'Vous ne le regretterez pas !',
  ],
  es: [
    'Hola a todos, ¿qué tal estáis?',
    'Hoy vamos a cocinar algo muy sencillo, pero que siempre sale bien.',
    'Necesitamos tres huevos, una patata grande, media cebolla y aceite de oliva.',
    'Primero cortamos la patata en trozos pequeños, porque así se hace más rápido.',
    'Mientras tanto, batimos los huevos con un poco de sal.',
    'No os preocupéis si no queda perfecta.',
    'La primera tortilla nunca queda perfecta, y la segunda tampoco.',
    'Cuando esté dorada por un lado, hay que darle la vuelta con un plato, sin miedo.',
    '¡Y ya está!',
    'Si os ha gustado, contadme en los comentarios cómo la hacéis vosotros.',
  ],
  ja: [
    '皆さん、こんにちは。',
    '今日は、簡単に作れる朝ごはんを紹介します。',
    '必要なものは、卵とパンと少しのバターだけです。',
    'まず、フライパンを弱い火で温めてください。',
    'バターが溶けたら、卵を入れて、ゆっくり混ぜます。',
    'ここで急ぐと、固くなってしまうので、気をつけましょう。',
    'できあがったら、パンにのせて、すぐに食べてください。',
    'とても美しい色ですね。',
    'ぜひ、家で試してみてください。',
  ],
  zh: [
    '大家好，欢迎来到我的频道。',
    '今天我想跟大家聊一聊怎么学习一门新的语言。',
    '很多人觉得自己年纪大了，学不会了。',
    '其实不是这样的。',
    '最重要的是每天都练习一点，哪怕只有十分钟。',
    '你可以听歌，看电影，也可以跟朋友聊天。',
    '不要怕说错，因为每个人都会说错。',
    '如果你坚持半年，你一定会看到很大的进步。',
    '好了，今天就到这里，我们下次再见！',
  ],
  ko: [
    '안녕하세요, 여러분.',
    '오늘은 제가 가장 좋아하는 산책길을 소개해 드리려고 합니다.',
    '이 길은 도시 한가운데에 있지만, 아주 조용합니다.',
    '봄에는 꽃이 피고, 가을에는 나뭇잎이 빨갛게 물듭니다.',
    '걷다 보면 작은 카페가 하나 나오는데, 커피가 정말 맛있어요.',
    '시간이 있으면 꼭 한번 가 보세요.',
    '다음 영상에서 다시 만나요!',
  ],
  th: [
    'สวัสดีครับ ยินดีต้อนรับทุกคน',
    'วันนี้เราจะพาไปดูตลาดน้ำที่อยู่ไม่ไกลจากเมืองหลวง',
    'ที่นี่มีอาหารอร่อยมากมาย ทั้งของหวานและของคาว',
    'ผมชอบก๋วยเตี๋ยวเรือที่สุด เพราะน้ำซุปเข้มข้นมาก',
    'ถ้ามาถึงตอนเช้า คนจะยังไม่เยอะ',
    'อย่าลืมพกหมวกมาด้วย เพราะแดดแรงมาก',
    'แล้วพบกันใหม่ครับ',
  ],
  ru: [
    'Привет, друзья!',
    'Сегодня я расскажу вам о том, как мы строили дом в деревне.',
    'Сначала у нас не было ни воды, ни электричества, но был очень красивый вид из окна.',
    'Мой отец говорил, что фундамент — это самое главное.',
    'Он был прав.',
    'Если бы мы торопились, всё пришлось бы переделывать.',
    'Когда наконец пошёл снег, крыша была уже готова, и мы сидели у печки и пили чай.',
    'Спасибо, что смотрите!',
  ],
};

/** A text of so many sentences, in paragraphs. */
export function talkText(language: string, sentences: number, seed: number): string {
  const chance = numbers(seed);
  const list = TALKS[language];
  const space = /^(ja|zh)$/.test(language) ? '' : ' ';
  let out = '';
  for (let i = 0, inPart = 0; i < sentences; i++, inPart++) {
    if (inPart && (chance() < 0.15 || inPart > 7)) {
      out += '\n\n';
      inPart = 0;
    }
    out += (inPart ? space : '') + list[i < list.length ? i : Math.floor(chance() * list.length)];
  }
  return out;
}
