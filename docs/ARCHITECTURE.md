# Architecture

This document explains how Tandem is put together and — more usefully — why. It is meant to be
read top to bottom once; after that the section headings should be enough to find things.

```
                          ┌────────────────────────── browser tab ───────────────────────────┐
                          │                                                                  │
   files ──► OPFS ──► MediaLibrary ──► decode cursors ──┐                                    │
                          │            (WebCodecs)      ▼                                    │
                          │                        Compositor ──► canvas (preview)           │
   Yjs doc ◄─► ProjectStore ──► Project ──► resolveFrame ─┘  (WebGL2, RGBA16F)               │
      ▲                   │      snapshot      (pure)     └──► VideoEncoder ──► muxer ──► file│
      │                   │         │                                                        │
      │                   │         └──► AudioGraph (Web Audio / OfflineAudioContext)        │
      │                   └──────────────────────────────────────────────────────────────────┘
      │  y-protocols over WebSocket
      ▼
   collaboration server ──► snapshot + append-only log on disk, media files, versions
```

## 1. The project model (`packages/core`)

A project is plain JSON: settings, assets, tracks, clips, markers, and the compound clips, each
with tracks and clips of its own (see “Compound clips” below). Three rules shape it.

**Timeline positions are integer frames; source offsets are seconds.** Integer frames make cuts
exact and comparisons trivial. Source media has its own timebase, so a clip stores `sourceIn` in
seconds and either one `speed` or a `ramp` (see “Speed ramps” below). `changeFrameRate` re-times
every clip of the project when the frame rate changes, those inside compound clips too.

**Spatial values are resolution independent.** Positions are fractions of the frame, text sizes
are fractions of the frame height, blur radii are "pixels at 1080p". The compositor multiplies by
the actual render size. This is what lets one project preview at quarter resolution, export at 8K
and switch aspect ratio without touching a clip.

**The model is flat.** Clips live in one map keyed by id and carry a `trackId`. Transitions are
fields on the incoming clip (`transIn` / `transOut`), not separate objects that reference two
clips. What a clip does point at, its track or the compound clip it shows, can be gone after a
concurrent delete. Nothing tries to prevent that: whoever reads the document decides what such a
clip is, by the same rule for everyone.

### Edits are operations

Every mutation is a list of atomic `Edit`s (`addClip`, `updateClip`, `removeClip`, …). Functions in
`ops.ts` are pure: they read a `Project` snapshot and return edits. The same list can be

- committed to the store → one undo step, one network update;
- applied to a snapshot with `applyEdits` → a drag preview, without touching the document;
- asserted on in a unit test, with no browser and no CRDT.

Overwrite semantics, ripple, roll, slip, slide, split, paste, speed changes, speed ramps and frame-rate
conforming are all implemented once, here, and covered by `packages/core/test`. The operations on
compound clips are in `compound.ts`, and return edits like the others.

**A link holds what belongs together.** Whatever cuts clips in two (a split, an overwrite, an insert)
cuts the clips linked to them by the same rule, `linksAfterCuts` in `ops.ts`: each piece stays with
the partner it shares the most frames with, and a piece that is left without one is linked to
nothing. So the two halves of a shot are two pairs, also when picture and sound were cut at
different frames.

**An insert cuts only what is in its way.** `insertedInto` in `ops.ts` says it for everything that
makes room (`openGap`): a drop between two clips, `F9`, a paste insert, a copy, a move, a freeze frame.
Whoever asks names the tracks something is laid down on (`onto`). A clip that lies across the frame is
cut when it is on one of those, or when it is linked to a clip that is cut or moves on. Any other
stays as it is, neither cut nor moved: music, a title, an overlay with its own sound. What begins at
the frame or behind it moves on, on every unlocked track. It began behind the clips that stayed, so
it can only get further away from them. Without a track being named, `insertTrack` takes the one the
film is on, and the sound of a picture goes where there is room for it, so it cuts nothing.
A song that was cut into pieces counts as one there (`piecesAcross`): they touch, and each goes on in
the file where the one before it ends. `S` with nothing selected cuts every track, so without that a
shot put in at the same cut would tear a hole into the music. Two songs with a crossfade between them
count as one as well: somebody had the one go over into the other. Where they only touch, the second is
another thing that begins there, and moves on. A title or a still in pieces that look the same is
treated alike, and a ripple that makes a shot longer goes by the same rule. Music that
begins with the film stays too when something is put before the first shot (`playsOnOver`): it is the
music of the whole film, and would otherwise come in only after what is new. It has to be heard on past
the first shot and be a file of sound alone; a noise as short as the shot moves on with it.

**Ripples are sync-locked.** A ripple takes time out of the sequence, or puts it in, and every
unlocked track follows — not only the one being edited — so picture, sound and titles further down
keep lining up. Two things never happen: an overlap, and a linked pair drifting apart. A track with
no room to follow stays exactly as it is, and so does one that would carry half a linked pair away
from a half that cannot move. When the half that has to move sits on the track being edited there
is no way to keep the pair together, and the ripple is refused: `RippleResult.refused` says why, in
words meant for the person editing ("Unlock A1 to ripple: a linked clip on it has to move too.").

**What stands at a frame follows a ripple.** Markers and review comments are pinned to frames
without being clips. Every ripple the editor plans also says what it did to time, as spans taken
out or put in, and `rippleFollower` (`apps/editor/src/state/edits.ts`) makes one rule for both out
of the project before the ripple, its edits and those spans: a thing on a shot goes where the shot
goes (the clip under it on the lowest picture track that has one, else on the first sound track),
and a thing on empty time, or in time the edit removed, moves with the time and lands on the cut.
`withMarkers` (`state/follow.ts`) adds the marker edits to the ripple's own and marks the list as a
ripple's; `commitEdits`, which `commit` goes through, commits a marked list and has the comments
moved. One switch, `markersFollow`, turns both off. A list that is copied or spread loses the mark,
so a ripple is committed as `commit(withMarkers(p, ripple))`, with anything else for the same step
passed as its third argument. Markers and comments are the main timeline's. A ripple inside a
compound clip moves time there and none outside, so nothing follows it.

The volume points of an audio track (`Track.volumeKeys`) follow too, by a rule of their own
(`trackKeyEdits`, `state/trackKeys.ts`), whatever the switch says and inside compound clips as well,
because they belong to the sound they lie over. A point goes with the clip of its own track, also
where that is put in between others, past the points of those, and in a pause with time. One in time
that was taken out is dropped, and so is one of a pause that would land on a clip that did not go
with time, or beyond it, and one of a pause into which a clip is put. A clip that kept its length is as loud as it
was all along, whether it moved or stayed: where the line would be another, because it ran across the
place where time went or came, it gets a point on each side of that place. Inside an eased way that
makes two eased ways of one, and only its ends are what they were. The points are the one thing in the
document that is kept in seconds of the timeline and not in frames, so a change of the frame rate does
not touch them.

### Moves and arrangements

A zoom to a place, a slow move over a still and several clips on one screen are ordinary keyframes and
places, planned in `moves.ts` and committed like any other edit. There is no field that says a clip has
one: `movesOf` reads the moves off the keyframes, and what somebody changes by hand is no exception.

- A move begins at the playhead and holds until the next one begins. What is before it stays as it
  is, and a move that is taken over in the middle is left at the speed it had (`cutEasing`).
- The place a zoom goes to is clamped so that no edge of the picture comes into the film
  (`placeWithin`), for every shape of picture, rotated, flipped, cropped and with any anchor.
- Nothing is refused for being unsharp. `enlarged` says how far the pixels of a file are enlarged, and
  above `SOFT` the editor can say so.
- `arrange` puts clips in a corner, side by side, one above the other or in four, on the tracks that
  takes. Clips that are not seen together start together. A crop that somebody made is kept.
- A slow move of a picture that fills a place beside others (`placeFilled`) goes on behind that place: it is
  planned as in a film no larger than the place, and its crop has keyframes that hold the edges where they
  are (`holdingPlace`). `standStill` takes those off with the move.
- What is chosen in the section “Arrange & Move” is read off the clips as well: `arrangementOf` compares
  how each lies with where `arrange` would put it, and `slowMoveAmong` tells a slow move by its two linear
  keyframes. So it is right after an undo, after somebody else's work, and for what was set by hand.

In the editor `state/zooms.ts` is what a screen calls for these, `state/hiding.ts` for hidden areas and
`state/spokenWords.ts` for words as they are spoken. Each call makes one step of the project as it is by
then and answers with what is to be said: what was done, what was left and why, or why nothing was.

### Masks that move

The place, the size and the turn of a mask can have keyframes, under the paths `mask:x`, `mask:y`,
`mask:w`, `mask:h` and `mask:rotation` beside those of the clip. `maskAt` works the mask out for a
frame, and `resolveFrame` hands it to the compositor with the layer, which never reads `clip.mask`.
Taking a mask off takes its keyframes too (`withoutMask`).

A mask is drawn round something in the picture, so it stays on that. Where other keyframes go by the
timeline, those of a mask go by the picture: they turn round when the clip is played backwards, and
move along when another stretch of the file is put under it (`onPicture` in `ops.ts`).

### Speed ramps

Two fields of a clip carry speed that varies and what sound does at another speed. `ramp` is null
(the clip plays at its one `speed`) or a list of two to 32 points `{ m, v }` in ascending order of
`m`: at second `m` of the clip's media, the axis `sourceIn` is on, the speed is `v`, between 0.1
and 10. `keepPitch` is `true` (sound keeps its pitch at another speed), `false`, or null, which
means never set and plays as `false`. `speed` stays on a clip that is on a ramp, as the speed it
returns to.

**Points stand on the media and the ease runs in time.** Between two points the speed eases from the
one to the other, as a smoothstep of the time that has passed since the first, and beyond the
outermost points it holds. An ease from speed `a` to speed `b` over `L` seconds of media takes
`2L / (a + b)` seconds: the media over the mean of the two speeds. A ramp has no steps: an ease
begins at the speed of its first point and ends at that of its second, and two points are a
millisecond of media apart or more, so no ease takes no time.

**Stream time.** Played along its ramp, the media is a clock of its own: stream time is the time at
which it reaches a given second. `rampTable` (`ramp.ts`) lays a ramp out once for each array (the
stream time of each point and the time each ease takes), and three maps read it: `streamToMedia`,
`mediaToStream` and `streamSpeed`. They use additions, subtractions, multiplications, divisions and
comparisons only, in one fixed order, so every engine and every collaborator computes the same
number from the same ramp. `mediaToStream` inside an ease is found by Newton's method held between
two bounds, so nothing asks it once a frame or once a sample: the stream time of a clip's in point
is kept for each clip object (`streamIn`).

A clip is a window on that stream: it opens where the stream reaches `sourceIn` and is `duration`
frames long. `query.ts` has what everything else reads. `mediaAt(clip, u, p)` is the second of media
`u` frames after the in point, forwards through the media whichever way the clip plays and for any
real `u`: beyond the clip the ramp carries on, which is what a trim outwards and a transition handle
show. `frameOfMedia` is the way back, `sourceSpan` the stretch a clip covers, and `sourceTimeAt`,
which the frame resolver asks, mirrors a clip that plays backwards. `timeMap(clip)` hands the clock
itself (`media`, `stream`, `speed`) to the mixer, which plays a clip sample by sample. A clip at one
speed has the clock of that speed, so both kinds are read alike.

**Window edits move the in point by the map and never write the ramp.** The points belong to the
media, not to the clip. A trim, a split, a roll and a ripple go through `retime`, which on a ramp
moves the in point to `mediaAt(clip, delta)` when the head moves (the tail, for a clip that plays
backwards); `slipClips` moves it along the stream, and `handles` counts on the same clock. A change
of frame rate counts frames and touches neither the in point nor the ramp. `start`, `duration` and
`sourceIn` change and `ramp` does not, so every frame that is kept shows what it showed, and the
pieces of a split go on playing the one ramp.

**A limit is that of all clips together.** `slipRange` and `slideRange` say how far clips can be
slipped or slid, and the drags and the keys stop there. `slipClips` would stop each clip by itself,
and a picture whose sound has less of the file left would go out of step with it. In a slide the clips
move and their neighbours give way: the cuts beside them are the ones that a roll moves, one on each
side, so a neighbour keeps at least one frame and shows only what its file has.

