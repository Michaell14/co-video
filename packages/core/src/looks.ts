/**
 * Finished looks: a grade and up to three effects under one name, with one strength.
 *
 * A clip keeps only which look it has and how strong it is (`lookOf`): the values stand here. So a
 * look that has been released is never changed, or finished films would change with it. A better
 * version of one gets an id of its own. `looks.test.ts` holds every value to what was released.
 *
 * The values are for the picture as it is shown (the sRGB-like working encoding of the grade). They
 * were set on light, medium and dark skin, on sky, sea, night and overexposed pictures.
 *
 * In the document a look is one entry among the effects of its clip, with an id that is the same
 * for every clip:
 *
 *   { id: 'look', type: 'look', enabled: true, params: { look: 'goldenHour', amount: 1 } }
 *
 * So a clip has one look at the most, also when two people give it one at the same moment, and all
 * that is done with effects (copying, splitting, keyframes, undo, files) is done with it. It is no
 * effect to a person: the engine draws it over the grade and the effects of the clip, wherever it
 * stands among them, and the lists of effects leave it out (`isLook`).
 */
import { DEFAULT_GRADE } from './defaults';
import { fxPath } from './keyframes';
import { removeEffect } from './ops';
import type { Clip, EffectInstance, Grade, ID, Keyframe, ParamValue } from './types';

export type LookGroup = 'everyday' | 'warm' | 'cool' | 'cinema' | 'vintage' | 'mono';

