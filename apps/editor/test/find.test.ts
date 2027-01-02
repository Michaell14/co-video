import { describe, expect, it } from 'vitest';
import { find, fold, near, type Findable } from '../src/features/search/find';
import {
  captions,
  commands,
  effects,
  fonts,
  generators,
  looks,
  shapes,
  titles,
  transitions,
} from './search-things';

const names = (items: Findable[], query: string): string[] => find(items, query, (i) => i).map((i) => i.name);
/** As the palette asks: by the name alone, without what a thing is described as. */
const bare = ({ key, name, under }: Findable): Findable => ({ key, name, under });
// The crossfade is there as a command, and as a tile in the library alone. So is what hides an area.
const added = transitions.filter((t) => t.key !== 'tr:crossfade');
const put = effects.filter((e) => e.key !== 'fx:hideArea');
const palette = [...commands, ...looks, ...put, ...added, ...titles].map(bare);
/** Commands that come later, with the words that are there for them. */
const later: Findable[] = [
  { key: 'cmd:frame-vertical', name: 'Make the project vertical (9:16)' },
  { key: 'cmd:edit-volume', name: 'Change the volume of the selected clips' },
  { key: 'cmd:edit-speed', name: 'Change the speed of the selected clips' },
  { key: 'cmd:edit-crop', name: 'Crop the selected clips' },
  { key: 'cmd:open-looks', name: 'Browse looks' },
];