**A change of speed keeps the media and changes the length.** `setSpeed` and `setRamp` work out how
long the stretch a clip plays takes on its new clock, to the frame, and move its keyframes to the
frames that now show what theirs showed (`remapKeyframes` along a ramp; from one speed to another
their times are scaled, `scaleKeyframes`, as they always were). No start moves, and a clip that
grows stops at the next one, unless `setRamp` is passed `free`, which whoever asks how long a clip
is with nothing in its way does. Linked clips are the one exception. A ramp is set on a whole link
group, whichever of its clips is named, and it is the ramp of the group's lead: of the clips the
change names, the first that is not sound, or else the first. The editor names the first clip of the
group that is not sound (`rampLead`). A clip that was in step with the lead (playing the same way,
sharing frames of the timeline, as far apart in their media at both ends of what they share:
`inStep` in `query.ts`, which the store's undo asks as well) is a follower. It keeps the stretch of
media it played, goes on the lead's ramp moved by that distance (`shiftRamp`), and is placed where
the lead's new stream reaches the second it began on, so the two show the same media on every frame
they share: the second of sound that led into a J cut is the same second, however long it now takes.
A follower's head is cut where the clip before it on its track is in the way, and it begins on the
first frame its file has media for. It is never moved out of step to fit; only where its neighbours
leave it no room at all is one frame of it left. A member that is not in step is retimed by itself.
`setSpeed` on a clip that is on a ramp takes its whole group to that one speed by the same routine
(`retimeGroup`), and so it does with the clips of a J cut when all of them are named (`isJCut`): set by
itself each would keep its start, and the sound would go on beside the lips. On any other clip it runs
the lines it always ran, for that clip alone.
Sound whose speed or ramp changes gets `keepPitch: true` unless the field has been set.

**Rounding.** A length or a frame worked out along a ramp is rounded half up with a millionth to
spare (`roundHalfUp`): the shapes put lengths exactly on a half frame for ordinary clips, and a
picture and its sound, worked out one after the other, must fall the same way. Points are written
with places to the microsecond and speeds to the thousandth (`tidyRamp`), so two people who apply
the same shape write the same bytes, and a follower's distance from its lead is taken to the
microsecond.

A length worked out from a length that was rounded is off by a little more each time. So the core can
be told what stretch of media a clip holds (`Stretches`, for `setSpeed` and `setRamp`), and the editor
remembers it from one change to the next (`state/stretches.ts`): by clip, for as long as the clip runs
exactly as a change has left it. A trim, another frame rate or an edit by somebody else voids it by
that comparison alone, and a clip that the next one has cut short has nothing kept. It is not in the
document: whoever does not have it goes by what the clip plays.

**There is no migration.** Both fields are null by default, and a field at its default is not
written with a new clip, so a clip made before the fields existed has neither key, and a missing key
reads as null. The schema number did not change for them. An old project renders as it did because a
clip without a ramp that does not keep its pitch takes the code path it took before:
`sourcePerFrame`, `sourceTimeAt`, `retime`, `slipClips` and `handles` ask for `clip.ramp` first and
otherwise run the expressions they had, and the mixer and the timeline's drawing do the same. Tests
hold copies of the old expressions and compare (`packages/core/test/query.test.ts`,
`ramp-ops.test.ts`, `apps/editor/test/lane-times.test.ts`), and `e2e/engine-ramp.spec.ts` mixes such
clips with the two fields and without them, as a project made before has them, and holds the two
mixes to a difference of 0.

### Compound clips

A compound clip is a clip that shows a timeline of the project instead of a file. The code calls
such a timeline a sequence. `sequences` holds all of them by id, the main timeline (`MAIN`) among
them, and a clip names the one it shows in `seqId`. Its picture is a clip of type `video` and its
sound one of type `audio`, linked as the two halves of a file are, so that a trim, a split, a fade
or an effect is the operation it is on any clip. Using a compound clip twice is having two clips
with one `seqId`.

**A `Project` is always seen from one sequence.** `p.seq` says which, and `p.tracks`, `p.clips` and
`p.markers` are that sequence's. So what was written for one timeline, the operations, the frame
resolver, the drawing of the lanes, works inside a compound clip and does not know that it does.
`viewOf(p, seq)` is the same project seen from another sequence, made of that sequence's own
objects, so what is cached by identity holds in every view. What means the whole project goes
through `everySequence`, and what means the main timeline whichever one is open (an export, a file)
through `rootOf`. Much code changes a copy by hand (`{ ...p, clips }`), and such a copy still
carries the old `sequences`: for the sequence a project shows, the records at its top are the ones
that count, and `sequences.ts` is where that rule is kept.

**Making one is a change of track.** `makeCompound` moves the clips to tracks of a new sequence.
Each keeps its id, its frame and all it has, except that a transition across the edge can go to the
compound clip, and the compound clip begins at the same frame of the sequence as on the timeline.
What someone else changes of such a clip at the same moment therefore survives, unless it is the
track. The sound goes back on the track it came from when that was one track with nothing else
there; the track then goes on shaping it. Otherwise the tracks inside take the settings of the ones
outside, and the sound goes where nothing is done to it a second time: on the first plain, unlocked
track with room, and on a new one at the bottom only when there is none. `takeApart` goes the other
way with copies, because the sequence may be shown elsewhere and stays as it is. What is seen or
heard otherwise afterwards is worked out with the edits and said as notes: a fade that was cut, a
blend mode that now acts on what lies below, a solo that no longer has the same clips under it. The
ids of the copies are worked out from those of the compound clip and of what is copied
(`derivedId`), so two people who take one apart at the same moment make one set of clips and not
two. A transition with a random pattern is seeded by the id of its clip (`seedOf`), so on a copy it
has another pattern.

**Which frame it shows.** `sourceIn` counts seconds of the sequence, and `innerFrameAt` gives the
frame that is reached at the second the clip is at, so a piece of a cut compound clip shows what
the whole one showed there. At normal speed this is counted in whole frames, because a change of
frame rate rounds the clip and what is inside it each by themselves. A clip keeps its length when
the sequence gets longer or shorter. How far it can be trimmed out is worked out when it is asked
for (`mediaExtent`), so an edit inside writes nothing outside.

**Loops and depth are refused, and also read as if they had not been.** `nestRefusal` keeps a
person from placing a compound clip inside itself, or more than `MAX_NEST` (4) deep. But two people
can each make one half of a loop at the same moment, or one can place what the other deletes. So
whatever reads a compound clip asks `instanceState`, which goes by the document and by the way
taken to the clip: one that is `missing`, a `loop` or too `deep` draws nothing and is silent, the
same for everyone, and every walk through the sequences ends.

### Frame resolution

`resolveFrame(project, frame)` turns "the project at frame N" into an ordered list of layers with
every animated value already evaluated: which clip is on each track, whether a transition window is
active (and its eased progress), each clip's source time, transform and text-animation modifiers.
The compositor never looks at tracks, keyframes or transition windows — it draws what it is given.
That boundary is why the renderer is deterministic and why frame logic is unit-testable.

Two-sided transitions are centred on the cut and use _handles_ (media beyond the clip's in / out
points). When a clip has no handle left the source time clamps, which holds the last frame. A
compound clip has no handles: beyond its own frames it holds the first or the last of them.

The layer of a compound clip's picture carries the frame of its sequence (`inner`), resolved by the
same function. A clip inside can be in the picture twice at once, at two frames of its own, so its
id does not say which picture is meant. Each layer has a `key` that does: the ids of the compound
clips gone through, then the clip's own.

A compound clip is resolved again for every way that leads to it, and that multiplies: a hundred
clips can be put together into a frame of millions of layers. So compound clips may add 2,000 layers
to a frame at most (`FRAME_LIMIT`; the clips of the timeline itself are not counted). One there is
no room left for draws nothing, and the frame says that it is `partial`. The count goes in an order
that hangs on the document alone, so everyone is short of the same layers, and an export too.

## 2. Collaboration

### The document

`ProjectStore` binds a Yjs document to the immutable snapshot. Each asset, track and clip is its
own `Y.Map` of flat fields, so merging is last-writer-wins **per field**: one person can move a
clip while another changes its opacity and both edits survive.

Inside a grade, a title, a mask, a shape, an equaliser, a compressor, a list of effects or the
keyframes of a clip it is last-writer-wins **per setting**. The value of such a field is stored
whole when it is new, and a setting that is changed after that is written under a key of its own
beside it, in the same flat map: `grade.exposure`, `text.stroke.width`, `kf.opacity`,
`fx.<id>.params.radius` (`packages/core/src/settings.ts` has the list and the rules). An own key
always has a dot in it and no field has. They are keys of the one map and not maps inside it because
undo goes by map and key.

- Reading lays the own keys over the whole value (`composed`), and nothing after that knows of them.
  Operations and panels go on passing whole objects, and `patchNested` writes what differs from what
  the document holds. So a panel has to change the value the project has now: one put together from
  what was drawn last sets back what somebody else has changed since (`withParts`, `patchClips` and
  `patchTrack` in the editor's `state/props.ts`).
- What is one control is one value: a curve, a wheel, the words of a title, the keyframes of one
  property. A transition is whole as well, since what its settings mean hangs on its type.
- A title, a mask and a shape are there while their whole value is, and settings without one count
  for nothing: nobody is left with a mask that was never made. A grade, an equaliser and a
  compressor are there as soon as one setting is, so two people can begin one at the same moment. The
  settings nobody has touched are then read from the defaults, whose values therefore must not change.
- Every effect has a place in the order, a number. One that is moved gets the middle between its new
  neighbours, and no other is written.
- Copies, new clips, restored versions and project files are written whole. Nothing is ever folded
  back together or written for being opened.

A project without compound clips is stored exactly as it was before there were any: `tracks` and
`markers` are the main timeline's. Two more maps hold the rest. `sequences` has the name of each
compound clip, and `seqTracks` the tracks inside, each with the sequence it is in. The clips of
every timeline are in the one map `clips`, and a clip is in the sequence of its track. The first
compound clip raises the layout number, `meta.schema`, from 1 to 3, and undoing it does not lower it
again: a build from before would take the clips inside for clips that have lost their track (see
“Editors of different builds” below). The first setting with a key of its own raises it to 3 as well,
because a build from before would not show it, nor copy it with its clip. Layout 4 is for what a
build that reads 3 would show or play as something else, such as a clip on a blurred copy of itself
(`fit: 'blur'`), where that build shows black bars and copies the clip that way. Layout 5 is the same
for builds that read 4: they leave a mask that moves where it was made, and drop the effect that hides
an area, so what somebody has hidden would be seen. They also show a title whole whose words come as
they are spoken, and leave the times of its words behind at a cut, and play a clip with Clear voice with
all of its noise.

Which layout a value takes is worked out in one place, `layoutOf` in `packages/core/src/schema.ts`,
from a small table: whatever is new and would be misread gets an entry there. The store asks it for
everything it writes, a patch, a pasted clip, the settings of the project, what an undo puts back,
an opened file or a version, and says the number that is needed and no higher one. So an edit that
takes 3 says 3, and whoever has a build that reads 3 stays in the project. By the same rule a store
that reads a number above its own `SCHEMA_VERSION` shows what it can and writes nothing, no undo and
no tidying up either (`ProjectStore.newer`).

A project file says what it is in one word, `tandem-project`. An older build goes by that word
alone, and would open a file with compound clips, show them empty and not say why. Such a file
therefore says `tandem-project-2`, which that build refuses. A project without compound clips is
written as the text it always was. A file also says its layout in a number, which every build since
then goes by: 1, 2 with compound clips, and from 4 on that of the document (`fileSchema`). A setting
with a key of its own does not raise it, since a file holds every value whole. A file that says 4 is
one that an older build would open with something missing or shown as something else, and save like
that. That build turns it away instead, with the sentence it has for a file made by a newer version.

A `ramp` is one whole value, and more hangs on it than on most: a clip's length and in point were
worked out from it. It is written like any other field all the same. `setRamp` puts `ramp`,
`duration`, `sourceIn` and, for a clip placed by the one it is linked to, `start` into its edits
whether they change or not, for whoever plans around them. The store writes the ramp, the speed and
the length together whenever the ramp or the speed changes (`newClock`), and of the other fields those
that differ from what the document holds. So unless a ramp places the clip anew, as it does sound that
starts before or after its picture, where the clip starts and where its media begins stay the word of
whoever moved or trimmed it last, and theirs to take back. When two people set a ramp or a speed on
one clip at the same moment, one of the two stands whole for everyone, on the picture and its linked
sound alike. Only a sound that starts before or after its picture can be left where the other's ramp
put it, out of step: its start is a value of its own. Against a trim of the head made at the same
moment the ramp stands, on the media it was set on, and so do the trim's start and in point; the
length is from one of the two. Picture and sound that start together and are trimmed together stay in
step. A sound that starts before or after its picture is placed anew by the ramp edit, its start is
then from one of the two, and that pair can be out of step. Setting the ramp a clip already
has writes nothing and makes no undo step. `keepPitch` is written once, by the change of speed or of
ramp that finds nothing decided; later changes find it on and write nothing, so a switch made by
hand at the same moment as someone else's change of speed stands.

The store rebuilds only the entities a transaction touched and keeps every other object
referentially identical, so React can skip unchanged clips and the engine can cache by identity.

**Nothing is taken on trust.** The server relays updates without judging them, so whatever is read
from the document is conformed against the default shape, field by field and all the way down:
keyframe lists, effect stacks, grades and their curves, titles, shapes, markers and folders are read
item by item; enumerations are checked against their lists; colours are hex or they are the
default, because a colour ends up in a style attribute; an asset poster is an inline image or
nothing; settings are clamped to what the engine can work with (a real frame rate, a size a texture
can have). A speed ramp is read as two to 32 points in order of place, a millisecond of media apart
or more, with speeds from 10 % to 1000 % and places within a million seconds, or as none
(`conformRamp`); a title, a still and a freeze have none; and the in point of a clip on a ramp, or
of sound that keeps its pitch, is held within a million seconds, where its clock is a finite
number. An entity of a type this version does not know is left out. A value that is already
well-formed is handed back as it is, which is what keeps identities stable. A malformed or hostile
update can neither crash a peer's renderer nor make their browser fetch anything. Project files go
through the same readers.

**Clips can outlive their track.** Someone undoes "add track" after a collaborator dropped a clip
on it, or deletes a track while a clip is on its way there, or deletes a compound clip while
someone works inside it. Such a clip stays in the document and is left out of the snapshot: nothing
renders it, snaps to it or counts it towards the length of the sequence, and it is back the moment
its track is (an undo, a redo). `ProjectStore.hiddenClips()` lists them. A frame-rate change
re-times them with everything else, in the same transaction and undo step, so one that returns
later is where it was in real time.

**Clips can land on each other.** No edit leaves two clips on the same frames of a track, but two
people can each put one there at the same moment, and both edits arrive.
`ProjectStore.resolveOverlaps` moves one of the two to a free track, outside the undo history. It is
moved by exactly one session, or two would each add a track for it: one of those that last wrote
where the clip is, and of these the one with the greatest client id, which every session works out
alike. The editor's session calls it when changes from others have stopped coming in for 400 ms,
and after each sync, never on the first update: a collaborator's undo arrives as several, and the
first of them is not yet the project they mean. It passes the client ids of everyone presence
shows with a role that edits, so a clip does not wait for a session that has left. With nobody
there who may move it, the clip stays, marked in the timeline, until someone does. The inside of
each compound clip is gone through like the main timeline, whether anyone has it open or not.

### Undo

`Y.UndoManager` tracks only the local origin, so undo reverts _your_ edits and leaves everyone
else's alone. Continuous gestures (dragging a slider) commit with `merge: true` and collapse into
one step; `beginGesture()` starts the next.

What is written bit by bit while the person goes on working, as an import is whose files come in one
after the other, is committed `into` a step of its own (`openStep()`). That step has its place among
the others where it was opened, however late the first file comes. So none of the others becomes part
of it, a slider that is held meanwhile stays one step, and what has been undone can still be made
again. With `last` it is the last step from then on: for edits that go by what the project is by now,
such as the clips of files that were dropped on the timeline. If somebody has built on the step since,
by putting one of its files on the timeline for one, those edits are a step of their own, so that no
file is taken back before a clip of it. Once it has been taken back nothing more is written into it,
and whoever still has something for it asks `takenBack` and stops.

`ProjectStore.undo()` and `redo()` take back, or make again, one of your steps per call, and say
what came of it (`StepOutcome`). There is one history for all timelines of the project, whichever
is open. Between your step and its undo other people have been editing, and the store decides what
the step still means:

- A value the step replaced is put back, also when a collaborator wrote the same field at the same
  instant and lost the merge. Left to Yjs, undoing such a step deletes the field.
- A step of which nothing is left, because someone else has since replaced or removed every value
  it wrote, is dropped: the call goes on to the step before it, and `StepOutcome.dropped` counts
  what was passed over so that the editor can say so.
- The settings that had keys of their own go when what they are settings of is removed or written
  anew: a grade that is reset, a mask that is made again, an effect of another type. Undoing that
  brings them back only while what the step wrote still stands. Once someone else has put another
  mask there, they would lie over theirs (`replacedSince`). What was set under such a key since and
  taken back again is nobody's any more and is not in the way (`takenBackSince`).
- A marker or a folder that someone else deleted stays deleted. Undoing your earlier change to it
  does not bring it back; that is theirs to undo.
- A clip that returns onto frames another clip has taken since moves to a free track of its kind,
  or to a new one, within the same step. `gaveWay` names it and the track it would have been on, and the
  editor says where it is now. A sound goes by the fader and the points of the track it is on, so where
  they differ from those of the other one the notice says what that makes of it. A person working alone
  always gets back exactly the state before the step.
- Undoing the making of a compound clip gives the timeline its clips back, also those that someone
  has since moved to another track inside (`bringHome`). What others have added inside has never
  been anywhere else, so it waits without a track, and their clips of the compound clip show
  nothing, until the step is made again.
- A move or a trim made before someone else's change of ramp is taken back field by field like any
  other: the start and the in point return, and the length stays the one the ramp has given the clip
  since. One case needs more. A change of ramp places sound that starts before or after its picture
  where the picture's media now reaches it, and that is then the last word on where the sound
  starts, so the undo or redo of a move of both made before it would move the picture alone. The
  store takes the sound along by as many frames, within the same step (`keepInStep`): a clip on a
  ramp that was in step with the linked clip the step has just moved, that the step had placed as
  well, and that the undo manager left alone. It is done only where the undo manager moved the
  picture and changed nothing else of it: not for a step that is also re-timed to another frame
  rate, not where the move also changed the track, not once the clips are off the ramp again, not
  where the undo manager has itself put the sound's start back (a second move, both undone), and not
  for a trim of the head; after each of these such a sound can be out of step with its picture. A
  sound that would have to begin before the timeline does stays where it is.
- How a clip runs is one value: its ramp, speed, direction, in point and length (`RUN`). A step that
  gives a clip another ramp, speed or direction notes how it leaves the clip to run (`noteRun`). It is
  taken back, or made again, only while the clip runs like that; otherwise `overtaken` passes the
  whole step over, also where it changed other clips as well. The same press then does not go on to a
  step that takes one of its clips away, or a part that was cut off it (`takesAway`). It goes by what
  the clip reads as. So a change that somebody has made and taken back again is not in the way,
  whoever's values stand there now. Nor is it for a step that has only moved or trimmed a clip, once
  the clip is again where and as long as the step left it (`isAsLeft`). That holds for a clip that
  somebody else has deleted and brought back as well, which is a new entry in the document. A gesture
  under which somebody else gives the clip another clock goes on in a step of its own.
- Every edit that gives a clip another ramp or another speed writes the ramp, the speed and the length,
  also those of the three that stay as they are (`newClock`), and so does the undo of one
  (`wholeClocks`). Of two made at the same moment one then stands whole. That holds for a drag of a
  point of the ramp too: a speed that somebody else sets at that moment is lost under it. The start
  and the in point are left out, so that a move or a trim of the head made at that moment is kept.
  With the trim the length can then belong to the other. `packages/core/test/clock-together.test.ts`
  has two people change the speed of one clip at random and holds how often that may be.

Undo and redo put values back as they were written, and a frame number names a moment only at the
frame rate it was written at. Every step is therefore stamped with the rate it was recorded at, and
the store looks at each undo and redo once it is done:

- If the rate is no longer the one on the stamp (a collaborator changed it in between), what the
  step put back is re-timed to the present rate. A deleted track returns with its clips where they
  were in real time; so does a deleted marker, or a fade that was taken off a clip.
- If the step is itself a change of rate, what it did not put back is re-timed with it: the clip
  someone else added or moved in the meantime. Values that are the same at both rates are left
  alone, so undoing a change of rate on your own returns every number exactly.
- A compound clip that is re-timed in either of these ways, and that kept to its contents before,
  still does (`heldToContents`), as after the change of rate itself: its own frames and those of the
  clips inside are rounded each by themselves and can come out a frame or two apart. One that nobody
  has touched since is left with the numbers it had, and one whose length or whose place in its
  sequence somebody else has set since keeps what they set (`onlyRetimed`).

The re-timing becomes part of the step it follows: the opposite step takes it back, and an earlier
step that removes a value finds the re-timed one in its place. A gesture that is still going when
the rate changes under it carries on in a step of its own, because a step holds the values of one
rate.

A change of rate writes the start and the duration of every clip, changed or not, so that of two
changes of rate made at the same moment one decides where every clip is. (Fades, keyframes and
transition lengths are written only where they change, and can still mix. Each setting is re-timed
under the key it stands under, also a value that another lies over: `nestedAtRate`.) That also puts
someone else's change of rate on top of every move and trim you made before it. Those steps stay
yours to undo: the store recognises its own value re-timed, and what the undo puts back is re-timed
in turn. This reaches across one change of rate. After two in a row by other people, or after
someone deliberately moved or trimmed the same clip again, the step has nothing left to take back
and is dropped like any other.

What nothing re-times is an edit made at the old rate while its author was offline: it merges with
the frame numbers it was written with.

### Presence

Awareness state carries each user's name, colour, role, playhead, selection, cursor and — while
they are dragging — the previewed positions of the clips in flight, so collaborators see a ghost of
the move before it is committed. Updates are coalesced to about twelve a second. It also says which
compound clip they have open (`seq`, absent on the main timeline). A frame or a place in the
picture means something on one timeline only, so playheads, cursors and ghosts are drawn for people
on the same one.

Two more fields carry what the document does not say. Neither needs anything of the server, and a
client from before them neither says nor reads them.

- `uploads` is the media somebody is sending, by asset, with the part of each that has arrived.
  `session/outgoing.ts` says it, from ahead of the import itself on, so that a new file is at no
  moment offline on the screens of others, and through an upload that broke off for up to fifteen
  seconds. `session/arriving.ts` makes one answer of it for everything that shows a file.
- `news` are the last few things somebody did that others are to be told of (`session/news.ts`): a
  version restored, a file put in the project's place, clips moved to a free track, clips taken
  away. Each has an id and is told once; what was there when somebody joined is not told to them.

Who took a clip away is in no change, because a deletion in Yjs carries no author. So whoever
removes, nests or takes apart says `took` with the ids **before** the change: `state/takenAway.ts`
does it after the transaction and ahead of the update, and presence goes out on the same socket. On
the other side the same file watches what a person holds, has selected or is typing in. A gesture
registers what it holds with `lettingGo` and is told to end. When the news has not come within
`NAME_WAIT_MS` the notice says “Somebody”. What goes within a quarter of a second of what went before
it is one notice with it.

Somebody who was not connected while a version was restored misses that news, and the undo of a
restored version tells none. `state/replaced.ts` sees it by the change: only `replaceAll` writes
every setting and every track anew in one transaction. It says who, by the client that wrote the
settings, and somebody who made something offline can save the project as they had it.

`session/departed.ts` remembers who has gone for fifteen seconds: their face stays in the top bar
and whoever follows them waits.

Presence is announced by whoever is in the room and passed on to everyone, so it is never trusted.
Everything that draws a collaborator reads the room through `session/presence.ts`, which makes a
fully typed state out of whatever arrived, field by field, the way the stores read the documents;
an entry without a usable identity is nobody. The lists a state carries are cut on both sides (a
hundred selected clips, fifty in a drag, a hundred people). A client also ignores what the room
says about its own id and announces itself again if someone else spoke for it. The one thing in an
entry that can be relied on is `role`, which the server writes from the link the connection came
with.

The server meters presence and passes over an update that comes too soon after the last, with a
notice to its sender. The state it passed over may be the one a gesture ended on, so the session
announces its state once more a second after such a notice.

A person says their colour in their presence and is drawn in it by everybody, so all screens agree without
asking each other. Each client looks after its own (`Session.takeColor`, `colorAmong` in the core): whoever
came first by `since` keeps theirs, and whoever comes to somebody with a colour like their own takes one
that is free. What they have chosen for themselves stays in the browser for the next project.

### Comments

Comments live in a second document so that a **commenter** can write there while the project
document stays read-only for them. Role enforcement is on the server: document updates from a
connection that may not write are dropped before they reach the room.

A comment is stored once, as it was posted. Replies and later changes to its text or its resolved
state get keys of their own in two more maps, `commentReplies` and `commentFields`, instead of
rewriting the comment. Two people replying at once, or one resolving a thread while the other
answers it, both keep what they did. The frame a comment was moved to, by a ripple, its undo or a
change of frame rate, is an entry `[commentId, frame]` in a list, `commentFrames`: a move appends
the entries of all its comments as one struct and deletes the ones they replace, so the document
does not grow with every edit that moves time, and of several entries for one comment the last
stands. What a commenter writes is conformed like the project document.

Deleting a comment removes it from all of these maps, and `ReviewStore.remove` returns what it
removed. `ReviewStore.putBack` writes that again under the same ids, as whole entries, so undoing
the deletion needs no field in the document that marks a comment as deleted. What is being written
is kept per project in the tab's session storage (`features/collab/drafts.ts`).

**Comments follow ripple edits.** A comment's frame is a value in the review document, so the
project document cannot carry it along in the edit's own transaction. `CommentMover`
(`packages/core/src/follow.ts`) does it for whoever makes the edit: it commits the edit and then
writes the frames of the comments it moves, in one transaction of the review document
(`ReviewStore.move`). Nobody else's client moves anything on seeing the edit arrive, so everyone
ends with the same frames. Only frames are written: author, text, replies and the resolved state
are untouched, also when someone changes them at the same moment. Two people who ripple at the same
moment each write a frame for a comment, and one of the two stands for everyone. Which one is
settled in the review document, apart from which of their clip positions stand in the project
document, so such a comment can end up beside its shot.

The moves are kept on the undo step of the edit (`tandem.comments` in the step's meta:
`[before, after]` for each comment, and the frame rate they count at). When the store has taken the
step back, each comment that still stands where the step left it returns to where the step found
it, and the redo moves it again. What happened in between is treated as the store treats the values
of a clip: a comment deleted since stays deleted, one that someone else's edit moved since stays
where that put it (the clip under it did not go back either), one made since is not touched, a step
that was dropped moves nothing, and after someone else's change of frame rate the noted frames are
read at the present rate. A commit that joins the step before it adds to that step's note.

The speed slider and the points of a speed ramp commit at every move of the pointer and plan each
step from where the drag began. To the planner a change of timing is one thing (`Retime` in
`state/timing.ts`): one speed, or a ramp for each clip it names, and the ripple, the clip that is
cut short, the room made for it and the gesture are worked out the same way for both. A ramp is set
on whole groups of linked clips, so a gesture that sets one keeps the timing and the start of every
clip of those groups from the moment it begins, and a step that asks for the ramps it found puts
each of them back to the letter. Under ripple editing such an edit names its gesture
(`FollowOptions.gesture`, a `GestureStep`), and the mover keeps the frame each comment had when the
gesture began with the gesture, not with an undo step, because a gesture is not always recorded as
one step. A comment that somebody makes or moves while the drag is under way has no frame from where
the drag began. The mover notes the frame it was put at and the step it came after, and asks each
later step where it takes a frame of that step's timeline (`GestureStep.since`). `speedEdits`
answers by planning that step again from the change it made, which the gesture keeps
(`SpeedGesture.last`): a clip does not say what was asked of it once the next clip has cut it short.
So such a comment stays on the shot it was put on, and comes back when time that was taken out from
under it is put back. The drag is not started anew for it: that would plan the clips again from the
middle of the drag, round their lengths a second time and lose the fades the drag had shortened. Its
first step is written at once and later ones when the drag rests for `GESTURE_REST_MS`, or sooner
when its undo or another edit needs the comments in place. A comment that somebody moves or deletes
in the meantime keeps what they did.

Without ripple editing a clip that a change of speed or of ramp makes longer stops at the next one.
`speedCutShort`, and `speedGestureCutShort` for a gesture that has ended, list the clips a change
left shorter than they play (`CutShort`), and the “Make room” that is then offered goes through
`roomEdits`. Each such clip gets the length it has with nothing in its way, by moving what follows
on every track that can follow (`makeRoomEdits`). One case needs more than room at an end: a linked
sound whose first word now falls where the next clip on its track stands was left as one frame
beside its place, and room behind its picture would leave it there, out of step. The cut-short
clips of that group then carry the change itself and how it found and left them (`CutShort.again`),
and `roomEdits` puts the group back as the change found it and makes the change again with the
ripple it has under ripple editing, as long as the clips are still as the change left them and that
ripple is not refused. `Room.from` is the project the result is a ripple of, so markers and
comments follow as they do under the ripple itself.

**The marked range follows too, for whoever marked it.** In and out points are a person's own, like
the playhead, and are in no document (`packages/core/src/marks.ts`). Either end can be missing and is
then that of the timeline as it is by now (`closedRange`). When an edit of one's own ripples,
`commitEdits` hands the marks of the open timeline to `MarkKeeper` with the rule of that ripple
(`rangeFollower` in `state/edits.ts`), and the note of what it did is kept in the meta of the undo
step (`tandem.marks`), as the mover does it for comments. Taking the step back puts the marks back
only while they stand where the step left them: marked anew since, they stay. A ripple somebody else
makes does not move them. The rule goes by the pictures. Each end stays with the clip it stands on,
and the last frame in the range decides for the out point, because the frame behind it can belong to
another clip. An end over empty time, or under nothing but a title, keeps its distance to the nearest
shot of the lowest track in the range and never reaches over one that was not in it.

They are remembered on the device by project, with the marks of the files in the source monitor
(`state/marks.ts` is what is stored, `state/keepMarks.ts` what puts it back and writes it). What is
remembered goes back once the project and the player are there, unless something has been marked by
then. The export takes a range by itself only when both ends were marked in this visit
(`markedInThisVisit`), because marks from last week would otherwise send part of a film.

### The server (`apps/server`)

Plain `node:http` and `ws`. Rooms hold a `Y.Doc` and awareness per (project, document). State is
persisted as a snapshot plus an append-only log, both with checksums, compacted when the log grows;
a torn final record after a crash is detected and discarded, and damage anywhere else in the log
costs only the records it is in (the damaged log is kept beside the new one). Access is by
HMAC-signed capability tokens (`owner`, `editor`, `commenter`, `viewer`) carried in share links; the
editor takes the token out of the address bar once the server has judged it (see "Access" below).

Media is uploaded with a small resumable protocol (`Upload-Offset` / `Upload-Length`) and served
with HTTP range support. That one feature does a lot of work: a collaborator can start playing a
clip seconds after joining, because the demuxer reads just the bytes it needs, while the full file
downloads into their browser's private file system in the background. When it lands, the decoders
switch to the local copy. Copies leave some of the browser's room to the person's own projects, and
those of a project on somebody else's computer get a part of it (`session/roomHere.ts`): what does
not fit is played from where it is.

An upload is over when the server says that the asset is complete (`Upload-Complete: 1`), not when
its last byte has been sent, and only that answer makes the editor flag the asset as uploaded. A
server that holds every byte of a file it could not complete (its disk was full, it was stopped at
that moment) completes it on a request that adds nothing, which is what the uploader then sends
(`MediaStore.upload`, run against the real server in `apps/editor/test/upload.test.ts`).

The server protects itself with budgets rather than quotas. Open sockets are capped per client
address and per room (`429` / `503` before the handshake), and a full room makes way for whoever
outranks someone in it (viewer < commenter < editor < owner; close code `1013`). A document may
reach a configured size and one Yjs struct per 16 bytes of it, all loaded documents together a
share of the heap; an update over that is refused before it is applied (close code `1009`), and a
stored document over twice the limit is not loaded (`507`). A connection publishes one presence
entry, metered in size and rate, and one copy of the document at a time is on its way to a client.
What has arrived of messages that are not complete yet shares one budget (`incoming.ts`), and uploads
and named versions leave a part of the disk alone (`space.ts`), so that documents can always be saved.
Project creation is limited per address and hour (`MAX_CREATES_PER_HOUR`).
[`apps/server/README.md`](../apps/server/README.md) has the numbers and the security model.

**Who it is.** An address says little about a server that runs on somebody's own computer: a tunnel
gives it another one after each start, and the old one may lead to somebody else then. So a server
has a key pair that it keeps for good (`identity.ts`), and is known by 22 characters made from the
public half, its id. `POST /api/identity` has it sign the address the client dialled together with a
word the client made up. It signs only for addresses it knows to be its own, so a server in the
middle that passes the question on gets nothing it can use. `checkIdentity` in
`packages/core/src/protocol.ts` is the client's half, and "A server for each project" in section 4
says what the editor makes of it.

**Sharing from a computer.** The share command (`src/share`) is this server with a few things around
it: it lets projects be stored only with a key, listens on the computer itself alone, gets a web
address from a tunnel and watches over it (`keeper.ts`), and opens the editor with a link that hands
over the key. The address is announced once the server with the right id has answered there; one of
the person's own (`--url`) stands after a minute even if it cannot be reached from the inside. In a
clone (`pnpm share`) the server serves the editor too. The one file the free site offers has the
address of the hosted editor built in instead (`buildShare` in `apps/server/build.mjs`) and needs
nothing beside it.

**Deleting.** The owner's link deletes a project for everyone (`DELETE /api/projects/:id`). The
server first records the id under `deleted/` and from that moment answers every request and
connection for the project with `410`; then it closes the rooms without saving them (close code
`4410`, `WS_CLOSE_PROJECT_DELETED` in `packages/core/src/protocol.ts`, from which the server and the
editor both take it and its message `PROJECT_DELETED`), cuts off the transfers under way and removes
the directory. The record is what makes this hold against everything still in flight:
`ProjectStore.dir`, the one place an id becomes a path, refuses a deleted project, so a late write
has nowhere to land, the id is never given out again, and a deletion that a crash cut short is
finished at the next start. A file that will not go is tried again every hour, and keeps nobody from the
other projects. A version is deleted by the owner or an editor (`DELETE
/api/projects/:id/versions/:versionId`).

**Editors of different builds.** An open page keeps the build it was loaded with, and a build from
before compound clips reads the project document without them: it would show the project wrongly and
write it back wrongly. The same goes for settings that have keys of their own. So a connection names
the newest layout of the project document its build reads (`?schema=`, `WS_SCHEMA_PARAM`; none means
1), the document says which layout it is written in (`meta.schema`, which the store raises with the
first thing that takes a higher one, in the same transaction), and the server keeps the
project document from every client that reads less (`apps/server/src/schema.ts`, `Room.isBeyond`).
At connect such a client gets a control message with the code `SCHEMA_TOO_NEW` and close code `4426`
(`WS_CLOSE_SCHEMA_TOO_NEW`), and nothing of the document. While it is connected, `Room.leaveBehind`
looks at the document after every change and closes those who do not read it any more before the
change is passed on. A client that named nothing is a build from before the close code existed,
which reconnects at once after a close it does not know. Its upgrade is refused instead (`426`),
because a socket that does not open is what that build backs off from. A change Yjs has set aside
because the one it builds on has not arrived is no part of the document yet, but would go out with
every copy of it: a client that reads less than the server knows gets its copy without
(`withoutSetAside`), since that change may be the one that raises the number. A change that waits
can also be placed in part, up to the first thing in it that builds on what is missing. So the store
writes `meta.schema` before anything that needs it in the same transaction (`sayLayout`), an undo
that brings such a thing back included. Where the number is there already, each session that writes
such a thing first writes one value that builds on it and leaves it standing (`standBehind`):
writing the number once more would delete the one that is there, and what a waiting change deletes
is gone at once. It does so again before the first thing that takes a higher number than the one it
has seen to. So nothing that needs a number gets into the document ahead of it, and the number stays.

Two things no editor can see to, and the server does (`lostSchema`, `Room.keepSchema`). Of two people
who have not heard of each other the one can say 3 and the other 4, and the document, which has what
both have written, keeps one of the numbers. Where that is the 3, the server puts the 4 back, and
whoever does not read 4 leaves before either change is passed on. And a change that raises 3 to 4
and has to wait for another takes the 3 away while it waits: the server puts it back. A lower number
written by somebody who had the higher one is left as it is.

The number shuts people out, so a wrong one would do harm: a client that wrote a number no build
reads would lock everyone out of the project. No editor does that, since none writes into a document
newer than it knows. When a change raises the number above the newest layout the server knows, the
server puts it back to that one (`Room.keepSchema`), by a change that is kept and sent on like any
other. This number is the one thing the server writes into a project document. A server from before a
layout does the same to an editor that is newer than it, which somebody can have who works with
several servers. That editor says its number once more and then no more. If the server is from before
settings had keys of their own, the editor writes them whole from then on, the way the builds that
this server lets in read them. What those builds cannot read in any way, such as a blurred copy
behind a clip, is written as it is, and they show something else. When it connects anew it tries again
(`ProjectStore.connectedAnew`), for the server may be another one by then. The review document and
presence are not part of any of this. The README of the server has the details, and
`apps/server/test/schema.test.ts` holds the cases.

**Unused media.** A media file leaves the server when nothing can need it any more: no asset of the
project document and no stored version refers to it (`sweep.ts`). For this the server reads the
keys of the document's `assets` map (`references.ts`), which with the layout number is all it reads
of a project; a version records its own when it is made. Taking a file out of a project does not
delete it. A file goes only when two sweeps a grace period apart (`UNUSED_MEDIA_EXPIRY_HOURS`) both
found nothing referring to it, and it is deleted in the same turn of the event loop in which the
document was looked at, so an undo inside the grace period always finds its file. What a sweep
noted about a file is forgotten the moment the document refers to its asset again. When the clock of the
computer is put forward while the server runs, every grace period begins anew (`clock.ts`).

A heartbeat every 30 seconds ends connections that have gone away without closing
(`Connection.beat` in `rooms.ts`). What counts as a sign of life depends on whether something is on
its way to the client. With nothing waiting to be sent, a pong counts, and so does anything else
that arrived, and the connection has two heartbeats of grace after the last of what it was sent
left the server. While something is waiting, a ping waits behind it, and a large document on a
slow link takes longer than a heartbeat: then the one sign of life is that the client took some of
it since the heartbeat before, measured on the socket itself (what its finished writes come to,
and how much of the write under way is still to go). Neither a pong nor incoming data counts then.
A client that sends but does not read would otherwise keep its place, and its copy of the document,
for as long as it liked.

The client looks after its side of the connection in `session/pulse.ts`, without a message of its
own: a sync step 1 is answered by every server, for every role, and in order. After ten seconds in
which nothing arrived it asks one. Without an answer for another fifteen the socket is closed and
made anew, and the browser's `online` and `offline` events ask at once. The same question is put
after a change has been sent, and its answer is what “All changes synced” rests on: the server has
taken everything that was sent before it.

A page hears of a message only when all of it has arrived, and not at all of how much of one has
left the machine, so a slow line with a large change on it looks like a dead one. It is not cut for
that: every byte known to be on its way, there or back, adds to the time an answer may take
(`SLOWEST_LINE`, 16 KiB a second). What was sent the client knows itself; a message of 64 KiB or
more to it the server announces with its size (the control message `coming`). A server from before
that announces nothing, and there a document that did not arrive in time is given twice as long on the
next connection.

The questions are cheap. A client that was given the document is sent every change after it in
order, so when its state vector covers the last answer, the next is empty, five bytes, and the
document is not gone through for it (`Room.trySync`). Otherwise the answer is what it always was.

## 3. The render engine (`packages/engine`)

### Compositor

WebGL2, RGBA16F render targets, premultiplied alpha.

```
for each layer, bottom to top
    source texture
      → input transform + grade        (one pass; skipped when neutral)
      → layer-space effects            (at the source's on-screen size)
      → look                           (a grade and effects under one name, mixed in by its strength)
      → transform into the frame       (anti-aliased quad, crop, mask), over a blurred copy of the
                                        picture where the clip is on one
      → frame-space effects            (shadows, outlines: may paint outside the source)
      → blend onto the accumulator     (fixed-function for Normal, shader for 17 other modes)
accumulator → output transform → canvas   or   → packed 10-bit Y'CbCr for HDR encode
```

A layer with a normal blend mode and no frame-space effects is drawn straight onto the accumulator,
so the common case — full-frame video — costs one draw call.

Render targets come from a pool keyed by size. A pooled target nobody asks for within a few frames
is freed, and when the idle part of the pool passes 256 MB so is everything the frame just drawn
did not use; a cut to a clip of another shape does not leave the old shape's buffers behind. A layer
is processed in a buffer of the size it is drawn at. While its scale is animated that size is
rounded up to a coarse grid, so a whole zoom runs on a handful of pooled targets instead of asking
for a new one on every frame.

A source drawn much smaller than it is gets mipmaps, so downscaled 4K stays clean. Packed
high-bit-depth planes are the exception: a mip level would average the two bytes of a sample
separately. A planar source that has to shrink is unpacked at its own size first and taken down in
steps of at most 2×.

An adjustment layer has no picture of its own; it is what its grade and effects make of everything
below it. In a transition it stands for exactly that, so its look is brought in or out the way any
other clip is.

The picture of a compound clip is the frame of its sequence, drawn there and then by the routine
that draws the timeline (`compose`, which enters itself), onto a target of its own. That target is
as large as the frame and starts as nothing, without the background. This is why an adjustment
layer or a blend mode inside acts on what is inside and on nothing under the compound clip, why
what lies outside the frame inside is cut off, and why a compound clip that is scaled up gets
softer. From there on it is a source like a file: it gets the grade, the effects, the transform and
the blend mode of its clip. Nothing of it is kept for the next frame. While a compound clip is open
its timeline is composed on nothing as well, and put over the background by the draw that puts an
untouched compound clip on a timeline, so what a person sees inside is what every clip of it shows.
Plain clips made into a compound clip look as they did, to the pixel; `e2e/engine-compound.spec.ts`
compares the two.

**A clip on a blurred copy of itself** (`fit: 'blur'`) is laid out as one that is shown whole. Under
it the compositor puts its picture once more, as it is after its look: filling the frame, blurred by
8 % of the shorter side and at three quarters of its light, drawn at a quarter of the frame's size
(`drawBackdrop`). It is taken down to that size in steps: sampled once, a striped shirt would come
out as broad bands. Both go onto a target of their own first, so they fade, blend and come through a
transition as one, and frame effects are done to the clip alone: its shadow falls on the copy. The
copy is what the clip lies on, so it stands still. It is mirrored, turned by quarters and cropped as
the clip is, and does not go along with keyframes, a zoom or a tilt. It costs about one full frame
more, and nothing where the clip fills the frame (`hasBackdrop`). A clip somebody can see through in
places does not count as one that does, however large it is: one with a mask or a crop, one with an
effect that can leave clear places (`clears` in its definition, held to what is drawn by
`engine-render.spec.ts`), a video whose frames are decoded with transparency
(`TextureSource.clear`), and every picture that is not a JPEG.

Internal buffers store row 0 at the top of the picture and are never flipped; only the final blit
to the canvas flips. `readPixels` therefore returns rows in image order.

The scopes work on a small copy of the last frame, read back through a pixel buffer and a fence
that is looked at from a timer (`gl/fence.ts`), so that a read does not hold up the render loop. A
fence is not waited for without end. One that has not signalled after two seconds is given up if
frames were drawn meanwhile, because the picture asked for is no longer the last, and its pixels are
fetched regardless if the picture was at rest, because nothing else would bring them. The scopes read
when a picture has been drawn, every 80 ms at most, and try one that could not be read three times.

**Losing the context.** A browser may take the graphics context away at any time (a GPU reset, too
many contexts, memory pressure). Programs, render targets and source textures go with it. The
player stops the decoders that fed those textures, draws nothing meanwhile, and when the context is
restored builds a new compositor and a new source manager and carries on from the same frame. A
lost context reads back blank frames without raising an error, so the exporter checks for it after
every frame and fails with a message instead of encoding black.

`Compositor.atRest` names one clip that is drawn without the animation it comes and goes with
(`layerAtRest`): the editor sets it for the title being typed into, and again on the compositor
that follows a lost context.

### Effects and transitions are data

An effect is a parameter schema plus one or more GLSL passes with optional per-pass scale and
uniforms (`packages/core/src/effects.ts`). A generic runner compiles and executes them. Wide blurs
down-sample first, so a 200-pixel blur costs about the same as a 4-pixel one. A shader that fails to
compile disables that one effect and logs once (see “Hidden areas” for the one exception); it cannot
take the frame down. Failures are
remembered per context, so a shader that could not be built on a context that was being lost is
tried again on the next one.

Because definitions are data, the inspector builds its controls from the schema, the library
renders its thumbnails with the real shader, and the test suite compiles and draws every entry. Two
flags say what cannot be read from a schema, and that suite holds both to what is drawn: `neutral`,
an effect that changes nothing until one of its controls is moved, and `clears`.

### Looks

A look is a grade and up to three effects under one name (`LOOKS` in `packages/core/src/looks.ts`).
A clip holds only which one it has and how strong it is, so **the values of a look that has been
released are never changed**: finished films would change with them. A better version of one gets an
id of its own. `packages/core/test/fixtures/looks.json` holds what was released, and every parameter
is given, so that a new default of an effect changes no look either.

In the document a look is an entry among the effects of its clip, always under the id `look`. That
makes one look to a clip a property of the document and not a promise of the editor: two people who
give a clip a look at the same moment write the same keys. Everything that is done with effects is
done with it (copying, splitting, keyframes, undo, files). What it costs is that a few places have
to know it:

- lists and counts of effects have to leave it out (`effectsOf`);
- an effect that is copied to another clip gets a new id there, and a look keeps its own;
- keyframes of its strength can be left behind, where one person takes the look off while another
  animates it, and would take hold of the next one. So `withLook` removes them when it gives a look
  to a clip that has none. Always write looks through `withLook` and `withLookOf`.

An entry of type `look` under any other id is not drawn. A look the build does not know is kept, and
not drawn. A project with a look in it has layout 4.

The compositor draws it after the last effect of the clip that is not a frame effect, wherever it
stands in the list: a key still finds the green that was filmed, and black bars stay black. The
grade of the person is never touched, the look lies over it. Below full strength the result is mixed
with the picture as it was (`lookPass`), so half is half for the eye with every look, and 0 is the
very picture without one. The curves of a look act from black to diffuse white on an HDR timeline
too.

**Trying one on** writes nothing. `Player.tryLook` hands the compositor clips and a look with each
frame, and it draws them as if `withLook` had been written; `endTry` ends it. The player keeps it,
and not the compositor, so it outlasts a lost context. An export has a compositor of its own and
never sees it. `Player.picture` renders the last frame once more, small, and with the looks of some
clips left out: the canvas and the scopes keep theirs, and no frame counts as drawn. That is the
picture the tiles of the library put each look over, with `Compositor.showLook` on a compositor of
their own: it fills the tile, and of a tall frame shows the part where faces are. Whoever asks for
that picture is about to offer the looks, so from then on the shaders of all of them are made ready
in idle moments.

In the editor `state/looks.ts` says which clips a look goes on (`lookTargets`): the selected ones,
or the film under the playhead and not the title that lies over it. The library, the palette, the
inspector and a drop all go by it, and so do effects and another way to fit when nothing is
selected. `meantAt` finds what is meant with nothing selected, locked or not, for the Colour panel as
well. `features/library/lookTiles.ts` asks for the picture once the playhead has rested, and
hands the tiles the same one as long as its pixels are the same, so that nothing is drawn twice.
`features/library/trying.ts` says when a look is being tried on: a pointer or the keyboard that
rests on a tile begins it, though not a tile that a search brings under the pointer, and a
selection, a drag, another timeline, the source monitor, the two pictures of a trim or `Esc` ends it.

### Hidden areas

A face, a number plate or a password is covered by an effect of the clip (`hideArea`, planned in
`packages/core/src/hide.ts`) and not by a layer over it: the area is counted in the picture of the
file, so it stays on what it hides when the clip is zoomed, moved, cropped, cut, copied, retimed or
put into a compound clip. A title over the clip is seen as before. The same effect on an adjustment
layer covers everything that is seen at a place of the film (`hideOverAll`).

Somebody relies on it, so a few things are different from other effects:

- **What is drawn is made from a few means and nothing finer**: three to eight cells along the longer
  side of the area, by its size and not in pixels. Blocks and blur are both made that way, the grid
  goes with the area, and a small preview shows what the film will show. A few means are still
  something: many frames, each with the grid a little elsewhere on a face, say more than one, and of a
  text whose letters are known means can be enough to guess it. A solid colour keeps nothing at all,
  and is the one to offer for passwords and numbers.
- Inside its outline it covers whole. A soft edge goes outwards.
- It is drawn before all other effects of the clip, wherever it stands in the list.
- When its shader cannot be built, the picture of the clip is drawn black. Every other effect is left out.
- Its keyframes stay on the picture, like those of a mask, and that holds for every single one. Where
  another speed, a ramp, the other direction or another frame rate would let what is hidden come out for a
  moment between two keyframes, the area is set anew picture by picture (`areasKept` in `ops.ts`).
  Whatever gives a clip other pictures of its file goes through `onPicture` there. When somebody takes back
  such a step after somebody else has had the area follow, the store takes the area along (`keepHidden`).
  When two people do the one and the other at the same moment, or without a connection, the window that had the
  area follow takes it along as soon as the other change comes in (`state/staysOn.ts`). What is not covered:
  that window is closed before the two have met.
- Its keyframes have no marks on the timeline and no curve (`isOfHidden` in `features/timeline/keyframes.ts`).
  A mark and “Use for all” stand for everything in the clip, and would take the area off what it covers.
- While a decoder is on its way and an older picture is shown, the area lies where it is in that one.
- A clip onto which effects are pasted keeps the areas that are hidden in it.
- `shownElsewhere` finds the other clips of the same file that still show what is hidden in this one.

It hides in what is drawn: the preview and the film. The file itself, its small pictures in the library
and on the timeline, and the source monitor show it as it was filmed, and so does a project that is
given to somebody with its media. The editor says that where somebody would believe otherwise: in the section
“Hidden areas” of the clip, on the clip in the timeline, in the source monitor and where a project is shared.
Before an export it names the clips in which something is hidden (`hiddenPlaces`), to be looked through, and
those that show the same recording with nothing hidden in them (`barePlaces`). When another file is put behind
a clip it says that the area was placed on the one before.

On the screen the areas are not among the effects of a clip: `otherEffects` leaves them out, and
`features/inspector/HiddenSection.tsx` has them. `HiddenHandles.tsx` gives the open one the same handles as a
mask has. It lies in the picture of the file, before the clip is mirrored and before its shaking is taken
out, so `areaOnPicture.ts` turns what is kept into what is seen and back. Of a mask and an area of one clip
the one that was taken last has the handles (`state/maskInView.ts`).

### Titles and the shape of the frame

The size of a title counts from the height of the frame, and a line is as wide as its letters make
it, so a frame of another shape can cut it off. `packages/engine/src/titles.ts` decides about that,
by the same measures a title is drawn by, and the typefaces have to be there first (`titleFonts`):

- `presetText`: how large a title of the library is in a frame. In a wide one it is what the table
  says.
- `typed`: a line without a wrap width that outgrows the frame while it is typed gets one.
- `placeTitles`: where the titles of a film go when the frame gets another shape. Only those are
  touched that were inside and would not be any more, and captions on the safe edge (`captionEdge`),
  which go to that of the new frame. A size only ever gets smaller, titles of one track that look
  alike keep one size, and keyframes are not written.

What a title was before is kept in it (`text.fitted`: the frame it was made for, its size and place
there, and as they were left). The next change of shape starts from that, so going from wide to
upright and back gives back what was there, a day later and for somebody else too. A title that stays
as it is gets the note too where the way back would change it: a line from edge to edge of an upright
frame is a short one in a wide frame. The note counts only while the title stands as it was left and
would have fitted the old frame. So one that hung over the edge from the beginning, and was inside
in a shape between, is made to fit like any other.
`apps/editor/src/state/shape.ts` puts this into edits: whatever changes the size of the frame has to
do it through `setFrame` there.

A logo or a picture in the picture goes with it (`apps/editor/src/state/overlays.ts`): a clip shown at
half its size or smaller keeps how far along the room between the edges it stands, so what is in a
corner stays there. That takes no note, because the same reckoning leads back.

A caption can grow upwards (`text.grow`): then its `y` is where the lower edge of its last line
stands, and `layoutLayer` moves the drawing up by what lies below it (`growthOf`). Everything that
asks for the box of a layer follows by itself. What asks for the middle of a title has to take the
middle of its box, and not the clip's `y`. `regrow` turns it on and off without anything moving on
the screen.

### Words as they are spoken

`text.spoken` says how the words of a title are shown while they are said: all together, the one being
said in a colour (`light`), in a box (`box`), or each only from its time on (`one`). `text.words` says
when each begins, in frames from the start of the clip, or is null, and the words are then spread by
their length. Both are left out of the document and of a file while they are neutral.

- `packages/core/src/spoken.ts` finds the words (`wordsOf`, by white space, and by `Intl.Segmenter` in
  scripts without any) and their times (`wordTimes`). A word is written with its time, so a text that
  somebody changes later needs no care: what is still there keeps its time, and what is new gets one
  between its neighbours. `resolveFrame` hands the number of the word being said to the renderer.
- The times go with every cut, trim, change of frame rate and compound clip. A cut through words that
  are spread by length writes them down first (`heldWords`), or either half would say all of them.
- `packages/engine/src/generators.ts` knows where each word stands in the drawing (`layoutWords`). In a
  line of two directions that takes the rules of UAX 9 (`bidi.ts`), because a canvas does not say
  where it put what. The words are drawn one by one, and give the line the browser draws to the pixel.
- **A title is drawn once and not once for each word.** Beside the title there is a drawing of its
  letters alone, those of neighbouring words in different channels, and `SPOKEN_FS` gives the word its
  colour or puts the box between the letters and what is under them. That is done once for each word,
  into a texture that is used until the next one begins. Only words that come one by one are drawn
  again each time, because outlines and shadows are of what is there.

At 1920 × 1080, with an outline, a shadow and a background, the first frame of a caption takes about
half as long again as that of a plain title, and the next word 0.05 to 0.2 ms, against 7 ms for a
drawing of its own. What is kept is bounded by number and by size (`genBudget`), so 2,000 captions
hold no more than 200.

`splitCaption` and `joinCaptions` (`packages/core/src/captions.ts`) are Ctrl+Enter and Backspace in the list
of captions (`features/captionList/CaptionList.tsx`). Every line there is a text field that writes into its clip
as it is typed in, so there is nothing to save and two people can be in one line. The history is that of the
project and not one of the field: a word is a step (`typingSteps.ts`), and Ctrl+Z takes back a word, a split
or a join in the order they were made, with the cursor where it was (`carried` in `typingHistory.ts`). A line
that is left without a word takes its caption along. Only the lines that are seen are in the page, and the one Tab comes to (`rows.ts`): with a field for each of 2,000
captions a frame of the film took half as long again on the machine this was tried on, also where
`content-visibility` hid them, and with thirty it takes no longer than without the list. The heights are guessed
until a line has been seen, and what is on the screen stays where it is when a guess was wrong.

What titles, shapes and solids look like is set for as many as are selected (`features/inspector/TextSection.tsx`,
`ShapeSections.tsx`). `shared` (`several.tsx`) says what they have in a setting and whether they differ in it, and
every control of the kit has a `mixed` for that. A control writes the one setting it is for into each of them
(`patchClips`, `withParts`), which is some twenty bytes for a caption: a drag over 2,000 of them can go to
everybody as it is made. The switch “All captions” (`state/allCaptions.ts`) only says which clips that are:
`captionsBeside` the one that is selected. It lives for the visit and is not in the project, because it is about
what somebody is doing and not about the film.

The row “Words” (`WordsRow.tsx`) shows the four ways in the letters and the colours of the title, on its own
box or on what the letters can be read on (`groundOf`). While any of the titles has no times it says that the
words follow their length: nothing in Tandem listens, and no text may promise it. The menu of a title has the
same four (`features/timeline/captionMenu.ts`).

### Colour

The working encoding is display-referred gamma (the sRGB curve, extended above 1.0), with Rec.709
primaries on SDR timelines and Rec.2020 on HDR ones. That choice is deliberate: blending, opacity
and text anti-aliasing behave the way editors expect, and on an SDR timeline with SDR sources the
input and output transforms are the identity — the picture is passed through untouched. Effects
that need linear light convert locally with `toLinear` / `fromLinear`. The frame of a compound clip
is in the working encoding already and has no input transform on any timeline: each file inside has
its own, and values above diffuse white come through.

The grade pass applies, in order: input transform → white balance, exposure and tonal zones in
linear light → highlights / shadows / contrast → lift, gamma, gain, offset → curves (baked to a
256×2 float texture with monotone cubic interpolation) → hue curves, saturation, vibrance → 3D LUT.

**HDR.** On an HDR timeline, working-space 1.0 is diffuse white (203 nits by default) and values
above it are kept through every pass. SDR sources are converted into Rec.2020 and placed at diffuse
white. HDR sources are _not_ taken through the browser's 8-bit path: 10/12-bit frames are read back
as planes, uploaded as packed RG8 textures (low byte, high byte — which keeps bilinear filtering
exact) and converted Y'CbCr → R'G'B' in the shader. For export the compositor packs 10-bit
limited-range Y'CbCr on the GPU and the encoder receives real `I420P10` frames tagged BT.2020 / PQ
or HLG. An end-to-end test compares the picture that is handed to the encoder with a 10-bit PQ
ramp, to within one code value, and another checks that the exported file is laid out and tagged as
10-bit PQ. Nothing reads code values back out of an encoded file.

An SDR timeline is display-referred from the first pass to the last, so its finished picture is
not tone-mapped: the output transform passes it through. What needs rolling off is dealt with where
it comes in. HDR sources use the browser's own HDR→SDR conversion (zero-copy and exactly what
people expect to see), and log or linear-light footage is linearised with the camera's published
transfer and gamut and rolled off in its input transform, with the project's tone-map operator.
Only an HDR timeline shown on an SDR display is tone-mapped on the way out.

### Decoding

Each video clip on screen has a _cursor_: a forward-running WebCodecs pipeline (via Mediabunny)
with a few frames of look-ahead and back-pressure. Sequential playback never seeks; scrubbing
restarts the pipeline at the nearest keyframe, and a restart that is already in flight is allowed to
land before the next one starts so fast scrubbing always shows _something_. Clips that are about to
start are warmed up a second ahead so cuts play cleanly, those inside compound clips too. A clip
that is shown through two compound clips at once is at two places in its file, so cursors are kept
by the layer's `key` and it has two.

A clip that carries on in its file where the clip before it stops (a take cut into pieces) takes
that clip's cursor over instead of starting one of its own. Cuts inside a take therefore cost no
decoder start and no decode from the keyframe before, in the preview and in an export alike. The
same goes for what is inside a compound clip that was cut. A cursor whose decoder broke on a
damaged spot is never handed on.

**Damaged and incomplete files.** A picture that stops decoding is started again at the next key
frame, further on each time, in playing, seeking, playing backwards and exporting alike; the last
good frame is held in between. What was found missing is kept for the file and not for the clip
(`PictureLosses`, `media/losses.ts`), in seconds of the file, and is taken back when a frame of it
decodes after all. The player and the timeline's thumbnails write into the same one. A file that was
cut off can go on claiming its full length: an MP4 has its index in front, or none. `media/cutoff.ts`
finds the last packet whose bytes are in the file. The import puts that on the asset (`videoEnds`,
`audioEnds`, seconds, absent for a whole file), so that everybody in the project knows it before
their copy is here, and the resolver hands it to the media library (`MediaLocation.ends`).

A part of a file of this device that cannot be read (a bad place on a disk or a card) is made into such
damage where the file is opened. The demuxer keeps the reader that met the error, and with it everything
near by fails from then on. `Mended` (`media/mend.ts`) hands it zeros for that part instead, 64 kB at a
time and more where one piece after the other fails, and asks for it again after a minute. A file that has
gone altogether is told from that by its first byte: then the error is passed on, and
`MediaLibrary.doubt` has another copy looked for.

Not all that is missing makes an error. A decoder can pass over a packet without a word, and of a
damaged WebM the demuxer leaves out everything up to the next part it can read. So the cursor looks at
the packets where there is no picture for longer than one lasts (`passedOver` in `media/sources.ts`), and holds
the last picture for that time, which keeps the later ones in their place. A film in which nothing
moves for a while has no pictures there either: it is told from damage by its sound, which goes on.
Sound has the same trouble, because Chromium's decoder counts samples and does not look at the times of
the packets. `audio/gaps.ts` puts what lies behind a gap where the file says that it is. Vorbis has
a fault of its own: a decoder gives nothing for the first packet it is handed, and the sound behind it
gets that packet's time, so a clip that begins part-way into its file would come 20 ms early.
`audio/vorbis.ts` says by how much, and `overGaps` moves it, on the page and in the worker.

In the editor, `features/timeline/pictureLoss.ts` turns the losses of a file into frames of a clip,
through its speed, its ramp and its direction, and for a compound clip through what is inside.
`missingParts` (`features/timeline/missingParts.ts`) lists everything that is known to be missing in
a stretch of the timeline, picture and sound. It can only know of damage that a preview or a
thumbnail has come upon: nothing reads files through to look for it.

Decoders are a scarce thing, so the ones no clip in the picture uses are not kept for long: for
four seconds at most, the three used last while paused (stepping back over a cut should not seek)
and none while playing. A viewer at rest is swept once a second for as long as there are any.

A seek decodes everything from the key frame before the one that is wanted. The viewer is told at
once when that one is there, of those on the way ten times a second at most, and of those decoded
behind it not at all, so that no picture is drawn in vain while somebody waits for another.

Going backwards — a reversed clip, the J key, stepping back while paused — is served from behind
the playhead. A paused cursor keeps about half a second of decoded picture there, so the first
steps back cost nothing. Beyond that, a run of about three quarters of a second is decoded forwards
and joined to the front of what is held, and the next run starts before the current one is used
up.

Decoded frames are not free to keep: a hardware decoder draws them from a pool of fixed size and
stops when all of it is held downstream. A cursor whose decoder delivers nothing for a while,
although it was asked to and frames of its own are being held, lets the furthest ones go, and takes
the number it held as what that file's decoder can spare.

A file has one time origin: its first video frame, or its first audio sample when it has no
picture. Picture and sound are both counted from it, so sound that begins a little before or after
the picture keeps its place against it, and files that do not start at zero (transport streams,
camera recordings) behave like the rest.

What a file is, `media/refusal.ts` tells by its first bytes, which count for more than its name.
`probeFile` throws a `Refusal` for one that is no use, with the reason as a word (`kind`) and the
format by its name. `features/library/importReport.ts` makes the sentences of all refusals of one
import, and `ImportReports` shows them until they are closed: beside the editor, and on the other
screens those of an import whose project was left before it had come to its end (`ImportOutcome.left`).

A browser gives no pixels of an SVG, so `media/stills.ts` draws it through an image element, at the
size it is seen at.

Stills are decoded at the resolution the frame can show — up to twice the texels the picture
covers, so a zoom or an effect that enlarges it has detail to work with — and the least recently
drawn are released when together they outgrow a memory budget.

Media that is not there is not an error for long. A collaborator may still be uploading it, so
cursors, audio voices, stills and LUTs each ask again every two or three seconds, and the session
tells the engine the moment a file lands. The asking is silent: the console names a file that
cannot be had once, not once per attempt.

The player asks for a frame of the display only while it plays or has something to draw: setting
`dirty` asks for one, and a page that is only open asks for none. `Player.onDraw` tells whoever makes
something of the picture (the scopes, the tiles of the looks) that one has been drawn.

Preview resolution follows the viewer: `auto` quality renders only as many pixels as the viewer
shows. While playing, if animation frames arrive well below the timeline's rate the player halves
the internal buffers (the canvas keeps its size and the present pass scales up), checks that the
step really helped, and returns to full preview size the moment playback stops. What the display can
show is measured by the shortest times between two frames: how many come in a second says little
while a large project is being opened. It takes three seconds from the first picture on, of which
those do not count in which it plays or the page is not on show. Shaders for the effects and
transitions a project uses are compiled during idle time, so the first frame that needs one does not
stall.

**Proxies.** A resolver may hand the media library a second, smaller file for an asset's picture
(`media/proxy.ts` makes one: preview-sized, half-second GOPs, original timestamps). The library then
decodes video from the proxy and audio from the original, and reports the proxy's frames at the
original's dimensions, so layout, crops and effects cannot tell the difference. Only the preview
resolver ever offers a proxy; the export resolver does not know they exist. HDR sources are never
proxied, because their whole point is the bit depth an 8-bit proxy would discard. A file that can be
see-through (`canBeTransparent`) gets a WebM proxy, whose codecs have transparency; H.264 has none,
and one made of such a file before is not used and made again. The colours of such a video are not
taken down by its transparency in the file. The upload to the texture does that, and what makes the
proxy sees to it that they are whole when they are written.

The compositor is synchronous and draws whatever is ready. The exporter calls `prepare(exact)`
first, which resolves only when every layer has precisely the right frame — so the export is
identical on a fast and a slow machine. Export time only moves forward, so after each frame the
exporter frees every decoder that frame did not use, instead of leaving one open for every clip a
fast render has passed.

Media that is missing or will not decode does not stop an export, and never passes in silence.
`checkExportMedia` finds the clips whose media cannot be had before a frame is rendered. During the
export each problem is reported once per clip, file and kind as it is met (`onWarning`), and all of
them are in `ExportResult.warnings`: which clip, which file, what was wrong, from which frame; for
media that would not decode, `lost` and `cause` say how much and why, and `cut` that the file breaks
off there. A file of this device can go while it is exported. When something of it cannot be had,
`MediaLibrary.hasGone` is asked first; if it has, it is let go of, the resolver is asked for another
copy, and the frame or the piece of sound is made again (`letGo`). An export is always of the
main timeline, whichever is open, so a file used inside a compound clip is told of under the clip of
the main timeline that shows it. A compound clip that draws nothing is a problem of the same kind
and is found beforehand as well. A frame with more in it than `FRAME_LIMIT` allows is met only while
rendering. A clip with Clear voice that still has its noise, because nobody could listen to it or
because nobody ever pauses, is told of at the end: nothing is missing for it, so the dialog does not
speak of gaps (`leavesNoise`).

What the export dialog says beforehand is three lists, made in `apps/editor/src/features/export`.
`checkExportMedia` has the first. `knownLosses` (`plan.ts`) adds what `missingParts` knows of files
that open: the end of one that was cut off, and damage that a preview has come upon, in the words the
export uses for the same afterwards. `findBlack` (`black.ts`) has the third: the stretches in which no
layer of the main timeline shows a picture, looked for in compound clips too, each with its cause (a
gap, a clip that is disabled, a track that is hidden, a hole inside a compound clip). It goes by the
clips and draws nothing, so a clip that is black in itself is not found. It leaves out what looks
meant: fades, titles on black, and a pause of up to two seconds beside either. What the buttons do is
in `blackRepairs.ts`, as edits of the document like any other, one step to undo each. `closeBlack`
rests on `rippleCloseStretch` in the core, which closes a time on every track at once, where
`rippleCloseGap` closes the gap of one. It does so only where all that is seen behind the gap can move
up by the same, and says what is in the way otherwise: a title would lie on another picture than before.

The presets are in `presets.ts`. One is a set of settings and nothing more: its card is lit when the
dialog stands as it would set it, and presets that set the same are merged. While the export runs, `awake.ts`
holds a screen wake lock. The browser takes it away whenever the tab is hidden, so it is asked for
again when the tab is back.

A file on the server is read with Mediabunny's `UrlSource`, which goes on trying for as long as the
connection is down. Playback wants just that. `checkExportMedia` has someone waiting for its answer,
so its media library is given `Patience` (`media/patience.ts`), which ends the waiting and not the
trying: requests that fail are waited for for six seconds, and requests that bring nothing for thirty,
counted over all files together and from the last byte that came, so that a slow connection is not
taken for a lost one. The files are then `unreachable`, which the dialog shows like missing ones while
it goes on asking. An export started all the same (`withoutServer`) has the same patience and leaves
them out.

In any other export the picture waits eight seconds for each frame, and has the file as soon as the
connection is back. The sound is rendered a few seconds at a time and has the patience above for each
stretch, in opening a file and in reading it. Once that has run out, the stretches that follow are
silent without a wait of their own until something comes from the server again. An export that is
cancelled does not wait for its sound at all.

What the video encoder is set up with is built in one place, `videoEncoding`, and `encoderAccepts`
puts the same to the browser ahead of time: the question the export dialog asks before anything
starts is the one the export meets at its first frame, 10-bit HDR included. An export can be
cancelled until its file is finished. The abort signal is looked at once more after the muxer has
finalised; only the closing of a picked file, reported as the phase `saving`, is past stopping.

**A GIF is written by our own hands** (`packages/engine/src/gif`), for no browser writes one. The film
is drawn as for any export, at 15 pictures a second and without sound, and the pictures go to a worker
one at a time, so that no more than two are held. One set of 255 colours serves the whole film
(`palette.ts`): 60 pictures spread over it are drawn first, to choose them from, and all those between
two that are far apart, for a fade to black has colours that are nowhere else. What lies between two
of the colours is made of both by a pattern that stands still (`dither.ts`), and a pixel that hardly
changed stays as it was, so that a wall that stands still takes no room. The size the export dialog
tells beforehand comes from a few short stretches that are made for it (`measureGif`). The limit of 30
seconds, `GIF_SECONDS`, holds in the engine as well as in the dialog.

**What a file can be** is one list, `CONTAINER_LABELS` and `SOUND_FILES` in `export.ts`. Whether this
browser can make it is asked of the encoder, and the dialog says why not beside the format
(`whyNoFormat` in `features/export/formats.ts`).

### Looking a file through

Some things are found out by looking at a stretch of a file from end to end: where a thing goes, how the
camera shook. `watch(where, job)` in `media/watching.ts` does that in a worker of its own, which opens the
file for itself (the proxy when there is one), makes small grey pictures of its frames
(`media/film.ts`) and is ended at once when it is given up. A file that only the page can fetch is read by
the page, which hands the grey pictures over. What a job is lies in `media/watchJobs.ts` and knows
neither worker nor page, so the tests do it with films that are painted on the spot and whose truth is
known (`test/scenes.ts`).

**Following** (`media/tracker.ts`). A box is drawn round a thing in one frame, and from there it is looked
for backwards and forwards. The thing is a set of small fields, each compared with pictures of it that were
kept: the first one, which never goes, and some later ones, taken only while it was seen well. Without
that rule a box walks off its thing step by step, a fraction of a pixel at a time, and nobody notices.
Fields that go along with the room and not with the thing are left out. A picture that is smeared by
motion is compared with a kept one smeared the same way. Where a second thing looks the same, that one is
followed too, so that the box does not go over to it. Each frame gets a place and whether that is sure.
What was guessed while the thing was hidden is kept only if it was found again; the stretch in between is
then gone through once more from where it was found, and where both ways meet nothing is guessed any more.
Otherwise the path ends where it was seen last, with the reason (`gone`, `left`, `cut`, `damaged`).

The path is in the picture of the file and knows nothing of the timeline. `followPath` in
`packages/core/src/followPath.ts` makes keyframes of it for a clip, a mask or a hidden area, through speed,
ramp, reverse, crop and placing of the clip that is looked at: at each frame of the timeline it takes the
frame of the file that is seen there, and `outOfPicture` says where on the screen that is. `thinned`
leaves the fewest keyframes from which no frame is off by more than about two pixels in a picture of 1,920. Over
what was guessed it goes straight from one sure place to the next. `state/following.ts` is what the editor
calls. It plans on the project as it is once the looking is over, and makes one step.

Where nobody has seen whether it is still right is written down with the keyframes (`doubts.ts`), as a path of
its own beside them whose values are held: seen, guessed, lost. So a cut, a trim, another speed or a copy takes
it along, and a clip that is pulled out later says that nothing followed in the new part. `worthALook` leaves
out what is over in one frame. `doubtsOf` reads it for the screens: a band on the clip, painted by the canvas
of the lane (`laneCanvas.ts`) and for a title by the clip itself, the sign “Check”, the places in the inspector
(`features/inspector/FollowRow.tsx`) and those that the export names first. It moves nothing, has no diamonds
and is not copied with attributes. “It is right here” (`withoutDoubt`) takes a stretch out.

`state/followFrame.ts` decides in which video is looked and keeps the box that is drawn in the viewer
(`features/viewer/FollowFrame.tsx`). `state/followCommands.ts` has the commands.

**Steadying** (`media/steady.ts`, `packages/core/src/steady.ts`). How the picture moves from one frame to the
next is measured on small pieces all over it, and the largest number of pieces that agree on one shift, turn
and size is taken for the room (`motionBetween`). People who walk through are outvoted. From that each frame
is given a smooth way: the straight line that fits best where its picture would lie in the 1.6 seconds before
and after it. A pan is such a line already and stays as it is. What is kept is how far each frame lies
beside its line, at full strength, in eight-thousandths of the width: about ten characters a frame in
`Clip.steady.path`. Each frame hangs on its surroundings in the file alone, so both halves of a cut fit, and
what is worked out later for a clip that was pulled out joins on without a seam. Another scene inside the file
is found by its first frame fitting nothing before it, and is smooth for itself.

- Where the shaking is larger than a zoom of 1.2 hides, the wide bell the line is fitted with is mixed
  with a narrow one: the camera sways and no longer trembles.
- A camera that reads its picture row by row leans it while it moves. How long it takes for its rows is found
  out from all frames together, and the lean is taken back (`leanX`, `leanY`). Without a clear answer that
  is left alone.
- The path says which file it is of by size, length and shape (`steadyMark`). In a clip that shows another
  file by now it does nothing.
- The compositor moves the picture while it draws it into the frame, so it is sampled once. With an effect
  or a look over it a pass of its own comes before those, so that a vignette or grain does not tremble.
  Hidden areas are drawn before that, since they are counted in the picture as it came.
- It goes by the time of the frame that is really shown (`TextureSource.at`). While a decoder is on its way
  that is an older one than was asked for.
- `intoPicture` and `outOfPicture` know of it, so handles, hidden areas and following do too.
- On the screen it is a row of the section Transform (`features/inspector/SteadyRow.tsx`), which goes by
  `steadyNow` in `state/steadyCommands.ts` for one clip or several. How much is written when the slider is let
  go of: each writing of `Clip.steady` sends its path to everybody again. A clip in the state `part` has the
  sign “Check” in the timeline (`isPartSteady`, which remembers its answer for each clip, since it is asked
  with every picture of the lanes).

### Recording

`media/capture.ts` records the screen, a camera, a microphone and the sound of the computer, each into a
file of its own. The page only asks the browser. What is taken goes straight to a worker
(`media/captureWriter.ts`), which encodes it and writes it to the device as it comes, into
`tandem-recordings/<id>` of the browser's own files.

- **One clock** (`media/inStep.ts`). Each source counts time for itself. No piece arrives before it was
  taken, so the one that arrived quickest within nine seconds tells how its time lies to the clock of the
  worker, also on a computer that is behind with all of them for a while. All files begin at the same
  moment: the frame that was on the screen then is written at 0, and a sound is cut there. A sound is kept
  as long as the time that went by: holes are filled with silence, and a crystal that runs fast or slow is
  made up for by one sample in a piece of ten milliseconds, now and then.
- **A crash costs seconds.** A picture is written as Matroska or WebM with a key frame every two seconds, and
  each such stretch can be read by itself. A sound is a WAV whose header is put right every second. A lock is
  held while the worker lives, and while the project takes the files in, so whatever has none was left behind
  (`leftBehind`). `rescueRecording` copies the packets of a cut film into a whole one, without encoding
  anything anew. It can be given up at any moment: the note in the folder names the new file before the old
  one goes.
- **Something goes away.** A camera, a microphone or the sound of the computer ends its own file. The screen
  ends all of it. A window that changes its size is put whole into the size it had first.
- **A picture that stands still** gives no frames. The last one is written again every second and at the end.
- **A full device.** Browsers do not say truly how much room there is. Writing that fails ends the recording,
  and what is there is read as after a crash.

`state/recording.ts` takes the files into the project, lays them over one another where the playhead was
when it began (`placeRecording` of `packages/core`), and lets go of the first copy only when the project has
its own on the device. As it begins it writes beside the recording which project, timeline and frame it is
made for (`writeBeside`, read with `begunIn`). When a browser does say that the device is nearly full, the
bin of deleted projects is emptied for it (`makeRoom`), and the writer is told to count anew (`roomMade`).

`state/recorder.ts` is the one recording there can be, from the press on “Start” to the files in the
project, and `state/recorderNow.ts` what is shown of it. That one knows nothing of the engine: the bar
(`features/record/RecorderBar.tsx`) hangs in `App.tsx` with the notices, since a recording outlives the
editor by the time its files take to be kept, and the first page is not to load the engine for it. Leaving
or moving the project ends whatever is being recorded (`endTakes`), a voiceover as well. What was left behind
is looked for when a project is opened, and offered in the row above the panels.

### Audio

`AudioGraph` builds the same node graph on a live `AudioContext` and on an `OfflineAudioContext`.
During playback, buffers are decoded and scheduled a couple of seconds ahead; gain envelopes
(volume, keyframes, equal-power fades) are written as parameter automation. For export the mix is
rendered offline in four-second chunks with a discarded pre-roll so filters and compressors have
settled, and interleaved with the video as it is encoded. Every node with a memory is held at two
channels: left to itself it changes to one when the last sound on it has ended, and begins anew.

A preview must not click where it stops, jumps, loops or comes to the end of a range. So each of its
voices plays through one gain more, its door (`SOFT`): what plays goes down within 5 ms, and a sound
that is come into in the middle, or too late, comes up in 5 ms. From rest, or at a clip's start, a
sound has its first sample as in an export. The tracks of the timeline stay across a jump. The nodes
of compound clips go with what they play and are made anew, for at the next place they have other
levels (`AudioGraph.leave`).

Under every track and every voice of a preview runs a source of silence (`AudioGraph.silence`). A
browser does no work for a node that nothing plays into, and a level that was written to it for that
time never takes hold: music whose volume line came down between two clips came back as loud as
before. An export has everything it plays connected before it begins, and needs none.

**Sound in pieces.** The graph plays forwards. What is heard of a single frame, backwards, slowed down
or under a playhead that is dragged comes from `SoundPieces` (`audio/pieces.ts`) instead. It draws the
finished mix a quarter of a second at a time with the export's own `renderAudioChunk` and plays
pieces of it, so mute, effects, fades and music that goes down for speech are right without being
known there. A block is drawn with a tenth of a second in front of it that is thrown away, or two
tenths where a compressor is on, and with 5 ms more on either side, in which one fades into the next.
Twelve are kept. One is drawn at a time, and one that nobody waits for any more is not begun, or is
given up as soon as another one is waited for: with an arrow held down on a heavy timeline fewer
frames are heard, and none late. How a piece begins and ends is in its samples, and a gain behind it
only ends it sooner. No `AudioRuns` is passed on: it is made
for chunks that follow each other and would decode everything between two places. A file that does not
come within 300 ms is left out of the block, and that block is drawn again when it is there. An edit
that is to be heard drops the blocks, and what goes on without a gap begins anew where it is.

The player decides which of the two is heard: the graph from half speed to double, the pieces for
everything else (`restartAudio`), and one stops the other. Backwards and slowly the pieces go without
a gap; beyond double speed a voice would be too high to follow, and pieces of 80 ms at their own pitch
are taken from wherever the playhead has got to. `seek` is silent unless it is told that the frame is
to be heard, which is for keys and buttons that go somewhere: a gesture, an undo and a playhead that
follows somebody else's make no sound. While the playhead is dragged (`scrub`) what played waits.
Nothing is drawn for nobody: not while the preview is muted or its volume is at nothing. None of it is
measured for the loudness of the film, and `soundUntil` says until when some has been handed over.
The pieces go into the graph's `master`, and so through the project's fader and its limiter like what
the graph plays. `start` and `update` bring those in line with the project for a play alone, so the
player calls `syncMaster` for everything else.

The graph schedules ahead, as far as the end there was when it began. When an edit, the marks or Loop
move that end while it plays, the player says so (`endAt`), and what plays goes on. It begins anew only
where a voice was to break off at the old end or goes on past the new one.

What the graph is built from is a plan that core makes of the project (`audioPlan`, `mixdown.ts`):
voices (clips that play a file), buses (tracks) and, for each compound clip, a send. A compound
clip is not mixed first and then played. The clips inside it are voices of their own on the
timeline that plays, so they are scheduled, decoded and carried from chunk to chunk like any
others. They go through copies of the tracks inside, those into the send, which is the volume, the
fades and the pan of the compound clip, and that into the track it is on. A compound clip shown
twice sounds twice, through copies of its own. Mute and solo count within one sequence.

Cutting a compound clip must not be heard, and with separate copies for each piece a compressor
inside would begin anew at the cut. So pieces that carry on where the one before stops are a run:
the sequence plays once, through one set of tracks, and each piece is a send that is open over its
own frames only. The nodes of a compound clip exist in a preview only within 30 seconds of what
plays (`PIECES_WITHIN`), since an EQ and a compressor go on working on silence. As with the layers
of a frame there is a bound on what compound clips add to a plan (`PLAN_LIMIT`), the same for
everyone.

**Crossfades.** A sound whose `transIn` is a crossfade shares the frames around its cut with the clip
before it. `withCrossfades` (`crossfade.ts`) makes the clips that are played out of the clips of a
track: each reaches over the cut by as many frames as its file still has there, and fades over all
of the frames the two share, at equal power. The plan is made of these, so whoever reads the plan
must know that a voice can begin before the clip of its id (`AudioVoice.from`), and `asWritten`
gives the clip of the document back. Nothing else knows of crossfades: the mixer plays longer clips
with fades. A file that has nothing beyond the cut fades in the frames it has (one that was cut off
has none from `Asset.audioEnds` on), and where neither has any the one goes out in 10 ms and the other
comes in in 10 (`BARE_CUT`). Two pieces of one take are the exception (`playsOn`):
the same sound twice at equal power would be 3 dB louder in the middle, so nothing fades there and
the sound goes on, and where the pieces have two levels or two places in the stereo picture the one
glides to the other. A clip's own fade at such an edge is not heard (`heardFades` says so to whoever
draws it), and a crossfade that no clip touches is not heard either.