export const LOOK_GROUPS: { id: LookGroup; label: string }[] = [
  { id: 'everyday', label: 'Everyday' },
  { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' },
  { id: 'cinema', label: 'Cinema' },
  { id: 'vintage', label: 'Vintage' },
  { id: 'mono', label: 'Black & white' },
];

export interface LookDef {
  /** Written into documents. Never reused for other values. */
  id: string;
  name: string;
  group: LookGroup;
  description: string;
  grade: Grade;
  /** Drawn after the grade, in this order. Every parameter is given, so that no default can change a look. */
  effects: { type: string; params: Record<string, ParamValue> }[];
}

type LookGrade = Partial<Omit<Grade, 'curves' | 'zones' | 'lutId'>> & { curves?: Partial<Grade['curves']> };

function look(
  id: string,
  name: string,
  group: LookGroup,
  description: string,
  { curves, ...grade }: LookGrade,
  effects: [type: string, params: Record<string, ParamValue>][],
): LookDef {
  return {
    id,
    name,
    group,
    description,
    grade: { ...DEFAULT_GRADE, ...grade, curves: { ...DEFAULT_GRADE.curves, ...curves } },
    effects: effects.map(([type, params]) => ({ type, params })),
  };
}

/** The looks in the order they are shown in. New ones are added to the end of their group. */
export const LOOKS: readonly LookDef[] = [
  look(
    'vivid',
    'Vivid',
    'everyday',
    'Stronger colours and a little more contrast. Skin keeps its tone.',
    {
      vibrance: 0.28,
      shadows: 0.06,
      curves: {
        m: [
          [0, 0],
          [0.22, 0.182],
          [0.5, 0.51],
          [0.78, 0.825],
          [1, 1],
        ],
      },
      hueHue: [
        [0, 0.5],
        [0.0556, 0.5],
        [0.5278, 0.5],
        [0.6111, 0.485],
        [0.7222, 0.5],
        [1, 0.5],
      ],
      hueSat: [
        [0, 0.4],
        [0.0139, 0.4],
        [0.0611, 0.34],
        [0.1111, 0.4],
        [0.1667, 0.51],
        [0.3333, 0.5],
        [0.5556, 0.52],
        [0.625, 0.48],
        [0.8333, 0.46],
        [1, 0.4],
      ],
    },
    [],
  ),
  look(
    'dreamy',
    'Dreamy',
    'everyday',
    'Soft light and pale colours, with a glow around everything bright.',
    {
      exposure: -0.05,
      shadows: 0.25,
      highlights: -0.3,
      saturation: 0.9,
      tint: 0.05,
      lift: [0.03, -0.005, 0.035, 0],
      gain: [0.02, -0.01, 0.02, 0],
      curves: {
        m: [
          [0, 0.05],
          [0.25, 0.27],
          [0.5, 0.51],
          [0.75, 0.71],
          [1, 0.835],
        ],
      },
      hueSat: [
        [0, 0.4898],
        [0.0611, 0.5],
        [0.25, 0.36],
        [0.3889, 0.38],
        [0.5833, 0.42],
        [1, 0.4898],
      ],
    },
    [['glow', { threshold: 0.38, radius: 110, intensity: 0.26 }]],
  ),
  look(
    'airy',
    'Bright & Airy',
    'everyday',
    'Light and fresh, with open shadows and gentle greens.',
    {
      exposure: 0.38,
      shadows: 0.45,
      highlights: -0.45,
      saturation: 0.88,
      temperature: 0.03,
      tint: 0.04,
      curves: {
        m: [
          [0, 0.05],
          [0.25, 0.36],
          [0.5, 0.655],
          [0.75, 0.845],
          [1, 0.965],
        ],
      },
      hueSat: [
        [0, 0.5098],
        [0.0611, 0.52],
        [0.1667, 0.42],
        [0.25, 0.33],
        [0.3889, 0.33],
        [0.5833, 0.44],
        [1, 0.5098],
      ],
      lumSat: [
        [0, 0.5],
        [0.7, 0.5],
        [1, 0.4],
      ],
    },
    [],
  ),
  look(
    'goldenHour',
    'Golden Hour',
    'warm',
    'Low evening sun, warm and a little hazy.',
    {
      exposure: -0.12,
      temperature: 0.36,
      tint: 0.1,
      shadows: 0.18,
      highlights: -0.2,
      lift: [0.03, 0, -0.01, 0],
      gain: [0.03, -0.01, -0.04, 0],
      gamma: [0.05, 0, -0.05, 0],
      curves: {
        m: [
          [0, 0.012],
          [0.25, 0.245],
          [0.5, 0.525],
          [0.75, 0.765],
          [1, 0.96],
        ],
        b: [
          [0, 0.02],
          [0.5, 0.475],
          [1, 0.88],
        ],
      },
      hueHue: [
        [0, 0.5024],
        [0.0556, 0.5],
        [0.1667, 0.47],
        [0.2778, 0.44],
        [0.4722, 0.51],
        [0.5833, 0.52],
        [1, 0.5024],
      ],
      hueSat: [
        [0, 0.4047],
        [0.0611, 0.42],
        [0.1528, 0.44],
        [0.2778, 0.46],
        [0.4722, 0.3],
        [0.5833, 0.3],
        [1, 0.4047],
      ],
    },
    [
      ['glow', { threshold: 0.55, radius: 100, intensity: 0.22 }],
      ['vignette', { amount: 0.22, size: 0.5, softness: 0.7, roundness: 0.5, color: '#2a1200' }],
    ],
  ),
  look(
    'candlelight',
    'Candlelight',
    'warm',
    'Dark and amber, with the edges falling into shadow.',
    {
      exposure: -0.4,
      temperature: 0.55,
      tint: 0.16,
      highlights: -0.15,
      saturation: 0.92,
      lift: [0.025, 0, -0.02, -0.01],
      gain: [0.03, -0.015, -0.05, 0],
      curves: {
        m: [
          [0, 0],
          [0.25, 0.195],
          [0.5, 0.455],
          [0.75, 0.735],
          [1, 0.94],
        ],
        b: [
          [0, 0],
          [0.5, 0.42],
          [1, 0.8],
        ],
      },
      hueHue: [
        [0, 0.504],
        [0.0611, 0.5],
        [0.1667, 0.47],
        [0.3333, 0.47],
        [0.4722, 0.52],
        [0.5972, 0.53],
        [1, 0.504],
      ],
      hueSat: [
        [0, 0.3884],
        [0.0611, 0.42],
        [0.1528, 0.46],
        [0.3333, 0.3],
        [0.4722, 0.18],
        [0.5972, 0.18],
        [1, 0.3884],
      ],
    },
    [
      ['glow', { threshold: 0.55, radius: 80, intensity: 0.2 }],
      ['vignette', { amount: 0.55, size: 0.3, softness: 0.75, roundness: 0.5, color: '#120500' }],
    ],
  ),
  look(
    'autumn',
    'Autumn',
    'warm',
    'Brown shadows, ochre instead of green, and hardly any blue.',
    {
      temperature: 0.1,
      saturation: 0.86,
      lift: [0.025, 0.005, -0.033, 0],
      gamma: [0.025, 0.001, -0.038, 0],
      curves: {
        m: [
          [0, 0.015],
          [0.25, 0.22],
          [0.5, 0.49],
          [0.75, 0.765],
          [1, 0.975],
        ],
      },
      hueHue: [
        [0, 0.4976],
        [0.0556, 0.5],
        [0.1667, 0.46],
        [0.2639, 0.36],
        [0.3889, 0.33],
        [0.5, 0.5],
        [0.5972, 0.48],
        [1, 0.4976],
      ],
      hueSat: [
        [0, 0.4543],
        [0.0694, 0.48],
        [0.2778, 0.5],
        [0.4167, 0.36],
        [0.5, 0.16],
        [0.5833, 0.17],
        [0.75, 0.3],
        [1, 0.4543],
      ],
    },
    [['vignette', { amount: 0.18, size: 0.5, softness: 0.7, roundness: 0.5, color: '#1a0a00' }]],
  ),
  look(
    'coolMorning',
    'Cool Morning',
    'cool',
    'Pale and still, like first light under cloud.',
    {
      temperature: -0.5,
      tint: -0.04,
      shadows: 0.25,
      highlights: -0.15,
      saturation: 0.72,
      gamma: [-0.05, 0.02, 0.06, 0],
      curves: {
        m: [
          [0, 0.1],
          [0.25, 0.32],
          [0.5, 0.555],
          [0.75, 0.775],
          [1, 0.95],
        ],
        b: [
          [0, 0.03],
          [0.5, 0.52],
          [1, 1],
        ],
      },
      hueSat: [
        [0, 0.5816],
        [0.0611, 0.6],
        [0.1667, 0.36],
        [0.3333, 0.4],
        [0.5972, 0.46],
        [1, 0.5816],
      ],
    },
    [['glow', { threshold: 0.7, radius: 70, intensity: 0.06 }]],
  ),
  look(
    'winter',
    'Winter',
    'cool',
    'Clear and cold, with few colours and bright whites.',
    {
      temperature: -0.42,
      tint: 0.02,
      exposure: 0.12,
      saturation: 0.55,
      gamma: [-0.03, 0, 0.05, 0],
      curves: {
        m: [
          [0, 0],
          [0.25, 0.215],
          [0.5, 0.53],
          [0.75, 0.815],
          [1, 0.99],
        ],
        b: [
          [0, 0.05],
          [0.5, 0.545],
          [1, 1],
        ],
      },
      hueSat: [
        [0, 0.5934],
        [0.0611, 0.6],
        [0.1667, 0.36],
        [0.3333, 0.32],
        [0.5972, 0.55],
        [1, 0.5934],
      ],
    },
    [],
  ),
  look(
    'moonlight',
    'Moonlight',
    'cool',
    'Makes a picture taken by day look like night.',
    {
      exposure: -1.05,
      temperature: -0.5,
      tint: 0.03,
      saturation: 0.55,
      curves: {
        m: [
          [0, 0],
          [0.25, 0.2],
          [0.5, 0.45],
          [0.75, 0.68],
          [1, 0.84],
        ],
        b: [
          [0, 0.05],
          [0.5, 0.585],
          [1, 1],
        ],
      },
    },
    [['vignette', { amount: 0.35, size: 0.4, softness: 0.7, roundness: 0.5, color: '#00030d' }]],
  ),
  look(
    'tealOrange',
    'Teal & Orange',
    'cinema',
    'Blue-green shadows and skies behind warm skin.',
    {
      lift: [-0.05, 0.008, 0.045, -0.005],
      gain: [0.04, 0.005, -0.045, 0],
      highlights: -0.12,
      saturation: 0.94,
      curves: {
        m: [
          [0, 0],
          [0.25, 0.215],
          [0.5, 0.495],
          [0.75, 0.78],
          [1, 0.98],
        ],
      },
      hueHue: [
        [0, 0.5037],
        [0.0556, 0.505],
        [0.1667, 0.47],
        [0.3333, 0.58],
        [0.5556, 0.47],
        [0.6667, 0.42],
        [0.8333, 0.5],
        [1, 0.5037],
      ],
      hueSat: [
        [0, 0.4293],
        [0.0611, 0.44],
        [0.1667, 0.4],
        [0.3056, 0.32],
        [0.5278, 0.52],
        [0.6667, 0.42],
        [0.8333, 0.4],
        [1, 0.4293],
      ],
    },
    [],
  ),
  look(
    'quietDrama',
    'Quiet Drama',
    'cinema',
    'Muted colours and deep shadows, for serious scenes.',
    {
      exposure: -0.18,
      saturation: 0.6,
      lift: [-0.015, 0.005, 0.01, 0],
      gamma: [0.015, 0.015, -0.025, 0],
      curves: {
        m: [
          [0, 0.02],
          [0.2, 0.155],
          [0.5, 0.465],
          [0.78, 0.775],
          [1, 0.94],
        ],
      },
    },
    [
      ['vignette', { amount: 0.28, size: 0.42, softness: 0.7, roundness: 0.5, color: '#000000' }],
      ['filmGrain', { amount: 0.08, size: 1.5, colored: false }],
    ],
  ),
  look(
    'silver',
    'Silver',
    'cinema',
    'Hardly any colour and a lot of contrast, hard and metallic.',
    {
      exposure: -0.12,
      saturation: 0.3,
      temperature: 0.06,
      curves: {
        m: [
          [0, 0],
          [0.22, 0.165],
          [0.5, 0.49],
          [0.75, 0.83],
          [1, 0.985],
        ],
      },
      hueSat: [
        [0, 0.5607],
        [0.0611, 0.58],
        [0.1667, 0.45],
        [0.5556, 0.42],
        [1, 0.5607],
      ],
    },
    [['filmGrain', { amount: 0.14, size: 1.5, colored: false }]],
  ),
  look(
    'neonNight',
    'Neon Night',
    'cinema',
    'Blue and magenta with glowing lights, for the city at night.',
    {
      exposure: -0.45,
      highlights: -0.2,
      shadows: 0.1,
      lift: [0, -0.02, 0.07, 0],
      gamma: [0.03, -0.05, 0.08, 0],
      saturation: 1.1,
      curves: {
        m: [
          [0, 0.01],
          [0.25, 0.225],
          [0.5, 0.49],
          [0.75, 0.735],
          [1, 0.92],
        ],
      },
      hueHue: [
        [0, 0.4968],
        [0.0611, 0.495],
        [0.1667, 0.46],
        [0.5, 0.51],
        [0.6111, 0.525],
        [0.8889, 0.5],
        [1, 0.4968],
      ],
      hueSat: [
        [0, 0.4497],
        [0.0611, 0.4],
        [0.1667, 0.4],
        [0.3333, 0.35],
        [0.5556, 0.52],
        [0.8889, 0.54],
        [1, 0.4497],
      ],
    },
    [
      ['glow', { threshold: 0.42, radius: 70, intensity: 0.32 }],
      ['vignette', { amount: 0.2, size: 0.5, softness: 0.6, roundness: 0.5, color: '#05001a' }],
    ],
  ),
  look(
    'fadedFilm',
    'Faded Film',
    'vintage',
    'Soft blacks, gentle colours and fine grain.',
    {
      saturation: 0.74,
      temperature: 0.04,
      curves: {
        m: [
          [0, 0.09],
          [0.25, 0.27],
          [0.5, 0.51],
          [0.75, 0.745],
          [1, 0.93],
        ],
        b: [
          [0, 0.02],
          [0.5, 0.49],
          [1, 0.95],
        ],
        g: [
          [0, 0.015],
          [0.5, 0.505],
          [1, 0.985],
        ],
      },
    },
    [['filmGrain', { amount: 0.13, size: 1.5, colored: false }]],
  ),
  look(
    'seventies',
    'Seventies',
    'vintage',
    'Yellowed and warm, like a slide from an old family box.',
    {
      temperature: 0.2,
      tint: -0.02,
      saturation: 0.8,
      curves: {
        m: [
          [0, 0.06],
          [0.25, 0.24],
          [0.5, 0.5],
          [0.75, 0.765],
          [1, 0.945],
        ],
        r: [
          [0, 0.03],
          [0.5, 0.535],
          [1, 1],
        ],
        b: [
          [0, 0.09],
          [0.5, 0.445],
          [1, 0.82],
        ],
      },
      hueHue: [
        [0, 0.4941],
        [0.0556, 0.5],
        [0.2778, 0.45],
        [0.5833, 0.45],
        [1, 0.4941],
      ],
    },
    [
      ['vignette', { amount: 0.25, size: 0.45, softness: 0.7, roundness: 0.5, color: '#2b1500' }],
      ['filmGrain', { amount: 0.16, size: 1.8, colored: false }],
    ],
  ),
  look(
    'partySnapshot',
    'Party Snapshot',
    'vintage',
    'Bright and punchy, like a small camera with a flash.',
    {
      exposure: 0.12,
      saturation: 1,
      curves: {
        m: [
          [0, 0.03],
          [0.22, 0.18],
          [0.5, 0.54],
          [0.75, 0.825],
          [1, 0.975],
        ],
        r: [
          [0, 0],
          [0.35, 0.3],
          [1, 1],
        ],
        g: [
          [0, 0.03],
          [0.5, 0.51],
          [1, 0.985],
        ],
        b: [
          [0, 0.08],
          [0.5, 0.5],
          [1, 0.9],
        ],
      },
      hueSat: [
        [0, 0.4479],
        [0.0611, 0.44],
        [0.1667, 0.48],
        [0.3333, 0.48],
        [0.5972, 0.5],
        [1, 0.4479],
      ],
    },
    [
      ['vignette', { amount: 0.3, size: 0.5, softness: 0.6, roundness: 0.5, color: '#0a0a14' }],
      ['filmGrain', { amount: 0.1, size: 1.5, colored: false }],
    ],
  ),
  look(
    'homeVideo',
    'Home Video',
    'vintage',
    'Tape lines and soft colours, like an old camcorder.',
    {
      saturation: 1.05,
      temperature: -0.18,
      tint: -0.06,
      curves: {
        m: [
          [0, 0.075],
          [0.25, 0.26],
          [0.5, 0.53],
          [0.75, 0.79],
          [1, 0.96],
        ],
      },
      hueSat: [
        [0, 0.474],
        [0.0611, 0.47],
        [0.3333, 0.44],
        [0.5972, 0.5],
        [1, 0.474],
      ],
    },
    [['vhs', { amount: 0.25 }]],
  ),
  look(
    'classicMono',
    'Classic Black & White',
    'mono',
    'Black and white with a full range of greys.',
    {
      temperature: 0.18,
      saturation: 0,
      curves: {
        m: [
          [0, 0.01],
          [0.25, 0.225],
          [0.5, 0.52],
          [0.75, 0.795],
          [1, 0.985],
        ],
      },
    },
    [['filmGrain', { amount: 0.08, size: 1.5, colored: false }]],
  ),
  look(
    'boldMono',
    'Bold Black & White',
    'mono',
    'Black and white with deep blacks and bright whites.',
    {
      temperature: 0.45,
      saturation: 0,
      curves: {
        m: [
          [0, 0],
          [0.25, 0.15],
          [0.5, 0.5],
          [0.72, 0.86],
          [1, 1],
        ],
      },
    },
    [
      ['vignette', { amount: 0.25, size: 0.45, softness: 0.6, roundness: 0.5, color: '#000000' }],
      ['filmGrain', { amount: 0.18, size: 1.5, colored: false }],
    ],
  ),
  look(
    'oldPhotograph',
    'Old Photograph',
    'mono',
    'Brown tones on cream paper, for a picture from long ago.',
    {
      temperature: 0.1,
      saturation: 0,
      curves: {
        m: [
          [0, 0.05],
          [0.25, 0.24],
          [0.5, 0.5],
          [0.75, 0.76],
          [1, 0.96],
        ],
      },
    },
    [
      ['duotone', { shadow: '#1f1611', highlight: '#f3e4cd', amount: 1 }],
      ['vignette', { amount: 0.3, size: 0.5, softness: 0.6, roundness: 0.5, color: '#1c0f04' }],
      ['filmGrain', { amount: 0.14, size: 1.8, colored: false }],
    ],
  ),
];

/** The look of this id, or undefined for one that this build does not know. */
export const getLook = (id: unknown): LookDef | undefined => LOOKS.find((l) => l.id === id);

/** The id of the entry a clip keeps its look in, and the type of that entry. */
export const LOOK_ID: ID = 'look';
const LOOK_TYPE = 'look';

/** Where the keyframes of the strength of a look are kept. The look itself cannot be animated. */
export const LOOK_AMOUNT_PATH = fxPath(LOOK_ID, 'amount');

/** Whether an entry of `clip.effects` is the look of its clip, and none of the effects to list. */
export const isLook = (inst: EffectInstance): boolean => inst.id === LOOK_ID && inst.type === LOOK_TYPE;

/** The look of a clip, if it has one, switched on or off. */
export const lookOf = (clip: Clip): EffectInstance | undefined => clip.effects.find(isLook);

/** The effects of a clip without its look, in their order: what a list of effects shows and counts. */
export const effectsOf = (clip: Clip): EffectInstance[] => clip.effects.filter((e) => !isLook(e));

/**
 * The strength a look is stored with, from 0 to 1, whatever a file says. Keyframes are laid over it
 * by whoever draws.
 */
export function lookStrength(inst: EffectInstance): number {
  const a = inst.params.amount;
  return typeof a === 'number' && Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1;
}

/** The keyframes of `clip` but for those of the strength of a look, or null when it has none of these. */
function withoutAmount(clip: Clip): Record<string, Keyframe[]> | null {
  if (!Object.hasOwn(clip.keyframes, LOOK_AMOUNT_PATH)) return null;
  const { [LOOK_AMOUNT_PATH]: _, ...rest } = clip.keyframes;
  return rest;
}

/**
 * The patch that gives `clip` the look `id`, or takes its look away with null. It is empty when the
 * clip is that way already, so that nothing has to be written for it.
 *
 * Another look keeps the strength of the one before it, with its keyframes, and is switched on. A
 * strength of 0 becomes 1 again, unless it is animated: a look somebody has just chosen is seen.
 */
export function withLook(clip: Clip, id: string | null): Partial<Clip> {
  const has = lookOf(clip);
  if (id === null) return has ? removeEffect(clip, LOOK_ID) : {};
  if (!has) {
    const added: EffectInstance = {
      id: LOOK_ID,
      type: LOOK_TYPE,
      enabled: true,
      params: { look: id, amount: 1 },
    };
    // Keyframes without a look are what is left where one person took the look off while another
    // animated its strength. The id is always the same, so they would take hold of the new one.
    const keyframes = withoutAmount(clip);
    return {
      effects: [...clip.effects.filter((e) => e.id !== LOOK_ID), added],
      ...(keyframes && { keyframes }),
    };
  }
  const unseen = lookStrength(has) === 0 && !clip.keyframes[LOOK_AMOUNT_PATH]?.length;
  if (has.enabled && has.params.look === id && !unseen) return {};
  const params = { ...has.params, look: id, ...(unseen && { amount: 1 }) };
  return { effects: clip.effects.map((e) => (e === has ? { ...e, enabled: true, params } : e)) };
}

/**
 * The patch that gives `clip` the look of another clip, `from`, as strong as it is there. Keyframes
 * are not taken along, and those the clip has on the strength go: they belong to the length of a
 * clip, and would decide what is seen. Empty when there is nothing to change.
 */
export function withLookOf(clip: Clip, from: Clip): Partial<Clip> {
  const look = lookOf(from);
  if (!look) return withLook(clip, null);
  const like: EffectInstance = {
    id: LOOK_ID,
    type: LOOK_TYPE,
    enabled: true,
    params: { look: look.params.look, amount: lookStrength(look) || 1 },
  };
  const has = lookOf(clip);
  const keyframes = withoutAmount(clip);
  const same =
    has?.enabled && has.params.look === like.params.look && has.params.amount === like.params.amount;
  if (same && !keyframes) return {};
  return {
    ...(!same && {
      effects: has
        ? clip.effects.map((e) => (e === has ? like : e))
        : [...clip.effects.filter((e) => e.id !== LOOK_ID), like],
    }),
    ...(keyframes && { keyframes }),
  };
}
