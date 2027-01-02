/**
 * What people call things that have another name here. The key is the kind and the id of the thing;
 * the value is what else it is looked for by, phrases separated by commas. The name of a thing and
 * its description are searched anyway: only words that are in neither belong here.
 *
 * British and American spellings, `&` and `and`, plurals and small typing errors are the search's
 * business (see `find.ts`), not this list's. No names of films or other programs, and of the places a
 * video goes to only those that ask for a shape of their own: whoever makes one for them types just that.
 */
export const WORDS: Record<string, string> = {
  // ── looks. Every look is also found by the words of `look:*`, and by its group.
  'look:*':
    'look, looks, filter, filters, preset, colour preset, style, mood, grade, colour grade, lut, aesthetic',
  'look-group:everyday': 'natural, clean, simple',
  'look-group:warm': 'warm, warmer, orange, yellow, cosy, sunny',
  'look-group:cool': 'cool, cold, colder, blue, cooler',
  'look-group:cinema': 'cinematic, film, movie, dramatic, moody',
  'look-group:vintage': 'vintage, retro, old, old movie, nostalgic, analogue, film',
  'look-group:mono': 'black and white, b/w, monochrome, mono, greyscale, no colour, desaturated',
  'look:vivid':
    'colourful, bright colours, saturated, pop, punchy, travel, landscape, food, holiday, vacation, beach, vibrant, happy, sea, kids, vlog',
  'look:dreamy':
    'soft, soft focus, glow, haze, romantic, wedding, fairy tale, pastel, love, valentine, beauty, soft skin, smooth skin',
  'look:airy': 'light, soft light, fresh, clean, pastel, wedding, baby, beach, portrait, spring',
  'look:goldenHour': 'sunset, sunrise, summer, sun, glow, evening light, honey, beach, holiday, vacation',
  'look:candlelight': 'dark, dinner, indoor, winter evening, fire, amber, christmas',
  'look:autumn': 'fall, leaves, brown, earthy, rustic, october, coffee',
  'look:coolMorning': 'mist, fog, haze, matte, dawn, faded, calm, rainy, sad',
  'look:winter': 'snow, ice, frost, icy, bleak, pale, crisp',
  'look:moonlight': 'night, day for night, dark, evening, midnight, spooky, horror, halloween, scary',
  'look:tealOrange': 'blockbuster, action, trailer, summer, sport',
  'look:quietDrama': 'muted, documentary, serious, desaturated, series, subtle, dark, sad, thriller, crime',
  'look:silver': 'bleach bypass, gritty, war, harsh, metallic, desaturated, high contrast, horror',
  'look:neonNight':
    'cyberpunk, city, club, purple, pink, magenta, synthwave, eighties, 80s, glow, concert, party, 1980s',
  'look:fadedFilm': 'matte, washed out, grain, soft, muted',
  'look:seventies': '70s, 1970s, grandparents, yellow, slide, family album, grain',
  'look:partySnapshot':
    'disposable camera, flash, 90s, nineties, 2000s, compact camera, birthday, friends, fun, 1990s',
  'look:homeVideo': 'vhs, camcorder, tape, 80s, 90s, eighties, nineties, glitch, lo-fi, 1980s, 1990s',
  'look:classicMono': 'grey, timeless, portrait',
  'look:boldMono': 'high contrast, noir, dramatic, harsh, street',
  'look:oldPhotograph':
    'vintage, sepia, brown, antique, 1900s, ancestors, western, album, old movie, silent film',

  // ── effects
  'fx:*': 'effect, effects, fx',
  'fx:brightnessContrast': 'brighter, darker, too dark, too bright, lighten, darken, flat',
  'fx:exposure': 'brighter, darker, too dark, too bright, overexposed, underexposed, lighten, light',
  'fx:hueSaturation': 'colour intensity, more colour, less colour, change colour, desaturate, vivid',
  'fx:vibrance': 'colourful, more colour, pop, vivid, saturation, vibrant',
  'fx:temperature': 'warm, warmer, cool, cold, white balance, yellow, blue, colour cast, cooler',
  'fx:levels': 'histogram, contrast, blacks, whites, gamma',
  'fx:invert': 'negative, inverse, opposite colours, x-ray',
  'fx:tint': 'colour filter, monotone, one colour, tint, tone',
  'fx:duotone': 'two colours, gradient map, poster',
  'fx:blackWhite': 'greyscale, desaturate, no colour, noir, vintage',
  'fx:sepia': 'vintage, old photo, brown, antique, old, western',
  'fx:posterize': 'comic, cartoon, fewer colours, poster',
  'fx:threshold': 'pure black and white, silhouette, stencil, ink',
  'fx:fill': 'solid colour, cover, paint, silhouette',
  'fx:gaussianBlur': 'out of focus, soft, defocus, hide, censor blur, unsharp, blurry, bokeh',
  'fx:directionalBlur': 'motion blur, speed, movement, streak',
  'fx:radialBlur': 'speed, rush, focus, radial',
  'fx:sharpen': 'sharp, crisp, blurry, clear, detail, sharper, sharpness',
  'fx:clarity': 'punch, crisp, dehaze, structure, texture, hazy',
  'fx:tiltShift': 'miniature, toy town, model, blur edges, fake focus',
  'fx:glow': 'bloom, dreamy, halo, shine, soft light, neon',
  'fx:vignette': 'dark edges, dark corners, shade edges, spotlight, frame',
  'fx:lightLeak': 'sun flare, lens flare, flare, vintage, burn, retro, sunlight, sun rays',
  'fx:filmGrain': 'noise, texture, vintage, analogue, old film, grainy',
  'fx:chromaticAberration': 'colour fringe, lens, rainbow edges, 3d',
  'fx:rgbSplit': '3d, colour split, glitch, offset, anaglyph',
  'fx:glitch': 'broken, error, digital, distortion, hacker, corrupt, static',
  'fx:pixelate': 'censor, hide face, mosaic, blur face, 8-bit, pixel, squares, blocks',
  'fx:halftone': 'comic, newspaper, dots, print, pop art',
  'fx:edges': 'sketch, drawing, line art, cartoon, pencil, contour',
  'fx:emboss': 'relief, 3d, engraved, stamp',
  'fx:outline': 'border, frame, stroke, sticker, edge, picture in picture',
  'fx:dropShadow': 'depth, float, picture in picture',
  'fx:roundCorners': 'rounded, corner radius, picture in picture, curved edges',
  'fx:vhs': 'vintage, video tape, camcorder, 80s, 90s, home video, retro, old video, 1980s, 1990s',
  'fx:scanlines': 'tv, television, monitor, retro, screen, old tv',
  'fx:crt': 'tv, television, old tv, screen, tube, retro, vintage, arcade',
  'fx:noise': 'tv static, snow, no signal, interference, grain, white noise',
  'fx:oldFilm': 'vintage, silent film, projector, old movie, scratches, 1920s, dust, cinema, black and white',
  'fx:mirror': 'flip, reflection, symmetry, symmetric, double',
  'fx:kaleidoscope': 'psychedelic, pattern, mirror, trippy',
  'fx:lensDistortion': 'fisheye, wide angle, action camera, straighten, barrel, warp',
  'fx:wave': 'water, underwater, wobble, drunk, wavy, heat',
  'fx:swirl': 'twirl, spiral, whirl, vortex',
  'fx:bulge': 'magnify, magnifying glass, big head, funny face',
  'fx:tile': 'split screen, grid, repeat, multiply, copies, splitscreen',
  'fx:shake': 'earthquake, handheld, vibration, wobble, impact, unsteady',
  'fx:chromaKey': 'green screen, greenscreen, blue screen, remove background, background removal, cut out',
  'fx:lumaKey': 'remove black, remove white, transparent, remove background, overlay',
  'fx:letterbox': 'black bars, cinematic, cinema bars, widescreen, crop, movie, film look',

  // ── transitions
  'tr:*': 'transition, transitions',
  'tr:crossDissolve': 'fade, crossfade, cross fade, blend, soft, default, mix',
  'tr:dipToBlack': 'fade to black, fade out, fade in, fade through black, end',
  'tr:dipToWhite': 'fade to white, white flash, fade through white, wedding',
  'tr:additiveDissolve': 'bright fade, glow, light, fade',
  'tr:blurDissolve': 'blurry, defocus, soft, focus, fade',
  'tr:lumaFade': 'light, bright',
  'tr:noiseDissolve': 'sparkle, glitter, dust, particles, fade',
  'tr:wipe': 'swipe, line, sweep, curtain',
  'tr:iris': 'circle, round, hole, cartoon ending, spotlight, eye',
  'tr:clockWipe': 'time, radial, pie, countdown',
  'tr:barnDoor': 'open, curtain, split, gate',
  'tr:blinds': 'shutters, stripes, slats, jalousie',
  'tr:slide': 'swipe, move in, cover, slide in',
  'tr:push': 'swipe, shove, slide, carousel',
  'tr:whipPan': 'swish, fast, swipe, camera move, blur, smooth',
  'tr:crossZoom': 'punch, fast zoom, rush, smooth zoom',
  'tr:zoomIn': 'grow, scale, enlarge',
  'tr:spin': 'rotate, turn, twirl, rotation',
  'tr:crossWarp': 'stretch, morph, liquid, smear',
  'tr:glitchCut': 'digital, broken, error, distortion, hacker',
  'tr:pixelize': 'pixelate, mosaic, 8-bit, blocks, pixel',
  'tr:flash': 'camera, photo, white, strobe, blink, beat',
  'tr:filmBurn': 'fire, light leak, vintage, orange, retro, old film',
  'tr:ripple': 'water, wave, drop, dream',
  'tr:dreamy': 'dream, memory, flashback, soft, wobble',

  // ── titles, shapes and generators
  'title:*': 'title, titles, text',
  'shape:*': 'shape, shapes, drawing, sticker',
  'title:Title': 'text, heading, headline, big text, name, words, intro, opening, chapter',
  'title:Subtitle':
    'text, second line, small text, tagline, description, credits, end credits, date, place, outro',
  'title:Lower third': 'name tag, name, banner, interview, person, label, strap',
  'title:Caption': 'subtitle, subtitles, spoken words, speech, cc, transcript, lyrics, karaoke',
  'title:Outline': 'hollow, stroke, border text, contour',
  'title:Bold impact': 'big, news, headline, strong, meme',
  'title:Gradient': 'colourful, two colours, rainbow, colour',
  'title:Elegant serif': 'wedding, fancy, classy, italic, invitation, book, quote, poem',
  'title:Handwritten': 'handwriting, script, signature, note, pen, cursive',
  'title:Typewriter': 'typing, code, letters appear, computer, terminal, animated text',
  'shape:rect': 'box, square, bar, frame, block',
  'shape:ellipse': 'circle, round, oval, dot, ring',
  'shape:triangle': 'play button, pyramid',
  'shape:star': 'favourite, rating',
  'shape:polygon': 'pentagon, hexagon, badge',
  'shape:line': 'divider, underline, stroke, separator',
  'shape:arrow': 'pointer, point at, direction, cursor',
  'gen:solid': 'background, plain, backdrop, black, white, gradient',
  'gen:adjustment': 'effect on everything, filter on all clips, grade all, look for all clips',

  // ── commands
  'cmd:split':
    'cut, cut in two, razor, divide, slice, scissors, chop, cutting, remove a part, cut out a part',
  'cmd:cut': 'remove',
  'cmd:delete': 'remove, erase, clear, lift',
  'cmd:trim-start': 'shorten, shorter, cut the beginning, remove the beginning, cut off the start',
  'cmd:trim-end': 'shorten, shorter, cut the end, remove the end, cut off the end',
  'cmd:edit-text':
    'edit text, change text, wording, spelling, mistake in a title, text animation, animate text',
  'cmd:captions-list':
    'list of captions, caption list, subtitle list, edit captions, edit subtitles, correct captions, fix captions, caption editor, subtitle editor, split caption, join captions, merge captions, merge subtitles',
  'cmd:edit-words':
    'karaoke, word by word, one word at a time, highlight word, highlight words, highlight spoken word, highlight current word, light up words, animated captions, animated subtitles, caption animation, captions one word, word box, word colour, words with the voice, reel captions, dynamic captions',
  'cmd:edit-letters':
    'text style, text size, text colour, typeface, lettering, bold, italic, caption style, subtitle style, style captions, all captions, all subtitles',
  'cmd:ripple-delete': 'remove and close gap, delete and close, remove without gap, extract',
  'cmd:close-gap': 'remove gap, empty space, black gap, hole',
  'cmd:ripple-mode': 'close gaps automatically, what follows moves along, no gaps',
  'cmd:move-into-sync': 'out of sync, lip sync, picture and sound apart, sound too late, sound too early',
  'cmd:slip-left':
    'later in the file, move the picture inside the clip, move the content of the clip, another part of the file',
  'cmd:slip-right':
    'earlier in the file, move the picture inside the clip, move the content of the clip, another part of the file',
  'cmd:slip-left-10': 'later in the file, move the content of the clip, another part of the file',
  'cmd:slip-right-10': 'earlier in the file, move the content of the clip, another part of the file',
  'cmd:slide-left':
    'move between neighbours, move the clip between its neighbours, move without a gap, move the cuts on both sides',
  'cmd:slide-right':
    'move between neighbours, move the clip between its neighbours, move without a gap, move the cuts on both sides',
  'cmd:slide-left-10': 'move between neighbours, move the clip between its neighbours',
  'cmd:slide-right-10': 'move between neighbours, move the clip between its neighbours',
  'cmd:slip-into-sync': 'out of sync, lip sync, picture and sound apart, sound too late, sound too early',
  'cmd:tool-blade': 'razor, cut, cut tool, scissors, knife',
  'cmd:tool-slip': 'move the picture inside the clip, slide, slide a clip between its neighbours',
  'cmd:tool-hand': 'pan, scroll, move view',
  'cmd:freeze-frame': 'still, pause picture, hold, stop motion, photo',
  'cmd:voiceover': 'microphone, narration, voice, speak, sound recording, dub',
  'cmd:default-transition': 'fade, crossfade, dissolve, blend',
  'cmd:enable': 'hide, mute clip, show, turn off, deactivate',
  'cmd:unlink': 'separate audio, detach audio, extract audio, split sound from picture, remove sound',
  'cmd:link': 'join picture and sound, attach, group',
  'cmd:linked-selection': 'j cut, l cut, split edit, picture without its sound, sound without its picture',
  'cmd:snapping': 'magnet, stick, align, snap',
  'cmd:marker': 'bookmark, note, flag, chapter',
  'cmd:prev-keyframe': 'animation, animate',
  'cmd:next-keyframe': 'animation, animate',
  'cmd:edit-curve':
    'bezier, graph editor, curves, easing, ease in, ease out, smooth movement, interpolation, handles, spline, overshoot, bounce',
  'cmd:mark-in': 'start of range, set start, in point, set in point, trim start',
  'cmd:mark-out': 'end of range, set end, out point, set out point, trim end',
  'cmd:play-range': 'play selection, marked range, play range, preview range, only this part',
  'cmd:play-around': 'preview the cut, preroll, pre-roll, check the cut, watch the cut, review edit',
  'cmd:step-sound': 'scrub, scrubbing, audio scrub, audio, frame by frame, hear, hear frames',
  'cmd:source-insert':
    'three point edit, put between, put in, make room, use what is marked, ripple insert, source edit',
  'cmd:source-over':
    'three point edit, replace, replace shot, swap shot, put over, cover, b-roll, overlay, use what is marked, source edit',
  'cmd:source-free': 'add on top, b-roll, layer, overlay, picture in picture, use what is marked',
  'cmd:source-close': 'leave, exit, leave source monitor, back to the timeline, hide source, viewer',
  'cmd:crossfade': 'cross fade, fade, sound, audio, smooth, blend, constant power, transition, click, pop',
  'cmd:clear-voice':
    'noise, denoise, noise reduction, noise removal, remove noise, reduce noise, background noise, hum, buzz, mains hum, hiss, fan, air conditioner, fridge, clean audio, clean up sound, cleaner sound, clear audio, better sound, bad sound, muffled, understand, speech, isolate voice, voice isolation, enhance voice, voice enhancer',
  'cmd:pauses':
    'silence, silences, remove silence, cut silence, trim silence, silent parts, silence detection, auto cut, dead air, gaps in speech, breathing, breaths, jump cut, jump cuts, tighten, shorten talking, faster interview, podcast, talking head, strip silence',
  'cmd:line-up':
    'sync, synchronise, synch, sync audio, sync cameras, sync sound, match sound, multicam, multi camera, second camera, two cameras, external microphone, external sound, external recorder, recorder, lavalier, clapperboard, clap, slate, waveform, align, merge clips, double system, out of sync',
  'captions:*': 'captions, subtitles, titles',
  'cmd:captions-from-text':
    'captions from text, auto captions, auto subtitles, automatic subtitles, subtitles, transcript, transcribe, transcription, speech to text, script, lyrics, spoken words, cc, closed captions',
  'cmd:caption-begins': 'move caption, subtitle timing, subtitles off, sync subtitles, late, early, retime',
  'cmd:caption-check': 'subtitle, wrong caption, proofread, review captions',
  'cmd:caption-tap': 'tap to time, tap in time, subtitle timing, sync subtitles, lyrics, space bar',
  'cmd:beats':
    'beat, find the beat, beat detection, detect beats, beat markers, beat marks, beat sync, bpm, tempo, rhythm, music, song, downbeat, metronome',
  'cmd:beats-double': 'too few beats, double the beats, faster beat',
  'cmd:beats-half': 'too many beats, halve the beats, slower beat',
  'cmd:beats-other': 'offbeat, off beat, beats too early, beats too late, shift the beats, beats are wrong',
  'cmd:beats-bar': 'downbeat, first beat, one, beats are wrong',
  'cmd:beats-none': 'delete beats, clear beats, hide beats',
  'cmd:to-beat-1': 'music, rhythm, montage, fast cuts',
  'cmd:to-beat-2': 'music, rhythm, montage',
  'cmd:to-beat-4':
    'cut to music, edit to music, sync to music, match to music, on the beat, beat sync, auto beat, music video, montage, slideshow, slide show, photos to music, rhythm, bar',
  'cmd:to-beat-8': 'music, rhythm, montage, slow cuts, bars',
  'cmd:to-beat-nearest': 'music, rhythm, move cuts onto the beat, snap to beat, align to beat, quantise',
  'cmd:duck':
    'lower the music, music too loud, background music, duck, ducking, auto duck, sidechain, side chain, quieter, volume, voice, speech, talk',
  'cmd:loudness':
    'lufs, loudness, normalise, level, volume, too quiet, too loud, loud enough for youtube, mastering, limiter, sound, audio, peaks, clipping',
  'cmd:normalize-14':
    'same volume, even volume, louder, quiet, level, too quiet, sound level, normalise sound, normalise audio',
  'cmd:normalize-16': 'same volume, even volume, louder, level, voice, speech',
  'cmd:normalize-23': 'same volume, even volume, level, tv, television, radio',
  'cmd:keep-pitch': 'chipmunk, voice, high voice, sound speed, sound in slow motion',
  'cmd:ramp-none': 'remove speed ramp, constant speed, normal speed',
  'cmd:add-text': 'text, add text, titles, caption, words, write, heading, letters, name',
  'cmd:add-shape': 'box, square, bar, frame, shape',
  'cmd:add-solid': 'background, black, white, plain, backdrop',
  'cmd:add-adjustment': 'filter on all clips, effect on everything, grade all, adjust all',
  'cmd:import':
    'upload, add file, open video, photo, music, add media, load, insert video, song, sound, logo, watermark, background music',
  'cmd:import-captions': 'subtitles, subtitle file, cc',
  'cmd:export': 'save video, download, render, mp4, share video, finish, publish, produce',
  'cmd:still': 'screenshot, still, picture, thumbnail, photo, snapshot, cover image',
  'cmd:export-srt': 'subtitles, subtitle file, cc, transcript',
  'cmd:share': 'invite, friends, collaborate, together, link, send, work together',
  'cmd:save-file': 'backup, download project, keep a copy, save as',
  'cmd:open-file': 'load project, restore, backup, import project',
  'cmd:versions': 'restore, backup, go back, earlier, older, autosave',
  'cmd:project-settings':
    'resolution, size, vertical, square, aspect ratio, shape, frame rate, fps, format, background, 4k, 1080p, canvas, portrait, landscape, hdr, sequence settings, timeline settings, timeline resolution',
  'cmd:frame-vertical':
    'portrait, phone, story, reel, reels, short, shorts, tiktok, instagram, youtube shorts, tall, upright, aspect ratio, format, resolution, 9x16, 9 16, 1080x1920',
  'cmd:frame-square': 'post, aspect ratio, format, resolution, 1x1, 1 1',
  'cmd:frame-portrait': 'upright, portrait, post, feed, aspect ratio, format, resolution, 4x5, 4 5',
  'cmd:frame-wide':
    'landscape, horizontal, widescreen, youtube, aspect ratio, format, resolution, normal, 16x9, 16 9, 1920x1080',
  'cmd:fit-cover':
    'fill screen, black bars, remove bars, crop to fill, full screen, zoom to fill, background, resize, black borders',
  'cmd:fit-blur':
    'blurred background, blur background, black bars, remove bars, blurry sides, background, fill sides, resize, black borders',
  'cmd:fit-contain':
    'show all of the picture, whole picture, black bars, uncrop, original, resize, fit to screen, scale to frame size',
  'cmd:fit-all-cover': 'fill screen, black bars, remove bars, whole project, background, resize',
  'cmd:fit-all-blur':
    'blurred background, blur background, black bars, remove bars, whole project, background',
  'cmd:zoom-place':
    'punch in, zoom effect, close up, magnify, magnifying glass, enlarge, pan and zoom, crop in, push in, focus on, make a part larger, zoom in a screen recording',
  'cmd:zoom-back': 'zoom out, punch out, pull out, end the zoom, whole picture again',
  'cmd:slow-move':
    'ken burns, slide, pan, left, right, up, down, photo animation, animate photos, slideshow, camera move, still',
  'cmd:slow-in': 'ken burns, push in, move in, closer, photo animation, animate',
  'cmd:slow-out': 'ken burns, pull out, move away, photo animation, animate',
  'cmd:arrange-corner':
    'picture in picture, pip, camera in the corner, webcam in the corner, reaction, overlay, inset, talking head, gaming',
  'cmd:arrange-beside':
    'split screen, two up, duet, collage, before and after, comparison, compare, left and right',
  'cmd:arrange-above': 'split screen, top and bottom, duet, collage, stacked, reaction, rows',
  'cmd:arrange-four': 'split screen, one screen, grid, collage, quad, quarters, 2x2, multi',
  'cmd:arrange-whole': 'full screen, full frame, fill the frame, end the split screen, reset',
  'cmd:arrange-change': 'swap, switch, exchange, other way round, order',
  'cmd:edit-size': 'scale, bigger, larger, smaller, enlarge, shrink, resize',
  'cmd:edit-rotation': 'turn, tilt, straighten, level, upside down, sideways, angle',
  'cmd:edit-position': 'position, place, left, right, up, down, centre, x and y, offset',
  'cmd:edit-flip': 'mirror, mirrored, back to front, horizontally, vertically, reflect',
  'cmd:edit-blend':
    'blend mode, blending, screen, multiply, overlay, lighten, darken, add light, remove black, remove white, double exposure',
  'cmd:edit-mask':
    'cut out, shape, circle, ellipse, round picture, hide a part, show only a part, soft edge, spotlight, window, feather',
  'cmd:hide-area':
    'hide a face, blur face, blur a face, blur part of the video, pixelate, censor, number plate, licence plate, license plate, password, anonymous, black bar, cover, redact, mosaic, make unreadable',
  'cmd:follow':
    'motion tracking, track, tracker, tracking, attach, pin, stick to, follow a face, follow a person, move with, mosaic that moves',
  'cmd:follow-check': 'lost track, check tracking, look through, unsure, next',
  'cmd:steady':
    'stabilise, stabiliser, stabilisation, steady, shaky, wobble, wobbly, camera shake, handheld, hand held, gimbal, jitter, smooth, smoother',
  'cmd:hide-place':
    'cover captions, hide text, hide a logo, censor, pixelate, blur, black bar, redact, mosaic, adjustment layer',
  'cmd:edit-opacity': 'transparent, transparency, see through, fade, blend, alpha',
  'cmd:edit-crop': 'cut edges, trim edges, cut off, frame, remove border',
  'cmd:edit-speed':
    'slow motion, slow down, slower, faster, speed up, fast forward, time lapse, tempo, velocity, reverse, backwards, slowmo, slow mo, time remapping',
  'cmd:look-all': 'same look, same filter, copy look, copy filter, apply to others, whole film, every clip',
  'cmd:edit-look':
    'look strength, filter strength, filter intensity, filter opacity, weaker, stronger, less filter, subtle, too strong',
  'cmd:look-none': 'remove filter, no filter, original, reset look, undo filter',
  'cmd:open-looks': 'filter, filters, preset, colour, vintage, black and white, warm, cinematic, mood, style',
  'cmd:safe-areas': 'guides, margins, title safe, overlay, borders',
  'cmd:create-proxies': 'slow, stutter, lag, smooth playback, faster, low resolution copies, choppy',
  'cmd:toggle-proxies': 'slow, stutter, lag, smooth playback, low quality',
  'cmd:stats': 'fps, frames per second, speed, debug',
  'cmd:shortcuts': 'keys, hotkeys, keybindings, controls',
  'cmd:guide':
    'help, how to, tutorial, getting started, learn, manual, support, edit with friends, backup, join a project, missing file, relink, offline media',
  'cmd:ws-color':
    'color grading, grade, curves, wheels, colour correction, lut, scopes, waveform, vectorscope, histogram',
  'cmd:ws-audio':
    'sound, mixer, volume of tracks, track volume, volume point, volume points, automation, master, equaliser, eq, levels, mix, music volume, sound level, mute a track, solo, compressor',
  'cmd:ws-edit': 'timeline, main screen, back',
  'cmd:reveal-in-pool': 'media pool, find file, source file, original file, where is the file',
  'cmd:full-screen': 'fullscreen, large preview, watch, cinema, big picture',
  'cmd:markers-follow': 'markers follow the edits, move markers, comments move, lock markers',
  'cmd:next-panel':
    'jump to panel, go to timeline, go to library, go to inspector, go to viewer, focus, keyboard, f6, screen reader',
  'cmd:prev-panel': 'jump to panel, back to timeline, last panel, focus, keyboard, shift f6, screen reader',
  'cmd:reset-panels': 'layout, window, default, arrangement, panels back, small, large',
  'cmd:zoom-fit': 'see everything, show all, overview, zoom to fit, whole timeline',
  'cmd:paste-attrs': 'copy effects, copy look, same settings, apply to others, copy filter',
  'cmd:choose-attrs': 'copy effects, copy look, only some settings, apply to others',
  'cmd:copy-attrs': 'copy effects, copy look, copy filter, same settings, copy text style, copy font',
  'cmd:paste-text':
    'same font, same text style, copy text style, copy font, copy title style, style all titles',
  'cmd:make-compound':
    'nest, nested sequence, group, combine, precompose, pre-comp, merge, join clips, one clip',
  'cmd:take-apart': 'unnest, ungroup, break apart, decompose',
  'cmd:make-independent': 'of compound clip, own copy, separate',
  'cmd:back-to-parent': 'main timeline, parent timeline, leave compound clip',
  'cmd:edit-volume':
    'louder, loud, quieter, sound, level, mute, silent, too quiet, too loud, gain, audio, audio fade, sound fade, fade out music, music volume',
  'cmd:loop': 'repeat, again, play over and over',
  'cmd:undo': 'back, revert, mistake, take back',
  'cmd:redo': 'forward, again, repeat',
  'cmd:sample': 'demo, example, try, test video',

  'cmd:record':
    'recording, screencast, webcam, microphone, system audio, desktop audio, capture, tutorial, talking head, reaction, selfie, facecam, film myself',
  'cmd:stop-recording': 'end, finish',
  'cmd:deleted-projects':
    'bin, recycle bin, trash, wastebasket, undelete, restore project, recover, lost project, delete project',

  // ── what is made of the film besides the film
  'cmd:export-audio':
    'mp3, m4a, aac, wav, opus, sound alone, sound only, podcast, audio file, music file, save sound',
  'cmd:export-gif': 'animated, animation, meme, sticker, moving picture, loop for a chat, reaction',

  'cmd:copy-chapters':
    'youtube chapters, timestamps, time stamps, table of contents, video description, marker list',

  // ── markers: they are found by what they are called
  'marker:*': 'marker, markers, go to marker, bookmark',

  // ── fonts
  'font:Inter Variable': 'default, plain, clean, neutral, modern, sans serif',
  'font:Montserrat Variable': 'modern, geometric, round, clean, poster, sans serif',
  'font:Space Grotesk Variable': 'tech, modern, futuristic, science, sans serif',
  'font:Oswald Variable': 'narrow, condensed, tall, headline, news',
  'font:Bebas Neue': 'tall, narrow, capitals, headline, poster, condensed, film',
  'font:Anton': 'bold, heavy, thick, headline, meme, impact, condensed',
  'font:Archivo Black': 'bold, heavy, thick, headline, fat',
  'font:Playfair Display Variable': 'elegant, wedding, fancy, classic, book, magazine, italic, serif',
  'font:DM Serif Display': 'elegant, classic, book, magazine, wedding, headline',
  'font:Caveat Variable': 'handwriting, handwritten, pen, note, cursive, casual, script, calligraphy',
  'font:Pacifico':
    'handwriting, brush, surf, retro, summer, cursive, round, handwritten, script, calligraphy',
  'font:Permanent Marker': 'handwriting, pen, graffiti, thick, casual, handwritten',
  'font:JetBrains Mono Variable': 'code, computer, typewriter, terminal, monospace, monospaced',
};