**Sounds that break off.** A sound cut off in the middle of a wave clicks. `AudioPlan.stops` names the
voices to which that happens: their clip, or the compound clip they are heard through, ends without a
fade, and nothing on the same track goes on from there. The graph takes these down in the last 5 ms
(`SOFT_END` in `audio/graph.ts`), in a preview and in an export alike, and wherever playing begins. For
a tone of 110 Hz that ends at its crest the corner is 48 dB softer than the step was. The clip has no
fade because of it, and nothing draws one. A cut from one sound to another is left as hard as it was
made, which is what `Add crossfade` is for. So is the beginning of a clip: a drum that was cut to its
attack begins as far from zero as a sound cut open in the middle does, nothing in the wave tells the
one from the other, and a fade of 2 to 5 ms takes 2 to 12 dB off the beat.

**Voices at a cut.** What cannot be told from the wave can be told from the project. Sound that is
linked to a picture, and all on a track marked as speech, is somebody's voice: `AudioPlan.softIn` and
`softOut` name those that begin and end at a cut, and the graph takes them up and down in 3 ms
(`SOFT_CUT`). They are not named where the take goes on (`playsOn`) or where a fade or a crossfade does
it, so a take that was only cut is the same to the sample. Inside a compound clip its own tracks and
links count, and at its edges the voices in it are eased as the clip is cut there. Its own link to its
picture says nothing: every compound clip has one, also one that holds music.