describe('finding things by what someone types', () => {
  it('gives everything as it came for nothing, and nothing for what is no word', () => {
    expect(names(effects, '')).toEqual(effects.map((e) => e.name));
    expect(names(effects, '   ')).toEqual(effects.map((e) => e.name));
    expect(names(effects, '???')).toEqual([]);
    expect(names(effects, 'qqqq')).toEqual([]);
    expect(find(effects, '', (e) => e)).not.toBe(effects);
  });

  it('finds what people call by another name', () => {
    expect(names(looks, 'filter')).toHaveLength(20);
    const vintage = ['Faded Film', 'Home Video', 'Old Photograph', 'Party Snapshot', 'Seventies'];
    expect(names(looks, 'vintage').sort()).toEqual(vintage);
    expect(names(looks, 'warm').slice(0, 3).sort()).toEqual(['Autumn', 'Candlelight', 'Golden Hour']);
    const mono = ['Bold Black & White', 'Classic Black & White', 'Old Photograph'];
    for (const query of ['black and white', 'b&w', 'b/w', 'bw', 'Black & White'])
      expect(names(looks, query).slice(0, 3).sort(), query).toEqual(mono);
    expect(names(effects, 'black and white')[0]).toBe('Black & White');
    expect(names(effects, 'brighter')).toEqual(['Brightness & Contrast', 'Exposure']);
    expect(names(effects, 'green screen')[0]).toBe('Chroma Key');
    expect(names(transitions, 'fade to black')[0]).toBe('Dip to Black');
    expect(names(titles, 'subtitle')).toEqual(['Subtitle', 'Caption']);
    // More than one of them is what is said in a film.
    expect(names(titles, 'subtitles')).toEqual(['Caption', 'Subtitle']);
    expect(names(shapes, 'circle')).toEqual(['Ellipse']);
    expect(names(generators, 'background')[0]).toBe('Solid colour');
    expect(names(fonts, 'handwriting').sort()).toEqual(['Caveat', 'Pacifico', 'Permanent Marker']);
  });

  it('finds a command by what it is for', () => {
    const all = [...later, ...palette];
    expect(names(all, 'vertical')[0]).toBe('Make the project vertical (9:16)');
    expect(names(all, 'volume')).toContain('Change the volume of the selected clips');
    expect(names(all, 'crop')[0]).toBe('Crop the selected clips');
    expect(names(all, 'slow motion')[0]).toBe('Change the speed of the selected clips');
    expect(names(all, 'filter')[0]).toBe('Browse looks');
    expect(names(all, 'resolution')).toContain('Project settings…');
    expect(names(all, 'add effect glow')[0]).toBe('Glow');
    expect(names(all, 'undo')[0]).toBe('Undo');
  });

  it('has what people really type among the first', () => {
    const all = [...later, ...palette, ...shapes, ...generators].map(bare);
    const places = {
      all,
      looks,
      effects,
      transitions,
      titles: [...titles, ...captions, ...shapes, ...generators],
      fonts,
    };
    /** How many of the first it has to be among, and what. */
    const asked: [keyof typeof places, string, number, ...string[]][] = [
      ['all', 'cut clip', 2, 'Split at playhead'],
      ['all', 'split video', 1, 'Split at playhead'],
      ['all', 'delete clip', 1, 'Delete'],
      ['all', 'remove gap', 1, 'Close gap at playhead'],
      ['all', 'hum', 1, 'Clear voice: on or off'],
      ['all', 'hiss', 1, 'Clear voice: on or off'],
      ['all', 'noise reduction', 1, 'Clear voice: on or off'],
      ['all', 'background noise', 1, 'Clear voice: on or off'],
      ['all', 'denoise', 1, 'Clear voice: on or off'],
      ['all', 'silence', 1, 'Remove pauses…'],
      ['all', 'jump cut', 1, 'Remove pauses…'],
      ['all', 'dead air', 1, 'Remove pauses…'],
      ['all', 'sync', 3, 'Line up by sound'],
      ['all', 'sync audio', 1, 'Line up by sound'],
      ['all', 'multicam', 1, 'Line up by sound'],
      ['all', 'external microphone', 1, 'Line up by sound'],
      ['all', 'clap', 1, 'Line up by sound'],
      ['all', 'clapperboard', 1, 'Line up by sound'],
      ['all', 'auto cut', 1, 'Remove pauses…'],
      ['all', 'auto captions', 1, 'Captions: paste what is said…'],
      ['all', 'auto subtitles', 1, 'Captions: paste what is said…'],
      ['all', 'transcribe', 1, 'Captions: paste what is said…'],
      ['all', 'transcript', 2, 'Captions: paste what is said…'],
      ['all', 'speech to text', 1, 'Captions: paste what is said…'],
      ['all', 'script', 2, 'Captions: paste what is said…'],
      ['all', 'captions from text', 1, 'Captions: paste what is said…'],
      ['all', 'subtitles', 5, 'Captions: paste what is said…', 'Import captions (.srt, .vtt)…'],
      ['all', 'tap along', 1, 'Tap along with the captions'],
      ['all', 'tap to time', 1, 'Tap along with the captions'],
      ['all', 'sync subtitles', 2, 'Tap along with the captions', 'Caption: it begins here'],
      ['all', 'subtitle timing', 2, 'Tap along with the captions', 'Caption: it begins here'],
      ['all', 'beat', 1, 'Mark the beats'],
      ['all', 'bpm', 1, 'Mark the beats'],
      ['all', 'beat markers', 1, 'Mark the beats'],
      ['all', 'cut to the beat', 1, 'Time the cuts to the beat: every beat'],
      ['all', 'cut to music', 1, 'Time the cuts to the beat: every 4 beats'],
      ['all', 'music video', 2, 'Time the cuts to the beat: every 4 beats'],
      [
        'all',
        'slideshow',
        2,
        'Time the cuts to the beat: every 4 beats',
        'Let the selected pictures move slowly',
      ],
      ['all', 'snap to beat', 1, 'Time the cuts to the beat: nearest beat'],
      ['all', 'trim silence', 1, 'Remove pauses…'],
      ['all', 'voice isolation', 1, 'Clear voice: on or off'],
      ['all', 'lip sync', 2, 'Move into sync', 'Slip into sync'],
      ['all', 'speed up', 1, 'Change the speed of the selected clips'],
      ['all', 'slow mo', 1, 'Change the speed of the selected clips'],
      ['all', 'slowmo', 1, 'Change the speed of the selected clips'],
      ['all', 'reverse', 1, 'Change the speed of the selected clips'],
      ['all', 'crop video', 1, 'Crop the selected clips'],
      ['all', 'vertical video', 1, 'Make the project vertical (9:16)'],
      ['all', 'stories', 1, 'Make the project vertical (9:16)'],
      ['all', '9:16', 1, 'Make the project vertical (9:16)'],
      ['all', '9 16', 1, 'Make the project vertical (9:16)'],
      ['all', 'volume', 1, 'Change the volume of the selected clips'],
      ['all', 'mute', 1, 'Change the volume of the selected clips'],
      ['all', 'louder', 4, 'Change the volume of the selected clips'],
      ['all', 'add music', 1, 'Import media…'],
      ['all', 'logo', 1, 'Import media…'],
      ['all', 'save video', 1, 'Export…'],
      ['all', 'download', 1, 'Export…'],
      ['all', 'invite friends', 1, 'Share…'],
      ['all', 'screenshot', 1, 'Export current frame as PNG'],
      ['all', 'help', 1, 'Guide'],
      ['all', 'record voice', 1, 'Record voiceover (start / stop)'],
      ['all', 'record', 2, 'Record screen, camera or sound…', 'Record voiceover (start / stop)'],
      ['all', 'screen recording', 1, 'Record screen, camera or sound…'],
      ['all', 'screencast', 1, 'Record screen, camera or sound…'],
      ['all', 'webcam', 1, 'Record screen, camera or sound…'],
      ['all', 'facecam', 1, 'Record screen, camera or sound…'],
      ['all', 'spline', 1, 'Shape the curve between two keyframes'],
      ['all', 'extract audio', 1, 'Unlink clips'],
      ['all', 'join clips', 2, 'Make compound clip', 'Link clips'],
      ['all', 'animation', 2, 'Go to next keyframe of the selection'],
      ['all', 'blur', 1, 'Gaussian Blur'],
      ['all', 'blur face', 1, 'Hide an area of the picture'],
      ['all', 'pixelate', 2, 'Hide an area of the picture', 'Pixelate'],
      ['all', 'censor', 2, 'Hide an area of the picture'],
      ['all', 'number plate', 1, 'Hide an area of the picture'],
      ['all', 'license plate', 1, 'Hide an area of the picture'],
      ['all', 'password', 1, 'Hide an area of the picture'],
      ['effects', 'blur face', 2, 'Hide an Area'],
      ['all', 'follow', 1, 'Follow something in the video'],
      ['all', 'motion tracking', 1, 'Follow something in the video'],
      ['all', 'tracker', 1, 'Follow something in the video'],
      ['all', 'attach', 1, 'Follow something in the video'],
      ['all', 'pin', 1, 'Follow something in the video'],
      ['all', 'lost track', 1, 'Check the places where following was guessed'],
      ['all', 'hide text', 1, 'Hide a place over all clips, titles too'],
      ['all', 'stabilise', 1, 'Take the shaking out of the selected videos'],
      ['all', 'stabilizer', 1, 'Take the shaking out of the selected videos'],
      ['all', 'shaky', 1, 'Take the shaking out of the selected videos'],
      ['all', 'steady', 1, 'Take the shaking out of the selected videos'],
      ['all', 'wobble', 1, 'Take the shaking out of the selected videos'],
      ['all', 'contrast', 1, 'Brightness & Contrast'],
      ['all', 'saturation', 1, 'Hue & Saturation'],
      ['all', 'too dark', 2, 'Brightness & Contrast', 'Exposure'],
      ['all', 'remove background', 1, 'Chroma Key'],
      ['all', 'add text', 1, 'Add title'],
      ['all', 'copy text style', 2, 'Paste attributes: title style only', 'Copy attributes'],
      ['all', 'karaoke', 1, 'Show the words as they are spoken'],
      ['all', 'animated captions', 1, 'Show the words as they are spoken'],
      ['all', 'word by word', 1, 'Show the words as they are spoken'],
      ['all', 'highlight words', 1, 'Show the words as they are spoken'],
      ['all', 'caption list', 1, 'Show all captions as a list'],
      ['all', 'edit subtitles', 1, 'Show all captions as a list'],
      ['all', 'split caption', 1, 'Show all captions as a list'],
      ['all', 'same font', 1, 'Paste attributes: title style only'],
      ['all', 'subtitles', 3, 'Import captions (.srt, .vtt)…', 'Export captions (.srt)'],
      ['all', 'subtitles', 5, 'Caption'],
      ['all', 'exposre', 1, 'Exposure'],
      ['all', 'make video shorter', 2, 'Ripple trim start to playhead', 'Ripple trim end to playhead'],
      ['all', 'remove part', 1, 'Split at playhead'],
      ['all', 'flip video', 1, 'Flip the selected clips'],
      ['all', 'position', 1, 'Move the selected clips in the frame'],
      [
        'all',
        'split screen',
        2,
        'Show the selected pictures side by side',
        'Show the selected pictures one above the other',
      ],
      ['all', 'side by side', 1, 'Show the selected pictures side by side'],
      ['all', 'picture in picture', 1, 'Put the selected picture small in a corner'],
      ['all', 'pip', 1, 'Put the selected picture small in a corner'],
      ['all', 'reaction video', 2, 'Put the selected picture small in a corner'],
      ['all', 'collage', 3, 'Show four pictures at once'],
      ['all', 'swap', 1, 'Let the arranged pictures change places'],
      [
        'all',
        'ken burns',
        3,
        'Let the selected pictures move slowly',
        'Slow zoom into the selected pictures',
        'Slow zoom out of the selected pictures',
      ],
      [
        'all',
        'slow zoom',
        2,
        'Slow zoom into the selected pictures',
        'Slow zoom out of the selected pictures',
      ],
      ['all', 'animate photo', 3, 'Let the selected pictures move slowly'],
      ['all', 'pan', 3, 'Let the selected pictures move slowly'],
      ['all', 'punch in', 1, 'Zoom in on a place'],
      ['all', 'zoom in', 3, 'Zoom in on a place'],
      ['all', 'zoom out', 3, 'Zoom back out'],
      ['all', 'blend mode', 1, 'Blend the selected clips with what is below'],
      ['all', 'mask', 1, 'Mask the selected clips'],
      ['all', 'change font', 1, 'Change the font, size and colour of titles'],
      ['all', 'caption style', 1, 'Change the font, size and colour of titles'],
      ['all', 'all subtitles', 1, 'Change the font, size and colour of titles'],
      ['all', 'background music', 1, 'Import media…'],
      ['all', 'fade in audio', 1, 'Change the volume of the selected clips'],
      ['all', 'loud', 2, 'Change the volume of the selected clips', 'Measure how loud the video is'],
      ['all', 'portrait mode', 2, 'Make the project vertical (9:16)'],
      ['all', 'fit to screen', 1, 'Fit the selected clips inside the frame'],
      ['all', 'filter strength', 1, 'Change the strength of the look'],
      ['all', 'same filter', 1, 'Use the look for all clips'],
      ['all', 'look for all', 1, 'Use the look for all clips'],
      ['all', 'my video is too dark', 2, 'Brightness & Contrast', 'Exposure'],
      ['all', "it's too dark", 2, 'Brightness & Contrast', 'Exposure'],
      ['all', 'sequence settings', 1, 'Project settings…'],
      ['all', 'scopes', 1, 'Colour workspace'],
      ['all', 'missing file', 1, 'Guide'],
      ['all', 'lower the music', 1, 'Lower a track while somebody speaks'],
      ['all', 'music too loud', 1, 'Lower a track while somebody speaks'],
      ['all', 'ducking', 1, 'Lower a track while somebody speaks'],
      ['all', 'sidechain', 1, 'Lower a track while somebody speaks'],
      ['all', 'lufs', 4, 'Measure how loud the video is'],
      ['all', 'limiter', 1, 'Measure how loud the video is'],
      ['all', 'mixer', 1, 'Audio workspace'],
      ['all', 'volume point', 1, 'Audio workspace'],
      ['all', 'crossfade', 1, 'Add crossfade between sounds'],
      ['all', 'j cut', 1, 'Toggle linked selection'],
      ['all', 'cozy', 4, 'Golden Hour', 'Candlelight', 'Autumn'],
      ['looks', 'warm', 3, 'Golden Hour', 'Candlelight', 'Autumn'],
      ['looks', 'cold', 3, 'Winter', 'Cool Morning', 'Moonlight'],
      ['looks', 'bright', 2, 'Bright & Airy', 'Vivid'],
      ['looks', 'vibrant', 1, 'Vivid'],
      ['looks', 'sunset', 1, 'Golden Hour'],
      ['looks', 'wedding', 2, 'Dreamy', 'Bright & Airy'],
      ['looks', 'cinematic', 4, 'Teal & Orange', 'Quiet Drama'],
      ['looks', 'old movie', 5, 'Faded Film', 'Old Photograph'],
      ['looks', 'horror', 2, 'Moonlight', 'Silver'],
      ['looks', 'sad', 2, 'Cool Morning', 'Quiet Drama'],
      ['looks', 'birthday', 1, 'Party Snapshot'],
      ['looks', '80s', 2, 'Neon Night', 'Home Video'],
      ['looks', 'sepia', 1, 'Old Photograph'],
      ['looks', 'cozy', 3, 'Golden Hour', 'Candlelight', 'Autumn'],
      ['looks', 'cooler', 3, 'Winter', 'Cool Morning', 'Moonlight'],
      ['looks', 'scary', 1, 'Moonlight'],
      ['looks', 'noir', 1, 'Bold Black & White'],
      ['effects', 'old tv', 2, 'CRT Monitor', 'Scanlines'],
      ['effects', 'blurry', 1, 'Gaussian Blur'],
      ['effects', 'bokeh', 1, 'Gaussian Blur'],
      ['effects', 'flip', 1, 'Mirror'],
      ['effects', 'censor', 1, 'Pixelate'],
      ['effects', 'rounded corners', 1, 'Round Corners'],
      ['effects', 'lens flare', 1, 'Light Leak'],
      ['effects', 'vingette', 1, 'Vignette'],
      ['transitions', 'fade', 3, 'Cross Dissolve', 'Dip to Black'],
      ['transitions', 'swipe', 4, 'Slide', 'Push'],
      ['titles', 'name', 2, 'Lower third'],
      ['titles', 'end credits', 1, 'Subtitle'],
      ['titles', 'outro', 1, 'Subtitle'],
      ['titles', 'lyrics', 1, 'Caption'],
      ['titles', 'subtitles', 4, 'From a text…', 'From a file…'],
      ['titles', 'transcript', 2, 'From a text…'],
      ['titles', 'srt', 1, 'From a file…'],
      ['titles', 'box', 1, 'Rectangle'],
      ['fonts', 'serif', 2, 'Playfair Display', 'DM Serif Display'],
      ['fonts', 'sans-serif', 3, 'Inter', 'Montserrat', 'Space Grotesk'],
      ['fonts', 'handwritten', 3, 'Caveat', 'Pacifico', 'Permanent Marker'],
    ];
    const wrong = asked.flatMap(([place, query, among, ...want]) => {
      const first = names(places[place], query).slice(0, among);
      return want.every((name) => first.includes(name)) ? [] : [`${query}: ${first.join(', ')}`];
    });
    expect(wrong).toEqual([]);
  });

  it('leads whoever names where the video goes to the shape it needs there', () => {
    const [vertical, wide] = ['Make the project vertical (9:16)', 'Make the project wide (16:9)'];
    for (const query of [
      'tiktok',
      'tik tok',
      'TikTok video',
      'reels',
      'shorts',
      'instagram',
      'youtube shorts',
    ])
      expect(names(palette, query)[0], query).toBe(vertical);
    expect(names(palette, 'youtube').slice(0, 2)).toEqual([wide, vertical]);
    expect(names(palette, 'youtube loudness')[0]).toBe('Measure how loud the video is');
    // They are looked for, and never read.
    const shown = [...palette, ...shapes, ...generators, ...fonts].map(
      (t) => `${t.name} ${t.description ?? ''}`,
    );
    expect(shown.filter((text) => /tik ?tok|reels|shorts|instagram|youtube/i.test(text))).toEqual([]);
  });

  it('takes for one word what is two, and for two what is one', () => {
    const all = [...palette, ...shapes].map(bare);
    const first = (query: string): string => names(all, query)[0];
    const speed = 'Change the speed of the selected clips';
    for (const query of ['slow motion', 'slowmotion', 'time lapse', 'timelapse', 'time-lapse'])
      expect(first(query), query).toBe(speed);
    expect(first('dropshadow')).toBe('Drop Shadow');
    expect(first('water mark')).toBe('Import media…');
    expect(first('voice over')).toBe('Record voiceover (start / stop)');
    expect(first('splitscreen')).toBe(first('split screen'));
    expect(names(looks, 'blackandwhite')).toEqual(expect.arrayContaining(['Classic Black & White']));
    // What is called that comes before what only has both words in it.
    const over = ['Voice that is moved over the rest', 'Voiceover'].map((name, i) => ({
      key: `x:${i}`,
      name,
    }));
    expect(names(over, 'voice over')).toEqual(['Voiceover', 'Voice that is moved over the rest']);
  });

  it('takes a year or a size for itself and not for a slip of the hand', () => {
    expect(names(looks, '1980s').sort()).toEqual(['Home Video', 'Neon Night']);
    expect(names(looks, '1970s')).toEqual(['Seventies']);
    expect(names(looks, '1950s')).toEqual([]);
    expect(names(palette, '1080x1920')).toEqual(['Make the project vertical (9:16)']);
    expect(names(palette, '1080x1820')).toEqual([]);
  });

  it('needs no word that nearly everything is about, and heeds it where it stands', () => {
    const items: Findable[] = [
      { key: 'x:1', name: 'Turn' },
      { key: 'x:2', name: 'Turn the clip' },
      { key: 'x:3', name: 'Another clip' },
    ];
    expect(names(items, 'turn clip')).toEqual(['Turn the clip', 'Turn']);
    expect(names(items, 'clip video')).toEqual(['Turn the clip', 'Another clip']);
    expect(names(items.slice(1), 'the clip')).toEqual(['Turn the clip', 'Another clip']);
    // Nor one for what is done with everything here.
    for (const doing of ['change', 'edit', 'apply', 'create', 'use']) {
      expect(names(looks, `${doing} a filter`), doing).toHaveLength(20);
      expect(names([...items, { key: 'x:4', name: `To ${doing}` }], doing), doing).toEqual([`To ${doing}`]);
    }
  });

  it('puts the name before the other words, and those before the description', () => {
    const items: Findable[] = [
      { key: 'x:1', name: 'Something', description: 'A soft focus' },
      { key: 'fx:gaussianBlur', name: 'Gaussian Blur' },
      { key: 'x:2', name: 'Focus Puller' },
      { key: 'x:3', name: 'Focus' },
    ];
    expect(names(items, 'focus')).toEqual(['Focus', 'Focus Puller', 'Gaussian Blur', 'Something']);
    // Of two names with the word in them, the one that says less besides.
    const volume = ['Paste: volume, pan and fades', 'Change the volume'].map((name) => ({ key: name, name }));
    expect(names(volume, 'volume')).toEqual(['Change the volume', 'Paste: volume, pan and fades']);
  });

  it('asks for every word that says something, and not for the others', () => {
    expect(names(effects, 'how do I make it sharper')).toEqual(names(effects, 'sharper'));
    expect(names(effects, 'dark corners')[0]).toBe('Vignette');
    expect(names(effects, 'dark qqqq')).toEqual([]);
    // Nothing but such words is still something somebody typed.
    expect(names([{ key: 'x:1', name: 'Go to in' }], 'to')).toEqual(['Go to in']);
  });

  it('takes either spelling and any accent', () => {
    expect(fold('Colour')).toBe('color');
    expect(fold('Déjà Vu')).toBe('deja vu');
    expect(names(effects, 'color overlay')).toEqual(names(effects, 'colour overlay'));
    expect(names(effects, 'posterize')[0]).toBe(names(effects, 'posterise')[0]);
    expect(names([{ key: 'x:1', name: 'Café' }], 'cafe')).toEqual(['Café']);
    expect(names([{ key: 'x:1', name: 'Cafe' }], 'CAFÉ')).toEqual(['Cafe']);
  });

  it('finds what is written in other letters', () => {
    const markers = ['Начало', '開始', 'αρχή'].map((name, i) => ({ key: `marker:${i}`, name }));
    for (const { name } of markers) expect(names(markers, name)).toEqual([name]);
    expect(names(markers, 'нач')).toEqual(['Начало']);
    expect(names(markers, '開')).toEqual(['開始']);
  });

  it('forgives a slip of the hand, but only where nothing was found as typed', () => {
    expect(names(looks, 'vinatge').sort()).toEqual(names(looks, 'vintage').sort());
    expect(names(titles, 'subtitels')).toEqual(names(titles, 'subtitle'));
    expect(names([...later, ...palette], 'vertcal')[0]).toBe('Make the project vertical (9:16)');
    expect(names(palette, 'colour gradng')).toEqual(names(palette, 'colour grading'));
    // The whole word before the beginning of another, and of two names the one that says less besides.
    const blade: Findable = { key: 'x:1', name: 'Blade' };
    expect(names([blade, { key: 'x:2', name: 'Black' }], 'blak')).toEqual(['Black', 'Blade']);
    expect(names(palette, 'voulme')[0]).toBe('Change the volume of the selected clips');
    // "Tile" is there: "title" is not looked for as well.
    const both: Findable[] = [
      { key: 'x:1', name: 'Title' },
      { key: 'x:2', name: 'Tile' },
    ];
    expect(names(both, 'tile')).toEqual(['Tile']);
    expect(names(both, 'tite')).toEqual(['Title', 'Tile']);
    // Short words are too easily another one, and so is a word that begins otherwise.
    expect(names(both, 'til')).toEqual(['Tile']);
    expect(names(both, 'tik')).toEqual([]);
    expect(names(both, 'bitle')).toEqual([]);
  });

  it('counts a slip as one letter left out, added, changed or swapped with the next', () => {
    for (const slip of ['vintge', 'vinntage', 'vintoge', 'vitnage'])
      expect(near(slip, 'vintage', 1), slip).toBe(true);
    expect(near('vitnge', 'vintage', 1)).toBe(false);
    expect(near('vitnge', 'vintage', 2)).toBe(true);
    expect(near('vint', 'vintage', 2)).toBe(false);
  });

  it('does not depend on who asked first', () => {
    // The palette asks without descriptions, and the library with them, for the same effects.
    expect(names(effects.map(bare), 'rounded rectangle')).toEqual([]);
    expect(names(effects, 'rounded rectangle')).toEqual(['Round Corners']);
    expect(names(effects.map(bare), 'rounded rectangle')).toEqual([]);
  });

  it('finds everything by every beginning of its name', () => {
    const all = [...looks, ...effects, ...transitions, ...titles, ...shapes, ...fonts];
    const lost: string[] = [];
    for (const { name } of all)
      for (let n = 2; n <= name.length; n++)
        if (!names(all, name.slice(0, n)).includes(name)) lost.push(`${name.slice(0, n)} (${name})`);
    expect(lost).toEqual([]);
  });
});