The sound of a compound clip plays at normal speed and forwards, or not at all (`onIdentityClock`).
The operations refuse a change of speed that would reach it. Where a document has it otherwise all
the same, the plan leaves that sound out and the clip says so.

The mix is rendered in chunks, but each clip's sound is decoded in one pass over the whole export
(`AudioRuns` carries the decoders from chunk to chunk). A decoder does not always place sound after
a seek exactly where the decode before it placed the same sound, and where two stretches placed
differently meet there is a click.

**Lines of a gain.** Two gains of a track follow a line rather than a clip: its fader where the track
has volume points, and the gain that takes it down while somebody speaks. A line is a `Line`
(`trackLine.ts`): its level at any second, and the seconds at which it bends. `Ways`
(`audio/automation.ts`) cuts it into straight ways that hang on the line alone and not on where
somebody begins to play, so the preview after a jump and every chunk of an export write the same
values at the same places. An export writes all of a line, a preview a minute of it, and more once
less than half a minute is left. When a line becomes another one while it plays, the gain glides to
it within 30 ms. A line is told from another by its identity, so `trackLine` and `duckingOf` give the
same object for as long as nothing about it has changed.

**Music that goes down for a voice.** A track with `duck.enabled` goes down by `amount` wherever
somebody speaks on another track. Nothing follows a level while it plays: where somebody speaks is
found out beforehand, for each file as a whole, and the line is worked out from that and from the
timeline. So it can go down before the first word, it is drawn as it will be heard, and it is the
same from wherever playing begins. `VoiceMeter` and `speechIn` (`ducking.ts`) go by pitch and level,
which takes most things that ring for a voice as well, a drum loop among them. That is why the
finding alone never decides: only what is on a track marked as one somebody speaks on counts
(`Track.speech`), and `duckPress` marks the likely ones when somebody switches it on. Of a voice
inside a compound clip the innermost timeline on its way out that has any marks decides. `duckDips`
carries the spans of the files through the clips to the timeline, leaves out what is quieter than
−40 dB there with every fader on its way out and what a cut has left that is shorter than 50 ms, and
joins what is close together. `SpeechFinder` (`audio/speech.ts`) listens to the files, one at a time and
6 ms at a stretch, and only to those that somebody asks for. The session has one, which the player,
whoever draws the line and an export ask. Until it knows, a preview plays the music at full level and
follows as soon as it does; an export waits for it (`ExportProgress.listening`).

**Clear voice.** `Clip.clearVoice` (0 to 100) says how far the steady noise and the hum under a
voice are taken out. `Cleaned` (`audio/clean.ts`) stands between `Patiently` and `Retimed`, so
speed, ramps, Keep pitch and reverse play the cleaned sound, and it gives back the file's own
buffers with other samples in them: no delay and no other length. It has to know the noise first,
and nobody is asked to point at it. `SpeechFinder` finds the places of a file in which nobody
speaks, a worker (`audio/noise.worker.ts`) takes the print of the noise there (`noisesIn`,
`audio/noise.ts`), and that print is good for the whole file and for every clip of it. Where the
noise changes along the file there are several places in one print, and between two of them the one
goes over into the other. What comes and goes in the pauses (music, people, cars) counts as unsteady
and stays as it is: a gate that tries to take it out makes the voice gurgle. Where nobody ever
pauses the print is guessed from the gaps between the words, and less is taken out. The tones of the
print are subtracted, under the voice as well; everything else goes through a gate for every pitch,
which opens by its surroundings in time and pitch and closes always to the same depth, so that what
is left is the same noise, only quieter. The looks it takes lie on a grid counted from the file's
time zero and reach `cleanReach` to both sides, so a sample comes out the same from wherever it is
read: after a seek, in every chunk of an export, on both sides of a cut and in a compound clip
(`e2e/engine-clear-voice.spec.ts`). Until the print is there a preview plays the file as it is, and
`AudioGraph.listened` has the player start its sound again when it is. A file that was not there yet
when it was to be listened to (`noiseUnheard`) plays as it is as well, and is asked for again while it
plays. Where the listening for speech came to nothing there is no print either: the voice itself
would be taken for the noise. An export and `measureMix` wait for the print. The waveforms and the listening for speech go by the file as it was recorded. A
strength is part of the `structuralKey`, so while something plays a change of it starts the sound
again. A project with a strength in it has layout 5. What a screen calls is `state/clearVoice.ts` of
the editor: which sound clips a selection comes to, and what is done to them in words (`noiseFound`,
`clearVoiceWords`).

**The pauses in what is said.** `talkIn` (`pauses.ts` in the core) says what of a file may not be cut
into. That is more than where somebody speaks: the breath before a word, its soft ending, and what
else is heard in a pause, a laugh for one. `SpeechFinder` keeps it from the same listening, so it is
a `TalkHearing` that `planPauses` can ask. The plan carries the talk of everybody who is heard
through speed, ramp, reverse and compound clips to the timeline, and a pause is where all of them are
silent for as long as somebody asks for, less the room beside the words. It says as well who is cut:
the clips that talk, the pictures and sounds linked to them, and a second camera, which is known by
the words in its own sound (`isSame`). Everything else, music and cutaways, stays whole.
`takeOutTime` (`ops.ts`) takes all the pauses out at once, in one pass over the timeline and not in
one ripple for each, which an hour with a thousand pauses needs. Music in the same recording as the
voice is taken for speech, and so few pauses are found there; that way round nothing is lost.
`state/pauses.ts` of the editor makes one step of it. It plans anew when the step is made, on the
project as it then is, and has captions, markers, comments, the marked range and the volume points go
with the words (`withAllAlong`), also where a picture or music that stays whole lies under them.
The panel (`features/pauses/`) and the lanes show one plan, which `state/pausesPanel.ts` keeps for as long
as neither the project, nor what is known of the files, nor what is set in the panel changes. It asks for a
plan only when all the files are known (`isHeard`), since to ask begins the listening, and "Stop" gives them
up (`SpeechFinder.leave`). The pauses on a lane are part of its `LanePicture` and painted by its canvas
(`pauseMarks.ts`), and of the list only the rows in view are in the page.

**Lining up by sound.** `alignFiles` (`audio/ears.ts`) says which second of one file is which second
of another. It reads every file once, mixed to one channel, and a worker (`audio/align.worker.ts`)
takes its print (`audio/align.ts`): how loud fifteen bands of pitch are, 64 times a second, 3.5 MB for
an hour, kept for as long as the file is the same. The comparing goes in two steps. The first cuts the
shorter print into pieces, looks for each in all of the longer one by how sounds begin, and adds up
what all pieces say for every place, along the one drift of the clocks on which most of them agree.
That goes through another microphone, another level, echo, noise as loud as the voice and other sample
rates, and is right to a look. The second reads six seconds of the sound itself in up to sixteen places
from end to end and lays the waves over one another, every pitch counting alike, whatever its level.
The places are added up along every line two clocks can give, so that what each of them says too softly
is heard in all of them together, and the line is then drawn through each: right to a tenth of a
millisecond or so. An hour against an hour takes a worker five to ten seconds.

It is meant to be right or not to say anything. Strangers have nothing in common that stands out of
chance, a jingle that comes twice and a loop give two places that are as good (`twice`), one song on
two occasions agrees in a part of what should be alike (`partly`), and all of that is a `Doubt` with the
likeliest place beside it. A recorder that was stopped for a while gives two runs, a few lost
milliseconds make it `uneven`, and long notes in an echo, of which the waves say nothing, are `rough`.
Files that have nothing in common with one another are lined up by way of a third that has.

`planAlign` (`alignPlan.ts` in the core) makes edits of that: one clip stays, the locked one, one with
a picture or the longest, the others go to the first whole frame of their place, and what is left of
a frame goes into `sourceIn`, picture and sound alike. Whatever finds its track taken goes to another
(`separateClips`). Clocks that run apart are placed by the middle of what they have in common, and with
`speeds` each clip gets the speed that keeps it together with the others to the end.
`state/lineUpSound.ts` of the editor asks for it, makes room in front when something began before the
timeline does, and has the words for what was not done.

**The beats of a song.** `findBeats` (`audio/ears.ts`, the arithmetic in `audio/beats.ts`, in the same
worker) listens to a file once. A hundred times a second it takes how loud each band of pitch is, and
where many grow louder at once something begins. How far apart beginnings come again gives the tempo at
every second, along a way that may wander or jump to another tempo. Along that way the best chain of
beginnings is looked for, which goes evenly over beats on which nothing is played, and of the chains half,
twice and three halves as fast the one is taken that is most like a beat. A pause of the band has none.
A bar begins where chords change and the bass is heard; where that is not clear by several times the
error, nobody is told a bar. Speech, applause and noise repeat nothing after a beat and give no beats.
Whether a song has 75 beats a minute or 150 is a matter of taste, so that is what can be changed.

The beats are in the project, with the file (`Asset.beats`: whole milliseconds, and which of them begin a
bar), 2 to 3 kB for a song. Everybody has the same ones, also who has not got the file yet, and what somebody
has put right is right for all; browsers decode one file a few milliseconds differently, so beats that every
device found for itself would be other cuts. A build from before does not show them and loses nothing, so
no layout goes with them. `doubleBeats`, `halfBeats` and `barsFrom` (`beats.ts` in the core) put them
right without listening again, `clipBeats` (`beatPlan.ts`) gives them as frames of the timeline through
speed, ramp and reverse, and `planToBeat` moves the cuts between clips onto them: every so many beats
counted from where the bars begin, or each cut to the nearest beat. Pictures get any length, films what
their files have. The music stays, and what follows on the track, linked sounds and titles go along.
`state/beats.ts` of the editor makes steps of all that, and `beatCommands.ts` the commands and the menus. The
lines on a lane are painted by its canvas (`beatMarks.ts`), and what snaps goes by the same list: a beat that
has no line at this zoom is nothing to snap to, and a cut, a marker or the playhead within reach comes first.

**Captions from a text.** Nobody recognises words here: a text that somebody has is laid along what is said.
`readScript` (`captionText.ts` in the core) breaks it into words, in languages with and without spaces, and
gives each a length by its syllables and what can come after it: hardly a pause within a sentence, often one
at a comma, nearly always one at its end. Names in front of what they say are left out, sounds in brackets
take no time. `saidIn` (`pauses.ts`) parts the speech by every pause of a fifth of a second, over a noise as
well, where `talkIn` closes them because the soft end of a word could be hidden there. `captionsFor`
(`lineUp.ts`) then looks for the likeliest way to share the words out over these stretches, going by how
fast somebody speaks around each of them, and adds up all other ways for how sure a line is of its place
(`sure`). The lines are made last, when the pauses are known: up to two rows of 42 letters, broken where the
sense allows it and not in front of a long pause, at a speed that can be read, for a second at the least where there is room.

That is right for somebody who reads the text aloud: half of the captions within 0.04 seconds and nine of
ten within 0.2, by made-up speech in nine languages. It is not for somebody who speaks freely (one in five
to one in three more than a second off) or adds whole sentences (nearly half), because what is said and not
written pushes the rest along until a pause of the right kind puts it straight. So it says _lined up roughly_,
and putting right is part of it: `shareOut` takes captions of which some are certain, leaves what lies before
the first of these and lays the rest along the speech anew. `tappedAt` turns a key pressed while the film
plays into the beginning of the words it was meant for, with which nine of ten are within 0.15 seconds
whatever way somebody speaks. Every line has the time of each of its words (`words`), as a recogniser would
give them, so one could take the place of the line-up later. `state/textCaptions.ts` of the editor makes
one step of each of these, on a track of its own, and says what was left out and what is uncertain. The times
of the words go into the document with the caption (`saidWords`, `TextProps.words`), and one that is moved
gets new ones. Captions of a file have none, and their own times are right: when one of them is moved or
tapped, those behind it stay. An hour of speech takes seconds to go through, so all of this is written as
steps (`Steps`), which `inPieces` of the editor does ten milliseconds at a time. What the project was asked
for at the beginning is asked for again at the end, and if it is another by then the steps begin anew.

What is in doubt is known to nobody but the browser that made the captions. `state/captionBar.ts` keeps every
step with the captions that it put, moved and doubts, and adds up those that are not undone, so Undo brings a
doubt back and Redo takes it away again. It ends with the track, with the timeline that is open and with the
project. `captionCommands.ts` has the commands, `features/captions` the window and the line under the picture.
While somebody taps along, that line takes the space bar, Backspace, Enter and Escape before anything else
gets them, unless a field, a menu or a window is open.

**The master.** What the tracks add up to goes through the project's fader and through one
`MasterChain` (`masterChain.ts`), which is a limiter and a measure in one. It looks 5 ms ahead for
peaks, those between two samples included, and turns down before they come. Music and speech stay
within a tenth of a decibel of the ceiling; noise that has all pitches in it, such as applause, can
go over it by more than half a decibel between two samples, which is why the ceiling is 1 dB below
full scale and not at it. The limiter is on in projects from before as well. A mix that stays under
the ceiling comes out as it went in, to the bit, 253 samples later at 48 kHz. In a preview it runs in
an audio worklet (`audio/master.ts`, `audio/master.worklet.ts`), a script of its own in the build,
and the volume at which somebody listens lies behind it, so that it has no part in the limiting nor in the meters. An export passes
each of its chunks through the same class (`Mastering`, `audio/mastered.ts`) and leaves out what the
limiter holds back at the front, so sound and picture stay together; a preview counts it into the
latency of its clock instead. A page without worklets, and one on which the script does not come
within 1.5 s, plays without a limiter, and `Player.limits` says so. It is never put in while
something plays. Two things to know when you test: `renderAudioChunk` gives the mix before the
master, and Chromium lets go of a filter that has no more input at a moment that differs from one
render to the next, some −70 to −78 dB down.

**How loud it is.** `WeightedEnergy` (`loudness.ts`) is the weighting of ITU-R BS.1770, and
`integratedOf` its two gates, over energies of a tenth of a second. The chain hands those out while
it counts, which is while a preview plays forwards at normal speed, and `Player.loudness()` keeps the
log of them. For the loudness of a whole video that nobody has played, `measureMix`
(`audio/measure.ts`) renders the mix and keeps a `MixProfile`, the peak and the energy of each
millisecond. `profileThrough` works out from it what any place of the fader and the ceiling would
make of it, limiter and all: for an hour in about 40 ms the first time and 5 to 30 after that, more
only where the limiter never rests. `faderFor` looks for where the fader has to be for a target, and
`soundsTheSame` says whether a profile still holds after an edit.

**Retimed sound.** A clip on a speed ramp, and a sound clip that keeps its pitch at a speed between
10 % and 1000 % other than 100 %, is retimed. The mixer decides that once for each voice, when the
clip's file is open (`AudioGraph.feed`), and from there on plays the voice as a clip at normal speed
(`Voice.as`: speed 1, no ramp, its in point at the stream time at which the file reaches the clip's
in point) over the stream, the file's sound on the clip's own clock (`Retimed`, `audio/retimed.ts`,
built from core's `timeMap`). Everything the mixer does for a file read at one speed then runs as it
is: a clip that plays backwards reads its stream forwards and plays it backwards, and in an export
the stream is what `AudioRuns` carries from chunk to chunk, so the file is decoded once and retimed
once. The gain envelope, the pan and what is reported of lost sound stay with the clip itself. A
clip without a ramp that does not keep its pitch never comes this way: `Voice.as` stays null and the
lines that were there before there were ramps read the clip itself (`e2e/engine-ramp.spec.ts` mixes
such clips with the two fields and without them and holds the difference to 0). Keep pitch at
exactly 100 %, and at one speed under 10 % or over 1000 %, is such a clip: beyond what the stretcher
is made for the pitch follows the speed. A change of the switch or of the ramp while playing
restarts the mix, as a change of speed does (`structuralKey`).

`scheduleBuffer` plays a buffer in one of three ways, and a retimed voice takes them as a clip at
normal speed does. A stream at the mix's sample rate is played sample for sample, the voice as a
whole on the sample nearest its place. A stream at another rate is converted (`convert`): each
output sample computed, band-limited, at its exact place. And where a preview does not convert
(`converting`: while shuttling, and beyond the step up to which the kernel has all its lobes) the
buffer source plays the stream at the matching rate itself: shuttling at double speed, a retimed
clip's stream plays at twice the rate, an octave up, like every other clip, whether or not it keeps
its pitch.

Second `t` of the stream is second `map.media(t)` of the file. The stream has the sample rate of
the file's decoded sound and is handed on in buffers of 4096 samples that lie on one grid counted
from second 0 of the stream, whatever is asked for. A sample of the stream is a function of its
position: of its own index, of the map and of the file's samples around its place, and of nothing
that was made before it. So the chunks of an export, the sound after a seek and the two halves of a
split are pieces of one stream and meet without a seam, and neither a chunk nor a seek has any
state to carry over or to rebuild.

Where pitch follows speed (`Reader`), each sample of the stream is read at its own place on the map
through a band-limited kernel chosen for the speed at that moment, out of a family of four kernels
to a doubling of the speed (`kernelNear`, `audio/resample.ts`; fifteen serve a tenth of the speed
to ten times). Unit tests hold a tone read along a ramp between a quarter and four times the speed
to nothing else above −90 dB (−80 dB up to ten times), and a click to within half a sample of where
the map puts it.

Where pitch is kept (`Stretcher`, `audio/stretch.ts`), the stream is made of grains of 20 ms under a
Hann window, one every 10 ms, each taken unchanged from near where the map puts it, at the place
where it best continues the grain before it (WSOLA). Left to itself that chain of choices would run
from wherever it began. So the stream is made in blocks of 200 grains, two seconds, and the first
grain of every block, its anchor, lies exactly on the map: the chain begins anew at each anchor, and
what it is off by on arriving at the next is taken out again. Where the sound repeats itself, one of
the eight grains before the anchor can lie nearer the anchor by that much, or by part of it, and
continue the grain before it as well by the measure it was placed by: then it does, and the grains
after it with it (`step`), a step of whole periods where there is a tone. What is left is slid out
along the block, most of it where the grains are quiet or unlike each other. That is what makes a
sample a function of its position, and it sets the bound on sync. A grain's centre plays media
within 15 ms of its place on the map, and exactly on it every two seconds, so nothing builds up. A
grain plays 20 ms of the file at the file's own speed, so what sounds at a moment of the timeline
can differ from what the picture shows by up to `(15 ms + 10 ms · |1 − v|) / v` at speed `v`: 15 ms
at 100 %, 12.5 ms at 200 %, 40 ms at 50 %, 90 ms at 25 %. Without Keep pitch the sound is in its
place to the sample.

Two grains overlap at every sample, in shares that add up to one. Two grains that follow one another
in the file therefore give the file, and no sample of the stream is larger than the larger of the
two it is made of. Two grains that are unlike add up in power, and nothing makes up for it: steady
noise comes out up to 1.2 dB low with a ripple at the rate of the grains of up to 2.5 dB (the tests'
bounds; 0.3 to 0.9 dB and 0.5 to 1.9 dB measured between 50 % and 200 %). One gain for all that
sounds in such a junction would ripple a tone under the noise and lift samples above the highest of
the file. The other bounds, each a unit test in `packages/engine/test/stretch.test.ts`: over a long
stretch a tone keeps its frequency to 0.3 Hz + 0.11 % and its level to 0.1 dB with nothing else
above −40 dB; a tone of 1 kHz with a burst of 5 ms every half second in the other channel, which at
125 % lies on every anchor, stays within 0.3 Hz in every quarter second at 80 % and 125 %, and so
does the last block of a tone whose file ends on that block's last sample (slid out over the block,
the 5 ms between such a burst and the map would be 2.5 Hz, in block after block); at 22.05 kHz,
where a grain has half as many samples to be placed by and half a sample to the grain is 0.23 % and
not the 0.11 % of 44.1 and 48 kHz, a tone of 1 kHz with such clicks beside it or over it stays
within 0.3 Hz + 0.23 % in every quarter second and within 0.3 Hz + 0.11 % over the whole; slowed to
half speed a click of a millisecond is played at most three times within 35 ms; at 150 % and 200 %
fewer than six in ten such clicks are lost between two grains (30 % and 46 % measured, for clicks
that come at no multiple of the grains: of a click every half second all can be lost), while a burst
that takes 8 ms to die away never is: it keeps an eighth of its height or more, and its energy is
3 dB down in the middle case at 200 % and 15 dB at worst.

The work runs on the main thread, ahead of the playhead, where the mixer's conversion runs. The
file is decoded forwards and the stretcher makes one block at a time; a preview gets a turn between
decoded buffers (`AudioGraph.turn`, which also ends the read of a voice that has been stopped), and
an export passes none. Guards in the unit tests hold the processor time of a second of stereo to
that of two seconds of a reference filter for stretching and of five for reading at ten times the
speed, and a first block to that of four (`packages/engine/test/cost.ts` has the reference, and why
the clock is not what is read); in the browser one stereo voice at 200 % measured 8 to 13 ms for
each second of sound. A stretched voice is first heard when the block it starts in has been decoded
and chained, which needs the file decoded to that block's far anchor: up to two seconds of the
stream on, twenty seconds of the file at ten times the speed. A clip that plays backwards is read
to its end before any of it is scheduled, as all reversed sound is.

**A change of format on the way.** A file's decoded sound can change sample rate or channel count.
The stream is then two series of buffers, each on the grid of its own rate and silent where it has
no sound, and the second begins before the last buffers of the first; the mixer adds them up.
The last buffers of the first series, which are complete only with the end of their sound, are marked
(`isFollowed`): `Run.read`, out of which the chunks of an export are handed their buffers, reads on
past them at the end of a chunk to what the second series has for it, and keeps of both what the next
chunk still hears. Every buffer without that mark lies wholly in front of the new sound. The first
series runs on behind the change for as far as its sound reaches, with pitch following a kernel's
reach of 1724 samples of the file, which is 0.7 s of a clip at 10 % and 24 kHz.
Most often the change is the decoder's and not the file's: on the first read of a file in the page's
life the WebCodecs decoder can give a few buffers in one format and hand over to the browser's own
decoder, which gives another, and from then on every read of the file is decoded by the browser's
own from its first buffer (`Sound`). So a read that meets a change of format before it has given a
buffer closes its decode and begins anew, once, as a read that knows the new rate
(`Retimed.buffers`): after a hand-over it is one series in ascending order, sample for sample the
buffers every later read of the file gives. What the decode that was given up had reported as lost
goes with it, and the decode that follows reports its own losses.

Two series remain where the change is there again on the second decode (two recordings joined into
one stream), and where it is met after a buffer has been given. A read gives its first buffer once
the file is decoded as far as that buffer reaches: 4096 samples of the stream with pitch following,
a block of grains with pitch kept. Where a read begins before the file that is next to nothing. A
voice that converts asks a kernel's reach before what it plays (`around` in `AudioGraph.feed`), so
for a clip that starts on its file's first sample, in a mix at another rate than the file declares,
the first buffer is the one in front of the file, and it is complete once the first of the file's
sound is decoded: 32 to 125 samples of it with pitch following, 27.5 ms with pitch kept. `Sound`
hands over at once only where the WebCodecs decoder gave nothing behind one pre-roll into the file
(`soundFrom`), and that decoder can have given the first packet of the file's sound by then, or a
packet of priming that begins before time zero and ends after it. The first read of such a clip in
the page's life is then two series. Nothing is lost to that, in the preview or in an export; around
the change they are not, sample for sample, what one decoder gives.

**The same sound however a render is cut up.** `e2e/engine-ramp.spec.ts` renders retimed clips in
the chunks of an export, whether the chunks share a decode or each decode and retime for themselves,
split in two, trimmed and trimmed back, and moved by a whole number of samples, and holds each to
the samples of the one render it came from within a millionth of full scale (3e-8 measured; 8e-12
for a file at the mix's rate, which is what a clip at normal speed differs by too).

Decoded sound reaches the mixer, an export and the waveforms through `Sound` (`audio/sound.ts`),
which wraps Mediabunny's `AudioBufferSink`. When the WebCodecs decoder fails, decoding starts again
behind the packet that stopped it, further on each time it fails at once and a bounded number of
times; what lies between stays silent, and the mixer's `AudioProblem` says how much was lost
(`lost`), from where (`at`) and what the decoder said (`cause`). Where the decoder gives none of the
file's sound (what it gives in front of it, the encoder's priming and the packet it needs to get
going, does not count), has used up its starts, or would start beyond what a read asked for, AAC
goes to the browser's other decoder (`audio/adts.ts`): the track's packets, 128 at a time behind the
three that lead up to them, through `decodeAudioData`, cut into one buffer per packet at the
packet's time. Plain AAC-LC above 24 kHz goes as an ADTS stream, once the browser has placed a
built-in test stream to the sample. Everything else (HE-AAC v1 and v2, AAC-LC at 24 kHz and below,
and plain AAC-LC where the test stream is not placed) goes as an MP4 file of its own
(`audio/mp4.ts`). That file carries the track's AudioSpecificConfig as it is, is timed in samples at
the rate the stream decodes to (twice a core of 24 kHz or less unless the config says there is no
band replication), and has an edit that leaves out the three packets in front. A stretch is used
only when it comes back with exactly the samples of its packets, or exactly those less the three in
front (a browser that follows the edit); anything else is not used. A hand-over that fails leaves
the WebCodecs decoder to go on as it would have. Which decoder a file is on is remembered per asset
for as long as the page lives and forgotten with `MediaLibrary.invalidate`. A clip that plays
backwards keeps the sound that did decode when its decoder stops: what could not be given is then a
stretch at the clip's start, and is reported as one.

**A page too busy to decode as fast as it plays.** The browser's `AudioDecoder` takes one packet at
a time, and begins the next when the page has been told of the one before. A page whose every frame
takes longer to draw than a frame lasts comes to it once between two frames: one packet a frame, 20
ms of Opus for 30 to 100 ms of playing, however fast the decoder is. A voice that is once behind the
playhead would then never be heard. So the pump watches a voice of a preview that is behind
(`AudioGraph.leftBehind`). Where it still is 0.15 s later, and the page had fewer than 20 turns
meanwhile, was held for most of that time by something other than the sound, and the voice is not
about to catch up, it begins anew from the playhead, and from then on that preview's sound is
decoded by a worker (`audio/offpage.ts`, `audio/offpage.worker.ts`). Being late is not enough: a
voice whose file is still on its way from the server, or one of so many that decoding them is all
the page does, would only be later for having to begin again. For the same reason a voice whose file
is still read from the server is not begun anew at once: the worker, which has to ask for the file
once more, gets ready beside the page's decoder and takes over only if the voice is still behind
when it has the sound. A decoder takes some twenty turns of the page to give its first buffer, which
on a page that takes 400 ms over each frame is eight seconds. So a voice that has nothing yet to be
judged by begins anew as well, if its file is on this device and every look at it for a second, two
at the least, found the page as short of turns. The worker opens the file for itself and reads it
with the same sink over the same decoder, up to four seconds ahead of what the page has taken, and
the page gets what was decoded meanwhile many packets at a time. The worker is started when it is
first needed and stopped when the last file it has read is closed. A preview that keeps up never
starts one, a render never does, and where the browser gives a worker no decoder, or the worker
cannot open the file, the page goes on by itself. What a decoder fails on is handled by `Sound` the
same way whichever of the two decodes.

**A voiceover on a page that is busy.** The browser hands over a microphone's sound at the same
pace, in pieces of 10 ms, and lets go of what is not read within a tenth of a second: a page that
draws without a pause lost from half of a take to nine tenths of it. So a worker reads the
microphone (`audio/capture.ts`, `audio/capture.worker.ts`) and passes the pieces on, 0.2 s at a
time, and what it has passed on waits for the page. The worker reads before the take begins and is
told when it begins and ends, so that neither end of it is lost; `VoiceRecorder.stop` waits for the
last of it. Browsers that hand no sound to a worker record through Mediabunny's
`MediaStreamAudioTrackSource`, which on them loses sound only while the page stands still for longer
than a buffer or two of 85 ms.

A recording can end before anyone stops it: the microphone is unplugged, or writing the file fails.
The recorder then finishes the file with what it has and hands it over with the reason
(`VoiceRecorder.onError`), and `endTake` in `state/commands.ts` puts it where a take that was stopped
would go. Leaving the project does the same (`keepVoiceover`).

In the preview the mixer's reports reach the editor through `Player.onAudioProblem`. The timeline's
media cache keeps them by clip and kind, a stretch or the rest (`TimelineMedia.heard`,
`features/timeline/soundLoss.ts`). Each is kept as a place in the clip's file, found on the clip's
own clock (`mediaAt` there, `frameOfMedia` back), so it follows the clip when it is moved, slipped,
played at another speed or put on a ramp, and however often the mixer says it again (it does on
every play) it is one mark. It is let go when the clip goes, is of another file or is turned round,
no longer plays the place, or when its file is read anew (`TimelineMedia.refresh`). What is lost
inside a compound clip is kept with the clip it was lost in, and every compound clip that plays the
place is marked with it. Sound of which nothing decodes is a fault of the file instead
(`DecodeFault.sound`, with the decoder's `cause`) and is not also kept by clip. Which of the two it
is, the file's waveform finds out, since it reads all of the file: a clip of which the preview heard
nothing decode waits for it (`TimelineMedia.heard`, `WaveformCache.done`), and is marked only if
some of the file's sound decodes. Normalise loudness reads through `Sound` too, so it measures what
plays. Of a clip on a ramp it reads the stretch of the file the clip covers (`sourceSpan`), as the
file has it: it does not measure the stream.

The player's master clock is the audio clock, offset by output latency and by what the limiter holds
back, so picture follows sound.
Playing waits up to 0.3 s for the audio context to run, so that both begin on the frame that is seen.
If it is not running by then the player uses a monotonic clock and hands over cleanly when it starts,
and does not wait again before it has.
Five seconds after the last sound the player suspends the context (`restSound`), which lets go of the
audio device. Whoever needs it without a delay calls `wakeSound` first: a voiceover does so before it
begins to record, or the take would lie late against the picture by as long as the device takes. If
the device still is not there when the recording runs, the picture does not wait for it (`play` with
`atOnce`).

## 4. The editor (`apps/editor`)

- **Session** owns everything that exists while a project is open: documents, their copy in IndexedDB
  (see "What is stored on this device" below), the sync providers, presence, media storage and the
  player. It also knows which server the project is on (see "A server for each project" below).
- **Local state** (selection, zoom, tool, panels, the drag preview, which compound clips are open)
  lives in a small Zustand store and is never synced.
- **Commands** (`state/commands.ts`) are the single implementation behind the keyboard, menus,
  buttons and the command palette.
- **The open timeline is a path** (`seqPath`, `state/sequences.ts`): the compound clips gone into,
  outermost first, each with the clip it was opened through and with the playhead, the marked range,
  the scroll and the zoom of the timeline that was left. Going in puts the playhead on the frame the
  clip was showing, or at the start of the contents when it was not on the clip. Coming back
  restores the range, the scroll and the zoom. The playhead stays on the frame that was looked at
  inside when the clip shows it. Otherwise it goes back to where it stood, and so it does for
  someone who had it off the clip and has not placed it inside. The store is told which sequence to
  show (`ProjectStore.look`), and everything that reads the project follows. When an open compound
  clip goes, `followSequences` comes back to the main timeline and says why. When it is there but no
  clip shows it any more, it stays open, and a notice says that changes are not shown. Following
  someone goes to the timeline they have open and then to their frame.
- **A compound clip says when its sound is missing, and does not add it by itself.** One made of
  pictures has no sound clip, and somebody who puts sound inside later changes nothing on the
  timelines that show it. The picture is marked there instead (`missesSound`), and “Add its sound”
  (`addCompoundSound`) makes the sound clip on a track with room. Neither happens when the sound
  plays already, unlinked or inside another compound clip, because it would then be heard twice.
- **The window decides how large the panels are, and a splitter overrules it.** `arrange`
  (`features/editor/arrange.ts`) works out from the window, the shape of the film and the workspace
  where each panel stands and how large it is: a pure function, so every size can be tested without
  a browser. It has five forms: three columns (`three`), an upright film over the whole height at
  the right (`tall`), two columns with the library as a tab (`two`), and for very small windows and
  phones one panel at a time under or beside the picture (`one`, `beside`). Which form it is goes by
  the window and the film alone, never by a splitter or a workspace. What a person drags is stored
  as they set it, per form and workspace (`panels` in `state/ui.ts`), and fitted to the window each
  time, so sizes made on a large monitor still show every panel on a laptop and come back when the
  window grows; whatever was not dragged goes on following the window. The page has one grid for all
  forms (`gridOf`), and the viewer and the timeline keep their elements from one form to the next,
  so the player plays on while a window is made smaller.
- **The right-hand column has tabs** (`Dock.tsx`, `dockTabs.ts`): the panel the workspace is for and
  the comments, and in small windows the library and the timeline as well. Only the open tab is
  drawn. What has to outlast that is kept elsewhere: how far a panel was scrolled in `places.ts`, a
  begun comment in the drafts of the session, the zoom of the timeline in `state/ui.ts`. Commands
  open a tab with `cmd.showPanel`, never by setting the state themselves. The list of captions is a tab
  as well, in the workspace Edit and only while the open timeline has captions (`listsCaptions` in
  `state/captionList.ts`). When the last one goes, the inspector is there, and an undo brings the list back.
  In a window for one panel at a time it gets no tab: it lies over the inspector and leads back to it. A
  phone has none. Which comments somebody has seen is kept on their device (`features/collab/unread.ts`), since nobody else needs to know.
- **A phone is not a small window.** `isPhone` (`features/share/device.ts`) asks for a finger and a small
  screen, and `data-phone` on the page says so to the styles. Only a phone is offered less: `wide` on an
  entry of a menu leaves it out there, the workspace is always Edit, and there are no handles on the
  picture. A window of a computer that is as small has the forms of the arrangement and everything in
  them. Fingers on the lanes are heard first by `features/timeline/touch.ts`, on tablets too: a swipe
  moves the view, a tap is a click, and a finger that has rested on a selected clip is let through, so
  that from there on it is the same drag as that of a mouse, with the same snapping and the same step
  of undo. A finger has no key to hold: `Select several` in the menu of a held clip makes every press a
  click with Shift for as long as something is selected (`state/selecting.ts`). Safari on an iPhone never
  sends a `contextmenu`, so `ui/hold.ts` makes one for a finger that rests, wherever it does: whoever has
  a menu offers it from `onContextMenu` alone, and what the press had begun hears a `pointercancel`. A drag
  or a control that acts on `pointerdown` has to give back there what it did. Full screen is the
  picture alone on the page (`alone` in `state/ui.ts`), because an iPhone has no other.
- **The frame of a zoom** (`features/viewer/ZoomFrame.tsx`, `state/zoomFrame.ts`) is of this person alone and
  not in the project until “Zoom here”. It is drawn from `placeWithin`, which is where the zoom will go, and
  not from where the pointer is. While it is there the handles of the clip are away and a press on the
  picture is for the frame. It waits while the film plays or the playhead is beside the clip, and is over
  when the clip is gone or another one is selected. What came of it is played once (`Player.playWay`).
- **The handles of a mask** (`features/viewer/MaskHandles.tsx`) are there while the section “Mask” of the one
  selected clip is open: the section says so while it is on the page (`state/maskInView.ts`). The clip has none
  meanwhile, only its outline, so a press has one meaning. They show the mask of the frame on screen, as the
  compositor gets it, and write through `setClipValues` like the rows beside them, so a drag sets a keyframe
  where there are some. `BoxHandles.tsx` knows nothing of masks: it is any box that lies on the picture of a
  clip, and `boxOnPicture.ts` reckons in pixels of the picture as it is laid out, where the box has right
  angles however the clip is stretched, turned or mirrored.
- **A bar gives up its parts one after the other.** The top bar, the row under the picture and the
  one over the timeline say in the page which part goes at which stage (`data-goes`, `data-words`,
  `data-comes`), and `useBar` (`ui/bar.ts`) goes up the stages until nothing runs over. It measures
  the bar itself, so words, names and the number of people count without a table of widths. No React
  state hangs on it: what was measured would change what is measured. The menu under the three dots
  asks as it is opened what is left out, so each command is there once.
- **A track nobody has given a height has the one that suits the window.** `laneHeights`
  (`features/timeline/layout.ts`) shares out what the timeline has, and nothing of it is written to
  the project: a track of the usual height counts as one that nobody sized. Everything that draws or
  asks what is under the pointer gets the same `heights`. While somebody holds an edge or a clip the
  heights of that moment stay (`held`), or lanes would move under the pointer.
- **The track heights of someone who may not edit are preferences** as well, per project
  (`laneHeights` in `state/ui.ts`); an editor's are part of the project. They leave with a project
  deleted from the device (`forgetLaneHeights`, called by `deleteLocalProject`), from storage at
  once, since the next save keeps what it finds stored for projects its tab did not size.
- **Dialogs, the palette, menus and popovers are a stack of layers** (`ui/layers.ts`). The topmost
  layer gets every key before anything else in the page, a modal one makes what is beneath it inert,
  and the editor's own shortcuts stand down while any layer is open. A command chosen in the palette
  runs once the palette is out of the page and within the same key press, so a dialog it opens finds
  the keyboard where the palette was called from, and a file chooser is opened by the person's own
  press as far as the browser is concerned.
- **A row's label names its controls.** `Labelled` and `LabelText` (`ui/core.tsx`) make a row of a
  panel or a form: the kit's fields, sliders, selects, switches and segmented controls inside it
  take their accessible name from the row's label unless they are given one, so a property is named
  once, where it is drawn. `ui/labels.ts` holds the wording of frame sizes and colour modes for
  every place that shows them.
- **A row of buttons is one stop of Tab** (`useOneStop` and `useToolbar` in `ui/toolbar.ts`,
  `ButtonRow`, `Chips` and `Segmented` in the kit). The arrow keys go along it only when the keyboard
  came there itself: after a click on Split the right arrow is the next frame. The parts of the
  window carry `data-part`, and F6 goes from one to the next (`features/editor/parts.ts`), also out
  of a field, which is why `handleKeyFirst` hears it before the field does. When the window or the
  workspace puts the panels elsewhere, `cmd.keepKeyboard` lets the keyboard go on in the same panel,
  or at the button that plays where that panel is no more: its arrow keys are the film's until Tab is
  pressed.
- **What is said has the words of what is shown.** A slider with a unit or a scale gives its value
  through `spokenValue` (`ui/spoken.ts`), and what belongs to a track is named with it
  (`trackSays`), so that no two controls of a panel have the same name. `e2e/access.spec.ts` counts
  both, and holds the tree of the three workspaces.
- **One thing has one word, and one colour one meaning.** Words that are out, and what took their
  place, are a list in `apps/editor/test/wording.test.ts`, which reads every string of the sources,
  the readme and the guide. The kinds of clips are named by `KIND_NAME` (`timeline/describe.ts`), the
  access of a person by `accessBadge` and `accessNotice` (`state/access.ts`), a list with nothing in
  it by `NoMatch` (`features/search`). What lime, amber, red, green, blue and violet stand for is said
  at the head of `packages/design/tokens.css`; anything else that has to be told is grey.
- **Contrast themes** (`forced-colors`) have a sheet of their own, `styles/contrast.css` for the kit
  and `features/editor/contrast.css` for the editor. The system takes away shadows and grounds,
  which is what edges, pressed buttons and chosen segments are made of here, so the sheets draw them
  as outlines, which take no room: nothing has another size in them. What is colour itself keeps it.
- **What is smaller than 24 pixels takes the press on 24** (`.hit` in `styles/ui.css`). Two of them
  stand at least 24 pixels from middle to middle, since the later one would have what they share.
- **Focus is handed on, not dropped.** A control whose own action removes it (Close with its panel,
  Delete with its card) would leave the keyboard on nothing. `handFocus` (`ui/layers.ts`) says where
  it goes instead, for people working from the keyboard; a pointer press decides about focus by
  itself. A button that waits for what its own press began is not switched off meanwhile, which
  would drop the keyboard the same way: `busy` on the kit's `Button` (`useBusy` for a button of
  another kind) keeps it in place, says that it is at work and takes no press. A key that is down as
  the work begins or ends is spent (`spendKeys`), so that the repeats of a held Enter do not start
  the work again once it is done; Space, which presses a button as it comes up, is refused as it
  goes down. The kit's `Button` shows nothing that turns while it is busy, because over a dialog's
  live backdrop blur whatever keeps moving has the whole page composited again for every frame.
- **Keys meant for a field that is gone reach nothing** (`ui/strayKeys.ts`). Someone else can
  delete the title a person is typing into, lock its track or put it into a compound clip. The
  keyboard then falls back to the page, where the rest of the word would be shortcuts that cut and
  delete. So these keys are held until the person shows that they mean something else: a press of
  the pointer, `Esc`, `Tab`, a key with `Ctrl`, `Alt` or `⌘`, a function key, another field. Space
  and the arrows change nothing in the project and work again after a second without typing. A
  field the person closed themselves holds nothing back.
- **Two tokens are about more than colour.** `--panel-pad` is the one distance between a panel's
  edge and its content, so rows, tiles and cards of every panel start on the same line.
  `--line-control` is the edge of a control that has nothing but its edge to be told by (an empty
  field, the chosen segment): it holds 3:1 against the surfaces around it, which the hairlines do
  not.
- **The timeline** is DOM for clips (so hover, selection and drag feedback are just CSS) with one
  canvas per lane underneath for filmstrips and waveforms. Only clips near the viewport exist in the
  DOM, and of those only the ones that are at least eight pixels wide. Narrower ones are bars on the
  canvas of their lane (`laneBars.ts`), with the middle of their file's poster, their waveform, and
  the marks of selection, faults and other people. Which clip the pointer is on is therefore asked of
  `clipUnder` (`layout.ts`) and not of the DOM. A bar has an element while the keyboard is on it, and
  when it lies on a wider clip that would take its presses; it is moved and selected by it, and there
  is nothing on it to trim, to fade or to change a transition by. A lane is painted anew only in the
  stretches where two pictures of it differ (`lanePainter.ts`), and a thumbnail or a waveform that
  arrives paints the clips of its file. Scrolling is a transform on one element; the playhead is
  moved outside React.
- **Work that takes a while** and was asked for with a press goes through `work` (`state/working.ts`), one
  at a time, and ends when the project is left. A panel that shows it itself says so by `useWorkHere`. Else
  it is in the bar over the timeline (`WorkInBar.tsx`), which gives it up after the slider of the zoom
  when it gets narrow (`ui/bar.ts`), and tells `holdInBar` whether it has it on the screen. Only when neither has
  it is there a notice, so it is never in two places. What is mostly done within a tenth of a second and only
  takes long in a long film (`soon`, `state/pieces.ts`) is work from then on, and not before.
- **A drop is decided in one place.** `features/timeline/landing.ts` takes the project and what is
  dropped (clips, copies of them, a file, a compound clip, a title) and returns the edits, the clips
  they replace, the words for beside the pointer or the reason why nothing can be dropped there. The
  lanes ask it at every step of the pointer for the preview and once more for the commit, so what is
  shown is what is done. A drop goes in between where it begins on a cut (`cutsOn`), and with ripple
  editing on wherever something is in its way; Ctrl or ⌘ asks for the other. On the main picture track
  the beginning of every shot counts as a cut, also behind a gap; on another track only where two clips
  touch, because room is made in the whole film. `cutToSnapTo` draws what is held to a cut by its
  beginning, unless its end is nearer to it and the gap in front has room. Sound alone, with no picture
  in the hand and linked to none, goes by a rule of its own (`state/soundAlone.ts`): without ripple
  editing it makes no room in the film and replaces nothing. Where its place is taken `soundTrackFor`
  names another track, passing over those that are locked, muted, or carry the sound of the film;
  `changePlaces` puts pieces that are moved to a cut on their own track in another order; and Ctrl or ⌘
  replaces. `landing.placed` says where the clips that are held come to lie then, which is what the
  others in the project are shown. The plus, a paste and Duplicate ask the same functions. `state/makeWay.ts` clears what is
  replaced: the sound of a picture that goes is cleared with it, and `cmd.sayReplaced` names what is
  gone, with an Undo that takes back that step or nothing. Files from the computer have no length
  while they are held (the browser tells only their types), so their place is kept as a `Spot` and
  judged again once they are imported. They replace nothing, and their clips are part of the import's
  step (`openStep`). Paste and “+” clear the way through the same `makeWay` and name what is gone the
  same way. The source monitor goes through `landNew`: `state/threePoints.ts` works out the place, the
  piece and the track from the marks and the selection, and asks for an insert or an overwrite by
  name (`between`), since a place between two marks is nearly always a cut. A picture without sound
  that it lays into a shot leaves the sound of that shot alone. The sound would then be linked to two
  pictures, so it is cut where the second one begins, and each picture has the sound it starts.
- **A playhead at rest may stand past the end**, up to `playheadLimit` (`packages/core/src/query.ts`),
  and nothing may take `frame <= sequenceEnd` for granted. The end itself is the frame after the last
  one; whoever draws or looks up a picture there goes through `pictureFrame`, which gives the last
  one. `keptPlayhead` says where the playhead stands once the timeline has become shorter.
- **A gap is a clip with nothing before it.** `state/gaps.ts` finds gaps, and the selected one is kept
  as the id of the clip that comes after it (`selectedGap`), so it follows that clip and goes when
  somebody fills it. Any other selection lets go of it. `gapsLeft` compares two projects, and
  `cmd.offerToClose` offers to close what a delete or a trim has opened on the main picture track,
  or a drag that took a shot to the end of its row.
- **What is out of sync is worked out, not stored**: `driftOf` (`state/inSync.ts`) compares which
  second of the shared file each half of a pair shows at the same frame. `transitionRepeats` in the
  core counts the frames of a transition that a file is too short for.
- **A drag holds a clip, not a frame.** Somebody else may move, trim, lock or delete what is being
  dragged. Every gesture on the lanes counts from where its clip is in the project now, is planned
  again whenever the store changes, and ends as Escape ends it, with a sentence, when the clip is
  gone, its track is locked or the person may no longer edit (`features/timeline/holding.ts`). What it
  says beside the pointer meanwhile is put into words in one place, `features/timeline/trimLabel.ts`,
  and the keys that slip and slide have the same words read out.
- **The lanes are drawn through the clip's map.** Which media a pixel of a lane's canvas shows is
  worked out apart from the drawing, in `features/timeline/laneTimes.ts`: `tileTime` is the second
  of its file a filmstrip tile shows, `tileStep` the spacing its thumbnail is asked in,
  `columnRange` the stretch of its file a clip's sound runs through under one pixel column, and
  `loadedEdge` the place on the clip where the analysed part of its file ends. For a clip on a speed
  ramp these are the clip's own maps, the ones the renderer and the mixer play it by. A tile shows
  `sourceTimeAt` at the fractional frame it begins on, and its thumbnail step is chosen for the
  media that one tile covers, so a slow stretch is asked for near pictures and a fast one for few. A
  column from `u0` to `u1` frames into the clip covers `[mediaAt(u0), mediaAt(u1)]`, and
  `[mediaAt(D − u1), mediaAt(D − u0)]` in a clip of `D` frames that plays backwards, which is where
  the mixer plays that sound; media before the file or beyond it has no peak. A clip at one speed is
  drawn by the arithmetic the canvas had before there were ramps, expression for expression:
  `apps/editor/test/lane-times.test.ts` holds a copy of it and compares with `Object.is`, so a
  project without ramps paints the pixels it painted.
- **What is drawn of a sound is what is heard.** `state/crossfades.ts` reads crossfades from the core
  for whoever shows them: `crossfadeState` is what the bar on a cut (`CrossfadeBar.tsx`) draws and
  says, and `asHeard` the clip without the fades a crossfade covers, from which the lane shades and
  the handles are placed. `Shift+D`, the tile, the menu and a fade handle taken over the cut end in
  the same `crossfadeEdits`. The shading where music goes down is `duckingOnTrack`'s own line,
  carried in the picture of a lane (`laneCanvas.ts`) and compared by identity there.
- **One press decides who speaks, or asks.** `duckSwitch` (`state/ducking.ts`) makes one step of what
  `duckPress` of the core knows: which tracks go down, and which are ticked for it. Where that cannot
  tell, nothing changes, and the drawer of the track opens at the question (`ui.mixerDrawer` with
  `asks`); the tick that answers it is the step. Who speaks is guessed by what a track holds and not by
  listening, which takes a song for a voice. Listening has the last word where nobody is heard on what
  was guessed, as on shots of a street with a voice recorded apart: `heardInstead` of the core then
  takes the track somebody is heard on, at once where the files are known, else as soon as they are and
  in the same step (`duckInstead`). Captions from a text go by it as well (`heardFirst`).
- **The fader of a track with volume points moves without a render.** `useTrackVolume`
  (`features/audio/TrackVolume.tsx`) follows `player.onFrame` and moves the fader and its number by
  hand. A hand on the fader holds the frame it took hold on, so that it makes one point and no trail.
  The line across a lane (`features/timeline/VolumeLine.tsx`, its arithmetic in `trackLine.ts`) is an
  element above the canvas, as it changes with every drag and the picture of the lane does not.
  Points stand in seconds (`volumeKeys`), and a drag of one is a preview until it is let go of.
- **How loud the video is stays true to the project it was measured on.** `session.loudness`
  (`state/loudness.ts`) keeps one `MixProfile` and the plan it was made from. `isFresh` asks the core
  whether the project still sounds the same, and a number for which it does not is greyed. The fader
  and the limiter lie behind what is measured, so moving them needs no second measuring.
- **A grade goes on the clips a look goes on.** `features/color/graded.ts` says which they are and
  which of them the panel shows, by the rule of `lookTargets`; where shots are selected together with
  titles and layers, only the shots are meant. While something in the panel is held, the clips stay
  those it was taken hold of over: a film that plays on would hand the slider to the next shot. In
  this workspace the playhead goes along with a click on a shot, and the selection with stepping
  from edit to edit.
- **The ramp graph says what the points should be, and the planner plans.** The graph in the
  inspector's Speed section (`features/inspector/RampGraph.tsx`, with its arithmetic in
  `rampPoints.ts`) writes nothing: a drag of a point or a run of keys on one enters the planner
  through the section's three closures (`begin`, `change`, `end` in `SpeedSection`), where
  `change({ ramps: { [lead]: points } })` asks `speedGesture` for a gesture over whole link groups,
  commits `speedEdits` and tells the gesture its step, while a point added or removed goes through
  `cmd.setRampPoints` as a step of its own. A drag finds its point again by its place in the ramp
  at every move, so a point somebody else removes meanwhile stays removed and a drag whose own
  point is gone simply ends.
- **One search** (`features/search/find.ts`) finds things by their name, by what else people call
  them (`words.ts`, one line to a thing) and by their description, in that order. It takes either
  spelling, plurals, two words written as one or one as two, words that say nothing and those nearly
  everything is about ("cut clip") in its stride, and allows for a slip of the hand only where
  nothing was found as typed.
  `apps/editor/test/words.test.ts` fails when something new has no words, or words are left of
  something that is gone.
- **The curve between two keyframes** is the last section of the inspector and sticks to its foot
  (`features/inspector/CurveSection.tsx`, with its arithmetic in `curve.ts`), so that nothing above it
  moves when it comes. It is about the stretch the playhead stands in and has no selection of its own: a
  press on a keyframe in the timeline goes there. While a handle is held it stays with the keyframes it
  was taken hold of for.
- **A row of the inspector has a name** (`state/rows.ts`), so the palette can lead to it: “volume”
  selects what is meant, unfolds the section and puts the keyboard into the number (`cmd.showRow`).
  A numeric row is marked with the property it sets (`data-row`), and needs no more than an entry
  there to be asked for. A row of buttons is given a `name`, and the first of them gets the keyboard.
- **What a notice says of an edit stands for as long as the edit does.** `sayDone` (`state/sayDone.ts`)
  tells of the step that was just made and lets the notice go when that step leaves the history, however
  it was undone and on whichever timeline it was. Anything else that can stop being so while it is
  read gives `toast` a `watch` of its own.
- **Tiles with a picture to draw are drawn by one queue** (`features/library/drawQueue.ts`): when
  they are on the screen or nearly, one in each animation frame, the ones in the middle first, and
  not again until what they show has changed. `useDrawnTile` is all a tile needs.
- **Media** is stored in the Origin Private File System. Thumbnails and waveform peaks are
  generated lazily by priority — what is on screen now is always computed before what you have
  scrolled past. Three files of an import are read at a time and join the project in the order they
  were chosen in (`session/inTurn.ts`). The poster of a video is made of a key frame near its first
  second (`posterTimes.ts`), which decodes by itself.
- **A title is typed into on the picture, and the picture stays the renderer's.**
  `features/viewer/TitleEditor.tsx` lays a real `<textarea>` over the title. Its text is not
  painted, only its caret and selection are, and every input is written to the project at once,
  merged into one undo step, so the letters under the caret are the compositor's own and nothing
  changes when the typing ends. The field is laid out by the numbers the title is drawn by:
  `layoutText` (`packages/engine/src/generators.ts`) is the one function that measures a title
  (`rasterizeText` draws by it, `measureClip` sizes the layer by it), and `titleField` turns its
  measures and the layer's box into the field's size, padding, type size and CSS matrix. Type is
  laid out at the size it has on screen and only turned by the matrix, so the browser's caret stays
  a pixel wide in a 4K frame shown small. Canvas and field both set type with `geometricPrecision`,
  by the font's own measures at every size. The field's lines are broken by the browser and the
  title's by `wrapLines`, which follows Chromium's rules: all of them between ASCII characters
  (`breaksBetween`; a browser test compares every pair against a block styled as the field), and
  those for hyphens, dashes, the ellipsis, quotation marks and no-break spaces beyond ASCII. Like
  the browser it forgets what stood before the start of a line. Emoji, scripts written without
  spaces and currency signs count as letters. Whether a word that ends at the edge of the box fits
  is decided as Chromium decides it (`setLines`). After a space it fits by the line kerned against
  that space when the title is set from the left, and by the line without it when the title is
  centred or right-aligned. After a wide East Asian space it fits by the kerned line at any
  alignment, and after a tab never. A line that fits only by its kerned width is drawn by its own
  width but counts as no wider than the box, so the field over the title, which is as wide as the
  box, breaks in the same place. Chromium also rounds a line's width to a sixty-fourth of a pixel at
  the size the field is shown; the title, drawn alike at every size, does not follow that. The field
  starts from `all: initial`, because anything inherited (the page's font features) moves letters.
  Undo inside the field is its own (`TypingHistory`): Chromium keeps one undo history for all fields
  of a page and would go on to another field at the end of this one's. `cmd.editText` decides where
  a title is typed: on the picture when it is on show at the playhead, in the inspector's field
  otherwise.

**Offline.** The production build ships a small generated service worker (see
`apps/editor/serviceWorker.ts`): the page is network-first with a cached fallback, hashed code and
fonts are cache-first, and API calls, sockets and media range requests are never intercepted. Only
the editor's own page is ever kept as that fallback, whatever else inside the worker's reach is
opened as a page. A new version of the worker takes over the files the one before it holds, and
asks the browser's own cache before the network, so a first visit downloads nothing twice and a
deploy costs a returning visitor the files that changed.
Together with IndexedDB (documents) and OPFS (media) that makes a cold start with no network
complete. A session that opens offline keeps retrying the server with a growing delay and syncs
when it answers; only an explicit refusal (bad link, deleted project) stops it. The role a link
gave is remembered with the project, so a viewer who opens it offline is still a viewer.

**Access.** A link offers a token, and the server is the only judge of it. The session asks the
server about the token it has stored for the project and about the one the link offers, and keeps
the one that allows more: a link can add access but never take it away, and a token is stored only
once the server has accepted it. A server that is unreachable, busy or full is a state to wait in,
not an answer — the session says so and keeps knocking. While the server answers and has no place
(`SessionMeta.busy`) the top bar reads “Waiting for the server”; once it does not answer at all,
`busy` is over and the project is offline. A refusal ends the knocking. If the project
is on this device it stays, as a local copy that no longer syncs; if nothing of it is here, it
leaves the project list, unless it was made on this device. The refused link is not thrown away:
it is kept aside (`tandem.links-aside.v1` in local storage) and offered to the server again only
when the person asks (Share → Try again), when another link to the same project is being judged,
or when nothing of the project is on the device. A refusal is only what one server said at one
moment, and a link is not something its holder can get again by themselves.

A project its owner deleted is a third answer, and a final one: the server says `410` to a link that
was good, or closes the open connections with `4410`. `Session.projectDeleted` keeps what the device
holds as a local project, drops the link (it is not kept aside, there is nothing to try again) and,
on a guest's device, marks the entry (`ProjectEntry.deletedByOwner`), which its card shows as “No
longer shared”. `SessionMeta.deleted` records that answer. With nothing of the project on the
device, the “not available” screen (`Workspace` in `features/editor/Editor.tsx`) says that the owner
deleted it and offers no “Try again”, because asking again gets the same answer. “Delete for
everyone…” in the editor's menu leaves the project before anything is asked: the question is the
card's own, asked by the card as the home screen appears (`askToDeleteForEveryone` in
`features/home/deletion.ts`). So the session that had the project open is closed before the server
closes its rooms, and the owner is not told by their own editor that its owner deleted it. The
session also follows the project list: when the copy on the device has gone as well, deleted in
another tab, it stops writing and shows the project as not available, and never lists it again.

**A server for each project.** There are two kinds of editor build. One belongs to a server, its
home: the origin it was loaded from, or `VITE_SERVER_URL`. The other is the hosted editor
(`VITE_SERVER_URL=none`, `isHosted`). It belongs to none, and each shared project names the server
it is on. A build is one or the other and never both, so nothing in the first kind has to ask which
server is meant. Every address of a server is made in `session/api.ts`, by a `Server` object. There
is one such object for each address and id (`homeServer`, `serverAt`, `serverOf`), so that what one
part of the editor finds out about a server holds for all of them. In the hosted editor a link
carries the server's origin and its id (`s` and `v`, `session/links.ts`), and so does the project's
entry in the list (`ProjectEntry` in `session/registry.ts`). Both come and go with the token they
belong to.

The servers the hosted editor meets are other people's computers, so none of them is told a token
or a key before it has shown who it is (`Server.identify`). After that contact holds for as long as
a connection to it is open, or for ten seconds without one. A request that gets no answer, an
answer that is not in the server's own words and a connection that closes all end it
(`Server.lose`), and the next request asks again. So it does after an attempt at a connection that
came to nothing (`Server.roomFailed`), and a server that is shutting down does not say any more who
it is: its address is free in a moment. What remains is the time between the end of a connection
and the page hearing of it: a moment as a rule, and some 25 seconds for one that ended without a
word (`session/pulse.ts`). A request made then goes to whoever has the address, with its token.
`Server.room` hands the sync provider a function in place of an address, because it has to ask
before every connection. What such a server answers is read up to a limit and has to have the shape
that was asked for. A player element cannot ask by itself, so it is given an address there only
while contact holds (`SessionMeta.contact`). Nor can the worker that decodes sound, which has the
page ask for it (`Errand` in `audio/offpage.ts`). A file is downloaded past the browser's cache
(`Server.getMedia`): while Chromium writes an answer to it, the player's requests to the same
address wait 20 seconds. Whatever keeps the editor from a server has a name (`Trouble`), and none
of these says anything about the link: that is judged by the right server or not at all. The home
server is trusted as the page that came from it is, and nothing of this applies to it.

**The own server.** A project can be shared from the home server, or in the hosted editor from the
person's own, whose create key this browser holds (`session/ownServer.ts`). The key comes in the
link the share command opens (`#/connect`), and is kept once the server has shown its id and has
taken the key. `publishPlace` (`session/place.ts`) says where a project would go and, when it could
not, what is missing (`PlaceState`). That server is mostly on the same computer, and browsers have
begun to ask before a page from the internet may reach a program there. The editor looks up what the
browser would do (`session/localNetwork.ts`) and never brings the question up by itself. Only a
press does, and while the question is on the screen there is no time limit.

**When a server moves.** `Session.chooseServer` tries the address the project list has and then the
one the link names. Once the server with the same id has signed for the new address, everything that
is on it moves in the list at once, links that were set aside included (`registry.moveServer`), and
other tabs go there too (`Session.followServer`). A link with another id leads to another computer.
That is said, and that computer is not told anything. An invite link is made with the address the
server has at that moment (`Session.inviteLink`), and the list remembers which one that was
(`sharedAt`), which tells a link that leads nowhere any more from one that still does.

**A link to a project that is here already.** Someone can hold a project as their own copy and be
sent a link to it: their link was refused once, say. In the hosted editor joining is a question
then, because a merge cannot be taken back. With a yes the copy is first kept as a project of its
own, comments and media included (`Session.keepCopy`), and when the device has no room for that
nothing is joined.

**Publishing.** A project made on the device has an id of its own, and the server gives it another.
So publishing is a move (`Session.publish`). The project is made on the server, both documents are
stored under the new id, merged with what other tabs have stored of them. Should that fail, the
project on the server is taken back and the local one is as it was. Then the new entry goes on the
list, a note of where the project went is left (`session/moves.ts`), the old entry goes, and the
media follow. This order means that whoever hears of the note finds the project it leads to, and
whoever sees the old entry go finds the note.

**Publishing with several tabs.** Other tabs may have the project open under its old id. Each of
them hears of the note and goes after it (`Session.followMove`): it stops writing to the list,
merges what it alone has into the new place, and opens the project there. When the device has no
room for that, the new session gets it from the memory of the page (`carryDocs`). Three Web Locks
keep the tabs out of each other's way. `tandem.publish.<id>` lets one of them publish at a time, and
one that had to wait finds the note and makes no second project. `tandem.move.<id>` lets one of them
move the files. `tandem.open.<id>` is held by every session for as long as it has the project open,
and the old copy is deleted by whoever gets that lock alone. That happens ten seconds after the move
at the earliest (`deleteMoved`), because a browser can take a few seconds to put the new list on the
disk. If the tab is closed before, the next start finishes the move (`sweepLeftovers`): it brings
over what is there under the old id only, and leaves everything as it is when there is no room for
it. On a page over plain HTTP there are no such locks. The old copy then goes after the ten seconds,
and the note at a start an hour or more later.

The project list is one value in local storage that every tab writes, so each change is made to the
list as storage has it at that moment (`readNow` in `session/registry.ts`). A tab that has not heard
of a move could still bring the old entry back, so an id with a note is left off as long as the
project it leads to is on the list. And the tab that published puts the new entry back for two
seconds should another tab's list lack it (`registry.insist`), because it holds the only link the
owner has.

**What is stored on this device.** Each document has a database of its own, and `DocStorage`
(`session/docStorage.ts`) writes every change to it as one record. It is laid out as y-indexeddb
lays it out, which wrote it before, so old projects open and an older build can still read new ones.
The library was given up for three things that a project without a server depends on. A write that
fails is known: `kept` is `failed` until the whole document has been stored after all, which is
tried every few seconds. So is one that has not come to an end after ten seconds, or a database that
has not opened after four while there is something to store. A database that does not answer is not
an empty one: `isRead` stays false, the session shows a screen in place of the project
(`SessionMeta.unread`), and what comes late opens it. A shared project is opened from its server
meanwhile, and one that has been deleted there stays on the list until it can be read here. And a
tab can read what another one has added since (`readNew`). `DeviceCopy` holds the two documents of a
project together. `isUnkept` says whether a failure matters to the person: it does not while a
server has everything. That goes by what the server has confirmed (`SyncProvider.behind`) and not by
the connection being open, for one that has died without a word stays open for a while. A change
that has been on its way for less than five seconds is not spoken of, or the notice would come and
go with every one, and nor is a server that has yet to answer where nothing was done in this tab
(`Session.owing`), or it would come with every opening. A project that is left gets its last changes
stored first (`finish`), and a toast says so when that comes to nothing.

**Media on this device.** An imported file is played from where it lies and copied into OPFS in the
background (`MediaStore.import`). The queue is one for the page, the smallest file first, and a file
smaller than the one being written goes beside it. Until its copy is written, a file is at stake
(`unsaved` in `session/mediaStore.ts`), whichever project is on the screen, and one that found no
room is tried again every minute. A `File` is only an address, and what it leads to can go: the
original is moved while it is copied, or the browser clears the device. A copy that was complete is
used also when the original has gone since; one whose original was written to meanwhile is
`changed`, and is told of. So the store reads a byte of a file before it hands it out
(`readChecked`), and looks for the stored copy, then for the server. A decoder that fails on a file
has the same asked (`MediaLibrary.doubt`). A copy that cannot be read is fetched from the server anew,
three times at most (`FETCHES_MAX`), and the file is streamed after that. A part that cannot be read
while the rest can (`session/steady.ts`) is asked for three times in a row, and then neither copied nor
uploaded until somebody presses **Try again** (`partUnread` in `MediaStatus`, `MediaStore.readAgain`). An
upload reads each piece before it sends it: a request whose body fails on the way ends as one does that
has lost its connection, and somebody's own server would be taken for gone. The asset says so too
(`Asset.partUnread`), for the others are not to wait for a file that does not come, also when whoever
has it is not there. A file that is nowhere any
more is `unreadable`, which is said apart from one that has not arrived. What went wrong with the files
of an import is gathered before it is said (`session/unstored.ts`), so that a full device gives one
notice and not one for every file. A file that takes the place of another counts as an import for as
long as it is read (`Session.whileRead`): publishing waits for it, and leaving the page asks. What a clip refers to is in use, also when the list of
files no longer has it: such a file stays on the device, and `LostAssets` puts it back on the list
when somebody deleted it while somebody else placed it. Files that nothing refers to are deleted as
a project opens, unless another tab has it open (`openInOtherTabs`).

**Two tabs with the same project on this device.** Without a server the tabs of a browser keep each
other in step (`session/tabs.ts`). A tab stores its change and then says on the BroadcastChannel
`tandem.project.<id>` that there is something new. The others read the new records from the
database. So every change is written once, and a message that is missed costs nothing, as the next
one brings both. A file that is still being copied is lent: the `File` itself goes over the
channel, and the other tab finishes the copy if the first one is closed. A tab that crashes says no
goodbye, so each one holds a lock `tandem.tab.<client>`, and whoever has heard from it waits for
that. What comes from another tab is not an undo step of this one. Where it takes away what was
selected here, or puts another project in its place, that is told as this person's own doing
(`Session.isFromTab`). A project on a server does not do any of this, since its tabs meet there.

**The bin.** A project that is only on this device, one without a token, is not deleted when somebody
deletes it: its entry on the list gets `binnedAt` (`registry.putIntoBin`), and everything else stays
where it is, under the same id. So bringing it back moves nothing and can lose nothing, and a link the
server refused is still set aside for it. `registry.get`, `list` and `snapshot` leave such entries out,
and every screen goes by those. Whether files may be deleted is asked of `registry.has`, which knows
both: a note of an earlier deletion or move never takes a project out of the bin. `session/bin.ts` says
what goes: 30 days after the deletion, or after the last change if a clock was wrong in between, the
entry is only marked (`dueAt`), and it is deleted at a start of the editor a day after that at the
earliest. So nobody who comes back after a long while finds it gone, and no clock that is wrong once
deletes anything. Two starts at the same moment, or a start and somebody who presses “Bring back”, are
kept apart by the lock `tandem.open.<id>`, and a project that any tab has open stays. When a write finds
no room, `makeRoom` (`session/roomHere.ts`) deletes what was deleted first, as much as is missing and
nothing where all of the bin would not be enough, and the write is tried again. The copies of what a
server has do not ask for that. An open tab whose project goes to the bin stores its last changes there
and shows where the project is (`Session.isBinned`), and so does the address of such a project: it
does not come back by itself. A project with a token is never binned, and an entry in the bin that gets
one is on the list again.

**Deleting a project that is open.** `deleteLocalProject` takes the project off the list, leaves a
note (`session/deletions.ts`) and deletes the files once it gets the lock `tandem.open.<id>` alone.
A tab that has the project open sees it leave the list and asks whether to keep it
(`SessionMeta.offDevice`), and so does one that is reloaded meanwhile, which finds the note. A
project that is on a server goes on from there without asking (`SessionMeta.leftDevice`): what is
done in it is at stake while the server is out of reach. Is it deleted from the server as well,
nothing is left of it, and the tab asks only where it has changes that never got there
(`Session.owing`). “Keep it” puts it back on the list and stores it anew, and whoever then gets the
lock finds it there and leaves its files alone. The note lets the next start finish the deletion
when no tab was left to do it.

**Leaving.** Whoever has something under way that a page takes with it says so to `guardLeaving`
(`session/leaving.ts`): a change that is not stored, an import, a recording, an export, an upload.
The page has one `beforeunload` handler for all of them. Going to another screen is asked about only
when that loses something (`features/editor/leaveProject.ts`): an export, or changes that no device
and no server has. For these the word of the server counts to the last change
(`SyncProvider.settled`), and goes on counting when the connection is lost after it. So whoever
leaves right after one waits for it, a second and a half at most, and is asked only when it does not
come. Copies go on in the background, and a recording is ended and kept.

**The hosted build.** `pnpm build:hosted --url <address>` (`scripts/build-hosted.mjs`) makes one
folder that any host of plain files can serve: the website, the hosted editor under `app/`, the
share command as a single file and the two scripts that fetch it. The address is built into all of
them. On `main`, once the tests have passed, CI puts it on GitHub Pages. Three things are different
on such a host.

- It sends none of our headers. The page carries its Content-Security-Policy in a `<meta>` tag
  instead (`apps/editor/hostedPage.ts`). Both ways of saying it start from one list
  (`packages/core/src/pagePolicy.ts`). The hosted editor's also lets in every `https:` and `wss:`
  address and `localhost`, because that is where the servers are. A tag has no Permissions-Policy, and
  cannot say who may frame the page: the editor looks for itself, and in a frame there is only a link
  that opens it in a tab (`features/home/Framed.tsx`).
- It knows no routes. Every screen of the editor stands behind the `#` of one address, which also
  keeps tokens out of what the browser sends to the host.
- All project pages of one GitHub account share an origin, and with it the cache storage. The name
  of the service worker's cache holds the path it works for, and a worker reads and deletes only its
  own. The host also has browsers keep every file for ten minutes, the page included, so the worker
  asks for the page past the browser's cache, and keeps it for offline use only if it names files of
  the worker's own build.

**Not saving.** A connection can be open and the work still not reach the server: the document has
reached the size the server allows, the server has no memory for more, or one change is more than
it takes in a message. The server ends such a connection with close code `1009` and says why first.
`SessionMeta.notSaving` then holds the reason as a sentence for the person (`session/saving.ts`
words it), the top bar reads “Not saving to the server”, and the connection, which would only send
the same thing again, tries once a minute instead of at once (`SyncProvider.patient`). The changes
stay in the local document meanwhile. The notice is withdrawn when a connection has synced and
stayed open for five seconds with nothing left to send. A document the server holds more of than
it loads is found out over HTTP (`docs` in `GET /api/projects/:id`), since a refused upgrade tells
a browser nothing; with nothing of the project on the device that is the “not available” screen,
because an empty document is not the project. For the same reason the editor stays on its opening
screen until a shared project the device holds nothing of has synced once (`Workspace` in
`features/editor/Editor.tsx`): on first opening a link, and after a copy the server would not take
has been thrown away.

**A project that needs a newer build.** The server closes the connection to the project document
with `4426` when the document is written in a layout this build does not read (see "Editors of
different builds" above). Trying again would get the same answer until the page is loaded again
with a newer build, so `SyncProvider` stops for good (`outdated`, `onOutdated`), as it does for a
deleted project. The session files the reason like any other for which the work does not reach
the server (`SessionMeta.notSaving` is `NEEDS_NEWER_VERSION`, said once as a notice): “This project
needs a newer version of Tandem. Reload the page.” The top bar then reads “Needs a newer version
of Tandem”. What the device holds of the project stays open, and what is made there stays on the
device until a newer build opens it. With nothing of the project on the device it is the “not
available” screen. Comments keep syncing, because the review document is the same in every layout.
The copy on the device can be of a newer layout itself, when a newer build has worked on it in
another tab or before. It is then shown and cannot be edited (`ProjectStore.newer` above), and the
top bar reads “Newer version: view only”.

**Replacing a project.** Restoring a version and replacing the open project with a file both go
through `Session.replaceProject`, the one place that swaps everything a project holds: it keeps
what is known about uploads, follows a change of frame rate (comments, playhead and range move
with it) and files the whole thing as one undo step. Restoring a version of a shared project first
has the server save the present state as one, and does nothing when that fails. What the server saves
is its own copy, so both saving and restoring wait until it has the last changes (`whenSettled`).

**Upload flags.** `uploaded` on an asset is what tells everyone else that the file can be fetched,
and the document can be behind the server: a version from before an upload finished brings the
asset back unflagged, and so does undoing its removal, while the person who has the file may not be
around. A session that may edit therefore asks the server once (`HEAD …?probe`) about each file
that is neither on its device nor flagged, and sets the flag when the server holds it. The flag can
also be ahead of the server: media that nothing referred to for long enough is cleared away there,
and an asset can come back later than that. A session that may edit takes the flag back when the
server answers `404` for the file (`Session.serverLacks`); whoever still has the file then uploads
it again. `Session.publish` clears every flag in the copy it publishes.

**Media transfers.** An import joins the media pool, and the document, as soon as the file has been
probed: the file serves the asset from memory while its copy is written to the device behind it.
Uploads and downloads go through one queue that runs two of each at a time, most urgent first —
which leaves connections free for the range requests the preview streams with — and tries a failed
transfer again by itself, at growing intervals. An upload advances for everyone by what the server
has taken, so its requests begin at a megabyte and grow to eight only while the line is quick
(`session/pace.ts`).

**The source monitor is a second player.** A file is looked through by another `Player`, whose project
holds nothing but that file at its own size and rate (`sourceProject`). So every step is a frame of
the file, and what is seen and heard is what the timeline will show: rotation, colour, damaged
stretches, proxies. A `<video>` in its place misses a frame here and there at 50 fps, and is up to half
a second beside the file's own time where the picture begins after the sound. One player serves every
file that is opened, on one canvas that is put back into the page each time
(`Session.attachMonitor`). That is no matter of tidiness: a browser gives out a limited number of
graphics contexts and takes them back from the oldest, so a new canvas for every file ends with the
timeline's picture going black. Closed, it holds a project of 16 by 16 pixels, and the last file open
for the case that it is wanted again.

Which of the two pictures is meant is decided in one place (`state/seen.ts`). The commands that play,
step and mark act on `seenPlayer()`, so the keys, the buttons and the palette need not know. The menu
of the ruler and the markers mean the timeline whatever is seen and say so (`on: 'line'`). The keys
that do something else over a file are a table of their own (`MONITOR_KEYS`). As soon as one player
sounds it stops the other, and `Session.hush` stops both. The marks of a file are kept in seconds
(`ui.sourceMarks`), because its frame rate can be corrected later; the monitor's player gets them as
frames and never hands them back.

**Two pictures while a cut is trimmed.** A roll, a slip and a slide show both sides of what they change
(`state/pair.ts`), and one player and one canvas do it: `Player.showPair` makes the canvas twice as
wide, and the compositor draws into its left half and then into its right one. Each side is a project
of its own that holds one clip, without its fades and transitions and without what lies on the tracks
above. The clip has another id there, because decoders go by the id: one decoder asked for the first
and the last frame of a clip in turn would never have both. One `prepare` names the layers of both
sides and those under the playhead as well. What is not named is let go of, and the timeline would
have black places afterwards. The canvas changes its shape only when there is something to be seen on
both sides, and `PlayerState.paired` tells the viewer of it at that moment, so nothing black is shown
on the way there. The playhead stays where it is.

The home screen deliberately does not import the engine, so it loads in a fraction of the editor's
bundle; the editor chunk is warmed in the background while you choose a project.

## 5. Testing strategy

| Layer   | What is checked                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Where                                                                                                                                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model   | timecode, keyframes, every edit operation, the clock of a speed ramp, compound clips (operations, frames, the sound plan, several people at once, random sessions from fixed seeds), CRDT convergence, per-user undo, hostile input                                                                                                                                                                                                                              | `packages/core/test`                                                                                                                                                                                                                              |
| Server  | auth, roles, sync, persistence across restart and torn logs, resumable media, versions, connection limits, deleting projects and versions, the sweep of unused media, who is kept out by the layout number, identity and create key, one server to a data directory, a disk that is full, files that are damaged, a clock that jumps, a data folder that is moved, a server that is killed, the share command against stand-ins for the tunnel and the downloads | `apps/server/test`                                                                                                                                                                                                                                |
| Engine  | all shaders compile and draw, geometry and colour, frame accuracy, HDR code values, memory held, context loss, title wrapping, sound that will not decode, sound along a speed ramp and at kept pitch, compound clips against the clips they were made of, a project from before compound clips against its stored picture and schedule, exports inspected with ffprobe and ffmpeg                                                                               | `e2e/engine*.spec.ts`, `packages/engine/test`                                                                                                                                                                                                     |
| Editor  | the parts that are plain functions: panel layout, layers and focus, access, the transfer queue, timing, shortcuts, the service worker, the title field's geometry, the typing history, the ramp graph's arithmetic, what the lanes draw where; the uploader against a real server; links, servers that are not who they say, connecting, moving to another id                                                                                                    | `apps/editor/test`                                                                                                                                                                                                                                |
| Product | mouse-driven editing, reload persistence, panels and dialogs from the keyboard, files that are damaged, cut off or refused, export, multi-user sessions with roles, typing into titles, deleting, speed ramps, compound clips, pages of an older build, the hosted editor with servers that move, end or are somebody else's                                                                                                                                     | `e2e/editor.spec.ts`, `e2e/collab.spec.ts`, `e2e/text-edit.spec.ts`, `e2e/delete.spec.ts`, `e2e/odd-files.spec.ts`, `e2e/ramp*.spec.ts`, `e2e/compound*.spec.ts`, `e2e/schema-gate.spec.ts`, `e2e/servers*.spec.ts` and the other specs in `e2e/` |
| Build   | the production build in a browser: the site, its menu and notices, the editor under `/app/`, security headers, service worker, no network; the free site as GitHub Pages serves it, and on it sharing from start to finish with the real command, through a stand-in for Cloudflare                                                                                                                                                                              | `e2e/smoke` (`pnpm test:smoke`), `e2e/hosted` (`pnpm test:hosted`)                                                                                                                                                                                |

The engine tests run through a bare "lab" page (`apps/editor/lab.html`) that exposes the engine
without the editor around it. WebGL runs on SwiftShader, so the suite needs no GPU.
`e2e/picture-kit.ts` paints the pictures the tests of looks, fits and titles need, and measures what
was drawn of them.
