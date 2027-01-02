<p align="center">
  <img src="packages/design/logo.svg" width="72" alt="Tandem logo" />
</p>

<h1 align="center">Tandem</h1>

<p align="center">
  <b>A free video editor in your browser. Edit alone, or together with friends at the same time.</b><br />
  Nothing to install and no account. Open source.
</p>

<p align="center">
  <a href="https://michaell14.github.io/co-video/app/"><b>Open the editor</b></a> ·
  <a href="docs/GUIDE.md"><b>Guide</b></a> ·
  <a href="https://michaell14.github.io/co-video/">Website</a> ·
  <a href="#development">Development</a> ·
  <a href="#what-it-does">Features</a> ·
  <a href="#self-hosting">Self-hosting</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

![The Tandem editor](docs/images/editor.webp)

## Use it

**On your own.** [Open the editor](https://michaell14.github.io/co-video/app/) in Chrome or Edge and
begin. Nothing to install, no account, no cost. Your projects stay in your browser.

**With friends.** They open the project from your computer. Friends need nothing but the link.

1. Press **Share** in the editor and copy the line there. It starts a small, free program on your
   computer. This is the one for Windows:

   ```powershell
   irm https://michaell14.github.io/co-video/share.ps1 | iex
   ```

   And this is the one for a Mac and for Linux:

   ```bash
   curl -fsSL https://michaell14.github.io/co-video/share.sh | sh
   ```

2. Paste it into PowerShell on Windows, or into a terminal on a Mac or Linux, and press Enter. The
   first time it asks if it may download what it needs. Then a page opens in your browser. Press
   **Connect** there, and **Allow** when the browser asks.
3. Go back to your project, press **Share this project**, and send the link to your friends.

The [guide](docs/GUIDE.md#edit-with-friends) shows every step with pictures. It also says
[what the line does](docs/GUIDE.md#what-the-line-does), how to remove it again, and
[what to do when something goes wrong](docs/GUIDE.md#when-something-goes-wrong). Working together
every day? [Use a fixed address](docs/GUIDE.md#an-address-that-stays-the-same).

**On your own server.** One Node process or a Docker container serves the editor and keeps the
projects, so that they are there while your computer is off. See [self-hosting](#self-hosting).

Tandem is free, MIT-licensed, has no accounts and no watermark. Decoding, compositing, grading and
encoding all happen on your own machine through WebCodecs and WebGL2. As long as you do not share a
project, your footage never leaves your device. A project you share is kept by a server, which relays
edits between the people in it and has the media for them to stream. That server is your own computer,
or one you run. When you share from your computer in the usual way, what you and your friends send each
other goes through Cloudflare. The guide says [what that means](docs/GUIDE.md#who-can-get-in) and how
to do without it.

## Development

```bash
git clone https://github.com/michaell14/co-video.git
cd co-video
pnpm install
pnpm dev
```

|                      |                       |
| -------------------- | --------------------- |
| Editor               | http://localhost:5173 |
| Website              | http://localhost:5174 |
| Collaboration server | http://localhost:8787 |

Requires Node 20+ and pnpm 10. Use a Chromium-based browser (Chrome, Edge, Arc, Brave) — see
[browser support](#browser-support).

The website's “Open the editor” leads to port 5173, so the editor's dev server takes that port or
none: when it is in use, starting fails and says so. To run the editor on another port, tell the
website where it is:

```bash
pnpm dev:editor --port 5199
VITE_EDITOR_URL=http://localhost:5199/ pnpm dev:site
```

No server? The editor also works entirely offline: `pnpm dev:editor` gives you a local-only editor
with projects stored in your browser.

To share projects from this copy with other people, run

```bash
pnpm share
```

It builds everything, starts the server on your computer, gets it a web address and opens the editor.
For the address it uses `cloudflared`, and asks before it downloads that. It ends with its window.
[Sharing from a computer](apps/server/README.md#sharing-from-a-computer) has the options, and
[the guide](docs/GUIDE.md#from-a-copy-of-the-repository) says what is different for your friends.

## What it does

A real non-linear editor that runs in a browser tab, and lets a whole team cut, grade and export in it
at the same time.

### Editing

- Unlimited video and audio tracks. The size and the shape of the film can be changed at any time,
  between 1080p, 4K, 8K or vertical: the cuts stay where they are, and the clips are fitted to the new
  picture. A change of frame rate re-times the whole edit, and clips, keyframes, markers and comments keep their place in real time
- Overwrite, insert, **ripple**, **roll**, **slip**, **slide** and blade edits; magnetic snapping;
  linked audio / video; in / out ranges; J-K-L shuttle; frame-accurate stepping
- In and out points are yours alone and stay on their shots when you ripple the edit. They are kept
  on this device, so they are there after a reload; the export says how much of the film they cover
  and takes them by itself only when you have just marked both
- A clip or a file that is dropped on a cut goes in between the two clips, and what follows moves
  later to make room. The same happens wherever a shot of the film begins: at the very start, and
  behind a gap. Dropped anywhere else it overwrites what it lands on, picture and sound together,
  and a notice names a clip that is gone, with **Undo**. A picture without sound, a cutaway or a title,
  goes over the picture alone, and the voice is heard on under it. `Ctrl` held at the drop asks for
  the other of the two, and what will happen stands beside the pointer. The first thing on an empty
  timeline begins at its start, wherever it is dropped. With ripple editing on, a
  drop makes room wherever something is in its way, and the place a clip came from closes.
  `Ctrl+Shift+V` pastes and makes room
- Unless ripple editing is on, a sound by itself, a song or a voice without its picture, never moves the
  film and replaces nothing. Where the track under the pointer is taken, it goes to the next audio
  track that is free, or to a new one, and shows there while it is held. The same goes for a copy of
  it, and for one that is pasted. Sounds that are dragged to a cut between others on their own track
  change places with them, and nothing else moves. `Ctrl` replaces what is under the pointer
- The keys that move the selection replace nothing: `,` and `.` stop at the next clip, and `Alt+↑` and
  `Alt+↓` go to the next track that has room
- What is put in cuts only what is in its way: the clip under it on its own track, and what is linked
  to that. Music, a title or a picture on another track that lies across the place stays whole and
  where it is, and what begins after the place moves later on every unlocked track. Music that was cut
  there itself, by `S` for example, plays on without a hole as well, two songs with a crossfade
  between them stay together, and music that begins with the film still does when a shot is put before
  the first one
- Files are added one after another: the playhead goes to the end of what was added or pasted, and the
  viewer shows the last frame there. On a single still that is laid over the film it stays, to put it in its place. A sound that is added at the end goes under the film from its
  start, and the first picture goes over music that was there before it, both with a notice and
  **Undo**; of several files the pictures go end to end and the sounds lie under them. A video that
  is added while the playhead rests at the very start goes after the last picture too, instead of over
  the film, and so does any picture that is added at the end of music that is longer than the film. A
  still, a logo for example, goes over the start. Music gets a track of its own, apart from the one with
  the sound of the film. A playhead at rest can also stand past the end, up to ten minutes, to leave a gap on purpose. The timeline stays fitted to the window until you zoom, and `Shift+Z` fits it again
- A click takes a picture with the sound linked to it, and a click with `Alt` takes the one clip alone, whatever it is
  linked to, until you select something else. The link stays
- Cutting goes on along the take you are at: with a clip selected, `S` cuts it, or what lies at the playhead on the
  same tracks, and leaves the music whole. With nothing selected it cuts every track
- A click selects a gap between two clips and `Delete` closes it. A delete, a trim or a faster speed that leaves one
  in the picture says so and offers “Close gap”; with ripple editing on none is left. The switch is
  remembered
- **Paste attributes** (`Ctrl+Alt+C`, `Ctrl+Alt+V`) puts the look and the sound of a clip onto others:
  grade, look, effects, text style, transform with crop, flip, fit and anchor, mask, volume, pan and
  fades, and their keyframes. The text style of a title goes over without its words. “Choose which…” (`Ctrl+Alt+Shift+V`) pastes some of it, and the choice is remembered
- A clip that is out of sync with its picture or its sound says by how many frames, and “Move into
  sync” or “Slip into sync”, under “Out of sync” in its menu, puts it right
- A roll (`Ctrl`-drag on a cut) moves the cut of linked picture and sound together, and with linked
  selection switched off the cut of one of them, for a split edit
- While you trim, the pointer says by how much, how long the clip is then, and when there is no more
  of its file. Where two pictures matter, the viewer shows both side by side: the frames at the cut
  you roll, the first and the last frame of the clip you slip (`Y`, then drag), or what comes before
  and after the clip you slide between its neighbours (`Y`, then `Ctrl`-drag)
- Markers with a note and a colour, and keys to step from one to the next. Markers and review
  comments move with ripple edits, so each stays on the shot it was put on, and return when the edit
  is undone; one switch, “Markers and comments follow ripple edits” in the edit commands menu and the
  palette, keeps both where they are instead, and your in and out points
- A drag that reaches the edge of the timeline scrolls it, and the timeline's menus act where you
  click: “Add marker here”, “Close gap here”
- **Any shape of picture**: “Make the project vertical (9:16)” in the palette, or the shapes in the
  project settings, and the film is upright. What no longer fills the frame is named, and one press
  makes it do so: the clips cut to fill it, or each whole on a soft, larger copy of itself. Titles
  that would hang over the edge are made to fit, and go back to what they were with the frame. The
  first clip of a project offers its own shape
- **The picture is shown as large as the window allows.** The panels share out what it leaves, an
  upright film has the whole height of the window at the right, and in a small window the panels
  become tabs. Every size can be set by hand, and is kept for each workspace. Tracks that nobody has
  given a height share what the timeline has, and a row of buttons that is too narrow for all of
  them has the rest under its three dots
- **Keyframes on every numeric property** — transform, opacity, crop, volume, pan and every effect
  parameter — with linear, hold, ease-in, ease-out or ease-in-out interpolation chosen per keyframe.
  The keyframes of a selected clip are marked on it in the timeline, where they can be dragged, and
  `[` and `]` step from one to the next
- **The curve between two keyframes** is a small graph at the foot of the inspector while something in
  the selected clip moves: two handles to drag, six ready-made curves (Linear, Hold, Ease in, Ease out,
  Ease in-out, and Overshoot, which goes a little too far and comes back) and the four numbers of the
  curve to type. It shows the stretch the playhead is on, and a press on a keyframe in the timeline goes
  there. What starts at the same moment takes a curve over together, or one property alone that you
  choose by its name. Several selected clips take it over at once, and “Use for all” gives it to every
  keyframe. The arrow keys move a handle by a hundredth, or by a tenth with Shift, and Escape gives up a
  drag
- A clip's name, start and duration can be typed in the inspector: as timecode, with the colons or
  without them (`3000` is 30 seconds, `45` are 45 frames), as seconds (`2.5s`), or relative to where it is
  (`+12`, `-12`). So can the place of the playhead, in the timecode under the picture
- Speed changes from 5 % to 10 000 %, reverse playback and freeze frames
- **Speed ramps**: a clip's speed can change along its media. The inspector's Speed section has a
  chip for None, Custom (a level ramp to shape by hand) and seven ready-made shapes (Ramp up, Ramp
  down, Montage, Hero, Bullet, Flash in, Flash out), and for a clip on a ramp a graph of the speed,
  from 10 % to 1000 %, over the media the clip plays, with the playhead on it and marks under it for
  the seconds of the clip. A point is dragged up and down for its speed and sideways for its place,
  and snaps to 100 % and to the playhead unless `Shift` is held; a double-click adds a point on the
  curve or removes the one it is on; a press beside the points moves the playhead. Between two
  points the speed eases from the one to the other. On a ramp the Speed row shows the average and
  cannot be set; a preset or None takes the clip back to one speed
- A ramp changes how long a clip is, as a change of speed does: the same stretch of media plays,
  faster here and slower there. With ripple editing on, what follows moves with the clip's end;
  without it the clip stops at the next one, says so and offers to make room. For one clip the
  notice gives the length it plays and the length it would need, in seconds, or in frames where the
  two would read alike (“the first 120 of its 121 frames”). A drag of a point is one undo step. A
  ramp is one for a picture and the sound linked to it, whatever the linked selection, and the two
  stay in step, also as a split edit; it is refused while one of them is on a locked track
- A clip on a ramp says so on the timeline. Its chip reads “Ramp” (“−Ramp” when it plays backwards)
  and names its slowest and fastest speed when pointed at, its filmstrip shows on each tile the
  picture of that moment, and its waveform is drawn where the sound plays, wide where the clip is
  slow and close where it is fast. “Speed” in the clip's menu has None and the seven shapes with
  the present one ticked, and “Add point at playhead”, and the command palette has the same by name:
  “Speed ramp: Bullet”, “Add ramp point at playhead”. “Reverse”, there and in the
  inspector, turns a clip round and leaves its speed, its ramp and its length as they are
- **Keep pitch**: sound at another speed, or on a ramp, plays at its own pitch instead of rising
  and falling with the speed. It is a switch in the Speed section for whatever reaches a sound
  clip, an entry in a sound clip's menu and “Keep pitch: on or off” in the palette, and it works
  between 10 % and 1000 %. The first change of a sound clip's speed or ramp made from now on
  switches it on; sound in projects made before, and sound nobody retimes, plays as it did
- Titles with 13 bundled open-source typefaces, outlines, shadows, gradients, backgrounds and
  animated in / out presets; shapes, solids and **adjustment layers**. A title of the library comes
  as large as suits the frame, and a line that grows too long for it while you type is wrapped
- A title is typed into where it stands in the picture: double-click it in the viewer and the caret
  is in its text at that place, in its own type, turned and scaled as it is drawn. A new title
  starts out that way, with its placeholder selected. `Esc`, `Ctrl+Enter` or a press anywhere else
  ends the typing, and all of it is one undo step. A title in a box wraps as text does in the
  browser: at spaces, after a hyphen or a dash, never at a no-break space, and a word that ends at
  the edge stays on the line wherever the browser keeps it. Chinese, Japanese and Korean fill their
  lines, Thai is broken between its words, and Hebrew and Arabic run from right to left
- Captions: import `.srt` / `.vtt` as titles that can be edited, export `.srt` (captions only: other
  titles and lower thirds stay out of it). Captions stand where a phone leaves room for them, and one of
  two lines grows upwards. A file may be in UTF-8, UTF-16 or older letters, and captions that are shown
  at the same time stand above one another, each on a track of its own. Colours, italics and places
  that a file gives its captions are left out. They stay on the shots they are written to: a cut that
  closes takes along those it leaves nothing of, and says how many, and a shot at another speed with
  ripple editing on shows them for as long as its words take
- **Captions from a text**: paste what is said, and Tandem breaks it into captions and lays them under the
  voice, lined up roughly. It does not recognise words, so the text has to be there. It says how many captions
  may be more than a second off and goes from one of those to the next. “It begins here” puts one right and
  lines up those after it anew. Or tap along: the film plays, and every press of the space bar begins the next
  caption, where somebody begins to speak if that is near
- **One look for all captions**: select one caption, and the inspector has the switch “All 124 captions”,
  which is on. Font, size, colour, outline, box and place then change in every caption of the track, in one
  step, and a drag in the picture takes them all along. The words and the times stay each caption’s own.
  Several titles, shapes or solids are set together in the same way: select them, and what they differ in
  stands there as “—” until you set it
- **A list of all captions**: the tab “Captions” beside the inspector is there while the film has any. It has
  a line for each, with its time, to be read and corrected as one text. `Enter` goes to the next line,
  `Ctrl+Enter` splits one at the cursor, `Backspace` at its start joins it to the one before, and a click
  puts the playhead there. Several people can write in it, each in a line of their own or in the same one
- **Words as they are spoken**: a title or the captions can show the word that is being said in a colour or
  in a box, or bring the words one by one. Without times of their own the words follow their length
- **Zoom in on a place**: “Zoom” under the picture lays a frame over it. Put it on what you want to see
  larger and press `Enter`: from the playhead on the picture goes there in as many seconds as you say, and
  “Zoom back” ends it where you press it. The frame is drawn where the zoom really goes, says how many times
  as large it will be and when that can look soft, and goes on over the cuts of a recording
- **Slow moves**: a video or a picture comes slowly closer, goes away or slides to one side for as long as
  it is seen. Select a row of pictures, press one of them, and they go in turns: one closer, the next one
  away. “Still” takes the move off again
- **Several pictures on one screen**: select two to four and press “Side by side”, “Top to bottom” or “Four”,
  or put one into a corner of the other. Those that lie one after the other begin together then, with their
  sound, on tracks of their own. “Change places” lets them swap, and “Whole” ends it. A slow move goes on
  within the place each of them has
- 18 blend modes, on-canvas transform handles
- **Masks** show only a rectangle or an ellipse of a picture, or all but that, with an edge as soft as you
  like. While the section “Mask” is open the mask is drawn in the picture: drag it, pull its corners and
  sides, turn it by the handle above it, or use the arrow keys. Its place, its size and its turn have
  keyframes, so it can go along with somebody
- **Hide an area**: a face, a number plate or a password goes under blocks, a blur or a solid colour, in the
  clip's menu under “Picture”. Drag the area in the picture to where it belongs. It stays on the picture when
  the clip is moved, zoomed or cut. Other clips of the same recording that still show it are counted beside
  it, and one press hides it there too. “Hide a place over all clips” covers what lies over the film. The
  small pictures, the source monitor and the files of a shared project still show it: the editor says so
  where that matters, and asks you to look the film through before you export
- **Follow something**: a title, a picture or a shape stays beside a face, a car or a sign. Select it, press
  “Follow something…”, put the box round the thing and press `Enter`. A hidden area and a mask go along with
  what lies under them with one press, and grow as it comes closer. Where the thing was hidden or lost, the
  clip has a band on the timeline and says “Check”: one press leads to each of these places, and another says
  that it is right there. “Let it stand still” takes the way off again. Nothing is sent anywhere for it
- **Steady picture**: takes the shaking of a camera held by hand out of a video. Pans stay. It is a switch in the
  section Transform, with a slider for how much. The picture becomes a little larger so that its moving edges
  stay hidden, and the editor says by how much. A clip that is made longer afterwards says “Check” until the
  new part was looked at as well
- **Compound clips**: “Make compound clip” (`Alt+G`, the clip's menu, the edit commands menu) puts
  the selected clips, with what is linked to them, into one clip: a picture, a sound, or the two
  linked. It is moved, cut, trimmed, graded, faded and given effects like any other clip, and what
  is inside can still be changed. A double-click in the timeline or the viewer, or `Enter`, opens
  it: the timeline, the viewer and the mixer then show its inside. `U`, “Back” and the names above
  the ruler lead out again, to the timeline as you left it. A compound clip can lie in another one
- One compound clip can be used in many places. A change made inside shows in every clip of it, and
  so does a new name; the clip says how many there are (“×3”), and “Make independent copy” gives it
  contents of its own. The library lists the compound clips of the project with their length and
  how often each is used. From there one is dragged to the timeline, added at the playhead, opened,
  renamed, duplicated or deleted, and one button deletes all that are not used
- “Take apart” (`Alt+Shift+G`) puts what is inside a compound clip back on the timeline and leaves
  its other uses alone. It asks first when the clip has something of its own to lose (a grade, an
  effect, a fade), and says what looks or sounds different afterwards
- A compound clip keeps its length when more is added inside. The ruler marks as “Not shown” what
  the clip you opened leaves out; go back and trim the clip out to show it. One that was made
  without sound does not play sound that is added inside later: it is marked **Sound inside not
  heard**, and “Add its sound”, in its menu and in the inspector, puts the linked sound beside it.
  The timeline also marks a compound clip that is **Empty** (nothing is inside) or **Missing** (the
  compound clip it showed was deleted), and one that has a missing one inside
- Import says in one message what did not go well, however many files there were: how many came in,
  the name of every other file, what is the matter with it and what to do about it. Photos in
  Apple's HEIC format, camera raw, AVI, Windows Media and the like are called what they are. The
  message stays until you close it. When you leave the project while files are still read, it comes on the
  page you are on by then, and names the project
- **Record** the screen, your camera, a microphone and the sound of the computer, together or one alone,
  beside “Import” in the library: each comes as a file and a clip of its own, in step with the others, and
  a camera lies small in the corner of the screen it was recorded with. A bar shows the time and how loud you
  are, and says when nothing is heard, when something was unplugged and when the computer cannot keep up. It
  is written to the device as it comes: what a crash cuts off is offered the next time the editor opens, and
  lacks its last few seconds. In Chrome and Edge on a computer
- SVG drawings are drawn as large as they are seen, and stay sharp when they are enlarged
- A source monitor that shows and sounds a file exactly as the timeline will, frame by frame at the
  file's own rate, with a line to drag through it and in / out marks. The keys and the buttons under
  the picture are those of the timeline. What is marked is inserted, put over what is there, added on
  a free track, or dragged to the timeline by the file's name; **match frame** opens the monitor on
  the very frame under the playhead. It stays open from one select to the next, and remembers the
  marks and the position of every file it has shown
- Three-point editing: marks on the timeline say where a piece from the source monitor goes and how
  long it is. Each button says beforehand which track it writes on and from where
- The library lists the newest import first and the files of one import in the order they were
  chosen in. It can be sorted by name, by length and by the date the file has, and several selected
  files go on the timeline in the order shown
- The library has a selection like a file manager's (click, `Shift`, `Ctrl`, `Ctrl+A`, `Space`
  from the keyboard). A drag or the `+` takes the selected files to the timeline end to end. Files
  dropped from the computer onto the timeline are imported and laid down there in one step, whatever
  is edited while they are being read, and undoing that step before the last of them has been read
  ends the import. `Delete` removes files, after asking when there are several or one is in use.
  “Remove unused media…” takes out every file no clip uses, in one undoable step. A small tick on
  a file says that the timeline uses it
- Replace or relink any file; every clip follows, in one undo step. A file dropped
  on a clip with `Alt` held takes the place of that one clip's media and keeps everything that was
  done to the clip, as does “Replace selected clip with this” in the file's menu. “Show in the
  library” finds the file behind a clip, and a video can be added as picture only or sound only
- A clip says what is wrong with it where it lies: **Offline** when its file is on neither this
  device nor the server (the library and the inspector then say when it waits for the device of
  someone who is away and has not finished uploading it), **Unsupported** when this browser cannot
  decode it (**No decoder** where the browser has no decoder at all, **Needs HTTPS** on an address
  that is neither HTTPS nor `localhost`), **Overlap** when it shares frames with another clip of
  its track (its menu has “Move to a free track”). The viewer says in a line why the picture under
  the playhead is black, the inspector says it of the selected clip, and the library marks a
  file this browser cannot decode. A clip whose sound has a decoder that gives nothing is marked
  **Unsupported** as well, and the inspector says under its sentence what the decoder said. A clip
  that the preview has played without a part of its sound, because a stretch of its file would not
  decode or its decoder stopped part-way, plays on and is marked **Sound gap** or **Sound stops**,
  a warning like **Overlap**: its read-out says from when, and the inspector says it in a sentence
  with the timecode, which moves the playhead there, and the cause. The mark lasts until the clip
  no longer plays that place or its file is read anew or replaced
- A file that was cut off, as a copy that broke off is, comes in with what there is of it. The import
  says how much is missing, the library marks the file, and a clip is hatched from where the file
  ends and marked **Picture stops** and **Sound stops**
- A damaged stretch of a file costs that stretch. The last good frame is held there, and the picture
  is back at the next key frame, in the preview and in the export. The clip is hatched where the
  picture is missing and marked **Picture gap**, the viewer says it over the frame, and the inspector
  lists the places. Damage is found where a preview comes upon it. A part of a file that cannot be
  read, because the disk or the card has a bad place, is treated in the same way
- Sound is not lost at the first error either: a damaged stretch costs about 70 ms for one bad AAC
  packet, and the rest of the clip plays. AAC that the browser's WebCodecs decoder
  will not decode (AAC-LC at any rate, HE-AAC and HE-AAC v2) is decoded by the browser's other
  decoder instead, the one that plays a file in a `<video>`. In Chromium it is the same sound,
  sample for sample, in the same place
- Projects save to a portable `.tandem` file. Opening one makes a new project, from the home screen
  or the editor; replacing the open project with one is a separate command that asks first
- The home screen renames, duplicates and deletes the projects on your device. One that is only on
  this device goes to “Deleted projects” at the foot of the home screen: for 30 days you can bring it
  back whole, or delete it for good. The owner of a shared project can also delete it for everyone
  there: the server then holds nothing of it and every link to it stops working
- Search by the words you have: “slow motion”, “black bars”, “brighter” or “blur face” find what
  does it, in the library, the command palette, the shortcuts and the typefaces, with a slip of the
  hand in them too
- Per-user undo and redo, a command palette, and a complete keyboard workflow. Undo takes back your
  last edit wherever it was, inside a compound clip or out, and says so when that is not on the
  timeline you have open. A clip it brings back to a place that somebody else has taken since goes to
  another track: a notice names that, and says when a sound is louder or quieter there

### Looks and effects

- **20 looks** — finished styles from everyday to vintage and black and white, shown on your own
  picture, with one strength. Rest on one to try it on in the viewer, press to keep it, and give it
  to all clips with one press more. It lies over your grade and leaves that as it is
- **51 GPU effects** — blurs, glow, sharpen, clarity, chroma and luma keys, film grain, VHS, CRT,
  glitch, halftone, lens distortion, kaleidoscope, drop shadow, outline and more
- **25 transitions** — dissolves, wipes, pushes, cross zoom, whip pan, film burn, glitch… Where a
  clip has too little of its file beyond the cut, its last or first frame is repeated; the timeline
  hatches that part, and a notice says so when the transition is set
- Effects and transitions are plain data (a parameter schema plus GLSL), so adding one to the
  editor is a single entry in a file. The website and this list name and count them too, and a
  test says what else to edit ([`CONTRIBUTING.md`](CONTRIBUTING.md#adding-an-effect-a-transition-or-a-look))

### Colour

- 16-bit float compositing end to end
- Lift / gamma / gain / offset wheels, 12 primary sliders, RGB curves, hue-vs-sat, hue-vs-hue and
  luma-vs-sat curves, six-zone tonal exposure, 3D `.cube` LUTs
- Several selected shots are graded together, in one undo step. A click on a shot takes the playhead
  there, so what you change is what you see, and the panel says when it is not in the picture
- Waveform, RGB parade, vectorscope and histogram scopes that never stall playback
- Camera log inputs: Sony S-Log3, ARRI LogC3, Panasonic V-Log
- **HDR timelines** (Rec.2100 PQ and HLG) on a Rec.2020 working space, with 10- and 12-bit sources
  decoded at full precision and **HDR10 / HLG export**

![Colour workspace with wheels and scopes](docs/images/color.webp)

### Audio

- Per-clip gain, pan and equal-power fades (gain and pan keyframeable); per-track fader, pan, mute,
  solo, three-band EQ and compressor; live peak meters; waveforms on the timeline, drawn through a
  clip's speed and its ramp
- **Crossfades**: `Shift+D` on a cut lets one sound go over into the next while both keep their
  level, along with the dissolve of the picture above it. The tile “Crossfade” can be dropped on a
  cut as well, or a clip's fade handle dragged over it. The crossfade lies on the cut as a bar with
  its length, and its edges are dragged. Where a file has nothing left beyond the cut it is shorter,
  and the timeline shows the part that is missing. A sound that is cut off with nothing behind it
  does not click: it goes down in its last 5 ms
- **Cuts in what somebody says do not click**, however many there are: the sound goes down in the last
  3 ms before a cut and comes up in 3 ms after it. That is for sound linked to a picture and for
  tracks ticked as somebody's voice, and not where the take simply goes on
- **Music that goes down while somebody speaks**, with one press on the music or on the voice. The
  voices are listened to beforehand, on your device, so the music is down before the first word. The
  timeline shows where, and the mixer sets how far and how fast. Where Tandem cannot tell who speaks
  it asks on which tracks
- **Clear voice**: a switch and one slider that take a steady noise out from under a voice, a fan, hiss or
  the hum of the mains. Tandem listens to the recording, on your device, and says what it does to the clip.
  Music, other people, traffic, wind and echo stay. One press has it on every piece of the take, so the noise
  does not come and go at the cuts
- **Remove pauses**: Tandem listens for silence between the words of an interview and lists every pause, hatched
  on the timeline and with a tick each. Press one to hear it, untick it to keep it, then take the rest out in
  one step, with the pictures, titles, captions and markers that belong to it. It finds silence, not “um”
- **Line up by sound**: select the clips of two cameras, or of a camera and a recorder, and Tandem finds what
  both have heard and moves them to where they belong together. It says which files it is not sure of and leaves
  those where they are, and it offers to match the speed of devices whose clocks run apart
- **Beats**: Tandem finds the beats of a song and draws them on its clip as thin lines, a stronger one where a
  bar begins. What is moved, trimmed or split snaps to them. **Cut to the beat** has the selected pictures last
  one beat, two, four or eight, or end on the beat that is nearest. Half or twice as many beats, those in
  between, and where a bar begins are put right with one press. A song without a steady beat has none
- **A track's volume can change over time**: the diamond beside its fader makes a volume point at
  the playhead, and “Show the volume line of this track” in the menu of the track draws the points
  as a line across the lane, to be dragged there. The fader moves along while it plays, for a hand to
  take over
- A sound clip's level is drawn over its waveform as a line. On a selected clip the line is dragged
  up or down to set the level, a `Ctrl`-click on it makes a volume keyframe, and a keyframe on it is
  dragged like the line
- **Loudness normalisation** to −14, −16 or −23 LUFS, measured to ITU-R BS.1770 with a peak ceiling
  (the meter agrees with `ffmpeg -af ebur128` to the tenth of a LU); it measures the sound as it
  plays, through whichever decoder the file is on, and a stretch that would not decode does not
  count. A file with one channel is measured as it is heard, on both sides (`ebur128=dualmono=true`)
- **A master** at the end of the mixer: a fader, a meter and a limiter. Where the sound would go
  over full scale and distort, it is turned down for that moment to 1 dB below it, in the preview and
  in what you export. That holds for projects made before as well: the master says so once, and one
  press switches it off
- **How loud the video is**: measured in one go, without playing it, and set to what YouTube,
  podcasts or television ask for with one press, which moves the master fader as one step to undo
- **Voiceover recording** straight onto the timeline: the take lands on a free track where the
  playhead was, as an uncompressed, sample-accurate WAV. A take is kept whatever ends it: when the
  microphone is unplugged or you leave the project, what was recorded until then is in the project
- The same mixer graph renders the preview and the export, so what you hear is what you deliver

### Multiplayer

- Real-time co-editing on a CRDT (Yjs): two people can work on the same clip at once. One moves it
  while the other trims it, one types a title while the other sets its size, one drags Exposure
  while the other drags Contrast, and both keep what they did
- Live cursors, playheads, selections and in-flight drags; follow someone's playhead with one
  click. People can work in different compound clips of a project at once. You see the cursor and
  the playhead of those who are on the timeline you have open, pointing at anyone in the top bar
  says which compound clip they are in, and following them goes in and out with them. When someone
  deletes the compound clip you have open, you are back on the main timeline and a notice says why.
  Someone whose connection drops stays in the row of faces, faded, for a quarter of a minute, and is
  followed on when they are back within that time
- Everyone has a colour of their own, the same on every screen. Whoever comes to somebody with the same
  one gets another that is free, and more than ten people share
- What someone else does to the clip you are dragging, have selected or are typing in is said in a
  notice: who removed it, put it into a compound clip or took it apart, with **Show** where there is
  something to go to. A drag of it ends
- Time-coded comments with replies and resolve. A comment stays on its shot when the cut is
  rippled: whoever makes the edit moves it, for everyone, and undoing the edit brings it back.
  Deleting one can be undone from its notice or with Ctrl+Z right after it, replies and all, and asks
  first when others have replied. What you are writing is kept until the tab of the browser is
  closed, also when you go to another panel, or when the comment you are replying to is deleted
  meanwhile. Comments are a tab beside the inspector, in every workspace, and its number says how
  many are new to you
- Share links with **editor**, **commenter** and **viewer** roles, enforced by the server. For
  someone who may not edit, the inspector, the colour page and the mixer say “View only” or “Comment only”,
  and their controls and the timeline's editing buttons are out of reach. What they select is outlined in the
  viewer without the handles to move it by, and the track heights they set are their own, kept per
  project on the device
- Named versions plus automatic snapshots; restoring one is a single undoable step, and the owner
  and editors can delete a version in the version history. Before a version is restored the project
  as it is gets saved as one (“Before restoring …”); the question names who else is in the project,
  and they are told who did it. Somebody who was not connected is told when they are back, and can
  save the project as they had it as a file
- Offline-first: the editor is an installable web app that opens with no network, projects and
  media live on your device, and changes merge when you reconnect
- A project can be shared from a computer at home as well as from a server: one line starts a small
  server there and gets it a web address. The [guide](docs/GUIDE.md#edit-with-friends) has the steps
- Media syncs itself — originals upload in resumable chunks and collaborators stream them
  immediately while a local copy downloads in the background. Until a file has arrived the others
  see who is uploading it and how far it is (“Ada is uploading this, 35%”) in the library, on its clips
  and in the viewer. The export dialog says so too, and “Wait, then export” asks where to save the
  film at once and begins by itself when the file has come. A transfer the network interrupted is tried again by itself, or at once from the
  library
- The top bar says “All changes synced” only when the server has confirmed that it has them, and
  “Syncing…” before that. A connection that has died is noticed within half a minute even when the
  browser says nothing, and at once when it does: “Reconnecting…”, and after a few seconds
  “Offline” in amber, with one notice then and one when it is back
- It also says how the project stands with the server when it does not sync: “Not syncing: link
  refused” for a project whose link the server no longer accepts (Share has “Try again”), “Waiting
  for the server” while a server that answers has no place for the project yet, and “Not saving to
  the server” when the server has stopped taking changes, with the reason, such as a project that
  has reached the size the server allows. The changes stay on the device meanwhile and are offered
  to the server again every minute. Two more notes are for a page that was loaded before the server
  was updated, in a project that a newer version has changed: “Needs a newer version of Tandem” when
  the project is no longer synced, and “Newer version: view only” when it cannot be edited here
  either. Reloading the page brings the newer version
- Clips that two people put on the same frames are moved apart, and everyone who edits is told which
  clip went to which track, with **Show**. Clips whose track someone else removed are kept: a notice
  in the timeline restores them to a new track or discards them
- The home screen marks a project whose link was refused and says when the browser has no room left
  to save the list of projects. The screen that stands in for a project that is not available offers
  “Try again”, except for one its owner deleted: that screen says so, says that nothing of it is
  left on the server, and offers only the way back to the projects. A shared project that has not
  arrived on a device yet is shown as opening, never as an empty timeline, and a wait that goes on
  offers the way back to the projects

![Three people editing one project](docs/images/multiplayer.webp)

### Heavy footage

- The viewer renders only as many pixels as it shows, and steps its resolution down while playing
  if the machine cannot keep up
- **Proxy media**: one click makes a small, quick-to-seek stand-in for 4K / 8K / high-frame-rate
  clips. The preview and the timeline thumbnails read the proxy; exports always read the original. A
  video that is see-through in places keeps that in its proxy, or the browser makes none of it and
  the file's menu says so
- Sources that are drawn small are mipmapped, so downscaled 4K stays clean

### Export

- H.264, HEVC, VP9 and AV1 into MP4, MOV, WebM or MKV; PNG stills
- The sound alone as M4A (AAC), Opus or WAV, from the card “Audio only” or by typing “mp3” into the
  command palette. The card gives an M4A where the browser can write AAC and a WAV where it can't, as
  in Chrome on Linux; a format this browser can't make is greyed in the list and says why. There is no
  MP3, because browsers don't make one
- A **GIF** of up to 30 seconds, 320, 480 or 640 on the longer side, with 15 frames a second. It is made
  here, in a worker: 255 colours chosen from the whole film, a pattern that stands still for what lies
  between them, and in each picture only what has changed. The dialog says how large the file will be,
  after making a few short pieces of it to find out
- The markers as **chapters** for the description of a video on YouTube, from the menu of the ruler, the
  palette or the export dialog, where they count from the beginning of the part that is exported. The
  first is put at 0:00, with the name of the chapter that is running where the part begins; that YouTube wants three of them and ten seconds for each is said where it is
  not so
- Captions as `.srt`, and the cut itself as a CMX 3600 **EDL** for conforming in Resolve, Premiere
  or Avid
- Any resolution up to the encoder's limit (8K where the hardware allows) and any frame rate up to
  240 fps. The dialog asks the encoder about the chosen codec, size and bitrate before anything is
  rendered, in 10 bits for an HDR export, and says what it would take instead of failing after the
  file has been named
- Presets for what is wanted most: the project as it is, the web, a 4K master, a small file to share
  (720p, H.264 in MP4), the sound alone and a GIF. A size counts by the shorter side, so that an upright
  film in 1080p is 1080 wide. Two presets that would give the same file are shown as one. Where the
  browser cannot write AAC or H.264, the dialog says what the file gets instead, and which browser
  to use for one that plays everywhere
- Deterministic, frame-by-frame rendering — a slow machine takes longer but produces the same file
- Before the export the dialog lists where the picture is black: gaps, also inside compound clips,
  clips that are disabled, tracks that are hidden, and music that runs on after the last picture.
  Each has its button: close the gap, open the compound clip, end the sound with the picture, or
  export up to there. A fade, a short pause beside one and a title on black are not listed
- Media that is missing or will not decode is listed before the export starts, with what a file that
  was cut off lacks and the damage that a preview has come upon. You can export
  anyway; the result then names every clip that left a gap. For sound or picture that would not
  decode it says how much is missing (a stretch, the rest, all of it), from which timecode, and
  under the sentence what the decoder said, as text that can be copied. A file that goes from the
  device while the export runs is taken from another copy, on the device or on the server, where
  there is one
- The screen stays on while an export runs, where the browser allows it. Where it does not, the
  dialog asks you to keep the computer awake
- Streams straight to disk, so file size is not limited by memory. “Cancel export” works until the
  file is finished: only the last step, saving it where you chose, cannot be stopped. Leaving the
  project ends a running export, and asks first

### Your work on this device

- Every change is stored in the browser as it is made, and the top bar says whether it is. When the
  device is full or does not take it, a notice stays until everything is stored. In a shared
  project it comes only when the server does not have your changes either. The editor tries again
  by itself, and “Save project file” gives you a copy meanwhile
- Imported files are usable at once and are copied to the device in the background, the smallest
  first, with the progress in the top bar. Those that find no room are marked, named in one notice and
  tried again. One that is moved or changed before it is copied is said to be, and can be relinked. One
  that another program writes to while it is copied is said to be as well, as its copy may be damaged.
  One with a part that cannot be read, because the disk or the card has a bad place, goes on being used
  here. After the third attempt at the same place it is no longer copied nor uploaded: a notice says so
  and offers to replace the file or to try again, and the others see on whose computer it is stuck
- Deleted projects take up room until they go. When something you make does not fit on the device any
  more, the oldest of them are deleted for good to let it, no more than it takes, and a notice names them
- A duplicated project, or one opened from a project file, brings its media along as far as the device
  has room, and says how many files did not fit
- Closing or reloading the page asks first while something is not saved, or is being imported,
  recorded, exported or uploaded for others
- The same project open in two tabs of one browser is one project: each tab shows what the other
  does, media included, and undoes only its own steps. Deleted in one tab, it can still be kept in the
  other. A shared project goes on there from its server, and a notice says so when that is out of reach
- A project that the browser does not hand over is never shown as an empty one: a screen says so and
  opens it as soon as it is there

## Keyboard

Press `?` in the editor for the full list; it is generated from the same table that drives the
shortcuts and the command palette (`Ctrl+K`). The ones worth learning first:

|                                                 |                                             |
| ----------------------------------------------- | ------------------------------------------- |
| Play / pause · shuttle back, stop, forwards     | `Space` · `J` `K` `L`                       |
| Creep at a quarter of the speed                 | hold `K`, then `J` or `L`                   |
| Step a frame · a second                         | `←` `→` · `Shift+←` `Shift+→`               |
| Previous / next edit · start / end              | `↑` `↓` · `Home` `End`                      |
| Mark in / out · mark the clip · clear the range | `I` `O` · `X` · `Alt+X`                     |
| Go to the in / out point                        | `Shift+I` `Shift+O`                         |
| Play in to out · play around the playhead       | `P` · `Shift+P`                             |
| Previous / next keyframe of the selected clips  | `[` `]`                                     |
| Match frame                                     | `F`                                         |
| Source monitor: insert · overwrite · add on top | `F9` or `,` · `F10` or `.` · `Shift+.`      |
| Select the clip under the playhead              | `Shift+V`                                   |
| Select the next / previous clip · add it        | `Ctrl+↓` `Ctrl+↑` · with `Shift`            |
| Select everything right / left of the playhead  | `Shift+End` · `Shift+Home`                  |
| Split · delete · ripple delete                  | `S` or `Ctrl+B` · `Delete` · `Shift+Delete` |
| Ripple trim the start / end to the playhead     | `Q` `W`                                     |
| Trim the nearest edge by a frame · by five      | `Ctrl+←` `Ctrl+→` · with `Shift`            |
| Extend the edit to the playhead                 | `E`                                         |
| Transition, or crossfade, on the selected cuts  | `Shift+D`                                   |
| The speed of the selected clips                 | `Ctrl+R`                                    |
| Close the gap at the playhead                   | `Shift+G`                                   |
| Paste · paste insert (what follows makes room)  | `Ctrl+V` · `Ctrl+Shift+V`                   |
| Nudge the selection by a frame · by ten         | `,` `.` or `Alt+←` `Alt+→` · with `Shift`   |
| Move the selection up / down a track            | `Alt+↑` `Alt+↓`                             |
| Slip the selected clips by a frame · by ten     | `Alt+,` `Alt+.` · with `Shift`              |
| Slide them between their neighbours · by ten    | `Ctrl+Alt+,` `Ctrl+Alt+.` · with `Shift`    |
| Make a compound clip · take one apart           | `Alt+G` · `Alt+Shift+G`                     |
| Open the selected compound clip · go back out   | `Enter` · `U`                               |
| Marker: add, again to name it · next · previous | `M` · `Shift+M` · `Ctrl+Shift+M` or `Alt+M` |
| Tools: select · blade · slip · hand             | `V` · `B` · `Y` · `H`                       |
| Zoom the timeline · fit it · zoom to selection  | `+` `-` · `Shift+Z` or `\` · `Z`            |
| Add a title                                     | `T`                                         |
| Type into the selected title · end the typing   | `Enter` or `F2` · `Esc` or `Ctrl+Enter`     |
| Edit · Colour · Audio workspace                 | `Shift+1` · `Shift+2` · `Shift+3`           |
| Comments                                        | `Shift+C`                                   |
| To the next panel · to the one before           | `F6` · `Shift+F6`                           |
| The picture on the full screen                  | `Ctrl+Shift+F`                              |
| Import · export · export the frame as a PNG     | `Ctrl+I` · `Ctrl+E` · `Ctrl+Shift+E`        |
| Save a project file · open one as a new project | `Ctrl+S` · `Ctrl+O`                         |

`Ctrl` is `⌘` on a Mac. A few of these are narrower than their names: `Q` and `W` trim one shot,
the selected clip or else the picture under the playhead, and leave a music bed or a title under
the same frame alone; `Shift+G` closes one gap, the picture's, and the other tracks follow it. `Ctrl+R` loads the
page again, as in any browser, unless a clip is selected that has a speed, and `Ctrl+M` exports as well.
`Ctrl+Shift+D` fades the sounds of a cut into each other and leaves its picture as it is.
`Space` plays and pauses, except on a button the keyboard itself moved to (with `Tab`), where it
presses the button.

While a title is typed into, every key is text: `Space` does not play, `Delete` does not remove the
clip, and `Ctrl+Z` takes back typing, not the edit before it. `Enter` starts the typing only where
no control has the keyboard (on a button it presses the button, and on a clip the keyboard has
walked to it selects); `F2` starts it anywhere. A title that is not on show at the playhead is typed
in the inspector's field instead, and a title left empty says again what it said before. The command
palette has the same as “Type into the selected title”, and says why when there is no one title
selected that you may type into.

A text field can go away while you type in it: someone deletes the title, locks its track or puts
it into a compound clip. The rest of what you type then sets off no shortcuts, and a notice says
what happened; `Esc` or a click gives you the shortcuts back.

While the source monitor is open, the keys that play, step and mark work on the file: `Space`, `J`
`K` `L`, `←` `→` (with `Shift` for a second), `Home`, `End`, `I`, `O`, `X` for all of it, `Shift+I`,
`Shift+O`, `P`, and `Alt+X` to clear the marks. Every press is one frame of the file, and the frame
you see when you press `O` is included. `↑` and `↓` still go from edit to edit on the timeline. `,`
and `.` do not nudge then: like `F9` and `F10` they put what is marked (the whole file when nothing
is) on the timeline. `,` inserts it, on the track of the shot you have selected or else on the lowest
one: the shot that lies across the place is cut with its sound, and what follows moves later on every
unlocked track to make room, while music and titles that lie across the place stay whole. `.`
overwrites, on the same track; titles, music and what is on locked or hidden tracks are left alone.
`Shift+.` adds it on a free track and replaces nothing. The monitor stays open after each of them, and `Esc` closes it. Your marks in each
file are kept on this device.

All three go to the in point of the timeline if you have marked one, or else to the playhead. The
first picture goes over music that was there before it, from its start, unless you have marked a place
or put the playhead into the music. With in
and out both marked on the timeline, the piece is made exactly as long as that; with an out point
alone it ends there, and an insert goes to the playhead. The speed of a shot is never changed to make
it fit: a notice says what was cut off or is left open. `X` marks a shot, so that `F10` replaces it.
A shot without sound that is laid into the middle of another one leaves that one's sound as it is.

`Space` plays past the in and out points: they are for editing and for the export. `Ctrl+L` goes
round between them, `P` plays them once. An end you have not marked is the start or the end of the
timeline. “Play around the playhead” begins two seconds before it, ends two seconds after it and
puts it back, which is how a cut is judged.

You hear the frame you step to, pieces of the sound while you drag the playhead along the ruler, and
the film backwards with `J`. “Sound while stepping and dragging”, in the eye menu under the picture,
switches the first two off.

The points of a speed ramp, in the graph of the inspector's Speed section, are stops for `Tab`. On
a point, and with the pointer in the graph:

|                                                   |                                    |
| ------------------------------------------------- | ---------------------------------- |
| Speed up / down by a twentieth · by 1.62 times    | `↑` `↓` · with `Shift`             |
| Double / halve the speed                          | `Page Up` `Page Down`              |
| Slowest (10 %) / fastest (1000 %)                 | `Home` `End`                       |
| Move the point a hundredth of the graph · a tenth | `←` `→` · with `Shift`             |
| Remove the point                                  | `Delete` or `Backspace`            |
| Take the playhead to the point                    | `Enter`                            |
| Move a point                                      | drag it                            |
| Add a point on the curve · remove a point         | double-click the graph · the point |
| Take the playhead to a moment of the clip         | press beside the points, and drag  |

The graph runs from left to right in the order the clip plays, so `→` takes a point to the right and
later in the clip, also on a clip that plays backwards, where that is earlier in its file. A point
stops a hundredth of the graph short of its neighbours and at the ends of what the clip plays, and a
drag snaps to 100 % and to the playhead unless `Shift` is held. A run of key presses is one undo
step and so is a drag; a point added or removed is a step of its own, and removing one by key hands
the keyboard to the point beside it. “Add point” under the graph puts a point where the playhead is,
or in the widest gap when the playhead is off the clip or on a point, and for someone working by
keyboard the keyboard goes to the new point. A ramp keeps at least two points and holds 32 at most.

The rest of the editor is within reach of the keyboard as well:

- `F6` goes from the top bar to the library, the viewer, the panel at the right and the timeline,
  and round again, also out of a field, and comes back to where the keyboard was in each of them
- A row of buttons is one stop for `Tab`. In it `←` `→` go from button to button, `Home` and `End` to
  the ends, and in the heads of the tracks `↑` `↓` to the track above and below. After a press of the
  pointer the arrow keys are the playhead's again
- The timeline's clips are one stop for `Tab`. On a clip the keyboard has reached, `←` `→` go to
  the clip before and after it, `↑` `↓` to the track above and below, `Home` and `End` to the first
  and last clip of the track. The selection goes along, and grows with `Shift`; `Enter` and `Space`
  select the clip the keyboard is on, `Enter` opens a compound clip that is selected already, and
  `Shift+F10` opens the clip's menu. A press of the pointer gives the arrow keys back to the
  playhead
- A slider moves a step with the arrow keys and ten with `Shift`, a tenth of its range with
  `Page Up` and `Page Down`, to either end with `Home` and `End`, and back to its default with
  `Delete` or `Backspace`. A run of presses is one undo step. The colour wheels, the points of a
  curve, the tonal zones and the mixer's faders take the same keys. The splitters between the
  panels are stops for `Tab` as well, and move with the arrows, the page keys, `Home` and `End`.
  `Enter` or a double-click gives a panel the size back that suits the window
- The volume points of a track are made and gone through in the menu of its fader (`Shift+F10` on
  it), and the fader sets the one at the playhead. `Delete` removes the point that is selected. A
  crossfade is made with `Shift+D` and taken off in the menu of its clip
- The arrow keys step through the tabs of every panel
- A tooltip shows for the control the keyboard is on as it does under the pointer, and a notice
  that offers something to do (“Undo”, “Try again”) stays for nine seconds and waits while the
  pointer or the keyboard is on it
- A button that is at work on what it was pressed for (a link being made, a version saved or
  restored, a project published, the media looked at before an export) keeps the keyboard and
  takes no second press, and a key held down on it presses it once. Where the answer puts
  something else in its place, the keyboard goes on from what stands there. From “Import media” in the
  empty library it goes on to the first file that comes in

## Browser support

Tandem is built on WebCodecs, WebGL2 float render targets and the Origin Private File System.

| Browser                             | Status                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| Chrome / Edge / other Chromium 120+ | Supported. This is what the test suite runs on.                                 |
| Safari 17+, Firefox 130+            | The required APIs exist but are **untested**; expect rough edges.               |
| Phones                              | Watching, comments and plain cuts. Not tried on a real iPhone or Android phone. |

Which codecs you can import and export depends on the browser and your GPU. Tandem asks the
browser what it can really encode at the chosen size and only offers those options. HEVC and
hardware-accelerated paths in particular vary by platform. So does AAC, the sound of nearly every
MP4: where the browser has no encoder for it, an MP4 gets Opus, which some phones do not play, and
the export dialog says so.

## Self-hosting

One small Node process serves the website, the editor and the collaboration API. To share a project
now and then you do not need to set this up: [the line above](#use-it) runs the same server on your
own computer for as long as you share.

```bash
pnpm build
pnpm start            # http://localhost:8787  (editor at /app/)
```

or with Docker:

```bash
docker build -t tandem .
```

```bash
docker run -p 8787:8787 -v tandem-data:/data tandem
```

**Anywhere but `localhost`, the editor needs HTTPS to work at all.** Browsers offer WebCodecs, the
private file system, service workers, the clipboard and the microphone only to pages that came
over HTTPS (or from `localhost`). Opened at `http://your-server:8787/app/` the editor loads, shows
a black viewer, decodes nothing, stores nothing on the device and does not open offline, and says
why in a notice above every screen. (Projects are still shared and synced there; a share link has to
be copied by hand from its field.) The server
itself speaks plain HTTP and compresses nothing, so put a reverse proxy that terminates TLS in
front of it. With [Caddy](https://caddyserver.com), which gets the certificate by itself and passes
WebSocket upgrades on, this is the whole configuration (the `encode` line is what compresses the
editor's code on its way out):

```
tandem.example.com {
	encode zstd gzip
	reverse_proxy localhost:8787
}
```

Start the server with `TRUST_PROXY=true` behind it, so that clients are told apart by their own
address and not the proxy's.

Configuration is by environment variable: `PORT`, `HOST`, `DATA_DIR`, `CORS_ORIGIN`,
`TANDEM_OPEN_CREATE`, `MAX_CREATES_PER_HOUR`, `TRUST_PROXY`, `AUTO_SNAPSHOT_MS`, and the limits
below. [`apps/server/README.md`](apps/server/README.md) has what each one means, the on-disk
layout and the security model. In short: projects are protected by unguessable capability links
and there are no user accounts.

| Limit                       | Default            | Bounds                                                                                     |
| --------------------------- | ------------------ | ------------------------------------------------------------------------------------------ |
| `MAX_UPLOAD_BYTES`          | 20 GiB             | one media file                                                                             |
| `UPLOAD_EXPIRY_DAYS`        | 7                  | how long an unfinished upload is kept (`0`: for ever)                                      |
| `UNUSED_MEDIA_EXPIRY_HOURS` | 24                 | how long media is kept once neither the project nor a version refers to it (`0`: for ever) |
| `MAX_CONNECTIONS_PER_IP`    | 200                | open sockets from one address                                                              |
| `MAX_CONNECTIONS_PER_ROOM`  | 100                | open sockets on one document of a project                                                  |
| `MAX_PROJECT_DOC_BYTES`     | 32 MiB             | a project document                                                                         |
| `MAX_REVIEW_DOC_BYTES`      | 2 MiB              | a project's comments                                                                       |
| `MAX_OPEN_DOC_BYTES`        | 1 % of the V8 heap | all documents in memory together                                                           |
| `MAX_PRESENCE_BYTES`        | 256 KiB            | one presence update, and what one link shows in all                                        |
| `MAX_SYNC_BACKLOG_BYTES`    | 128 MiB            | document copies on their way to clients                                                    |

The editor can also be hosted somewhere else than the server, on a static host or a CDN. Build it
with `VITE_SERVER_URL` set to the server's address and `TANDEM_BASE` to the path it will be served
under, and tell the server who may call it:

```bash
VITE_SERVER_URL=https://api.example.com TANDEM_BASE=/ pnpm --filter @tandem/editor build
```

```bash
CORS_ORIGIN=https://edit.example.com pnpm start
```

[`apps/server/README.md`](apps/server/README.md#the-editor-on-another-origin) has the details,
among them what such a host has to do that the bundled server does by itself.

The website and an editor that has no server of its own, as at `michaell14.github.io/co-video`, are
built by `pnpm build:hosted --url <address>` into a folder of plain files. GitHub Pages can publish
them for free. The guide says
[what to press for that](docs/GUIDE.md#put-a-copy-of-the-site-online), in this repository and in a
fork.

## Testing

```bash
pnpm typecheck
pnpm test         # unit tests: model, edit operations, colour math, server, editor logic
pnpm test:e2e     # Playwright: editor + server + render engine in Chromium
pnpm test:smoke   # the production build, served by the built server, in a browser
pnpm test:hosted  # the free site, served the way GitHub Pages does it, in a browser
```

The end-to-end suite drives the real application: it edits with the mouse, exports through the
export dialog and inspects the files with `ffprobe`, connects several browsers to one project,
records a voiceover from a fake microphone, builds a proxy, exports a clip on a speed ramp and
measures with `ffmpeg` where its tone and its clicks lie, compares compound clips with the clips
they were made of, in the picture pixel by pixel and in the sound sample by sample, and compares
the picture that an HDR export hands to the encoder with its 10-bit PQ source, to within one code
value. The smoke test goes through the built product once, under the security headers and the
service worker that only a production build has. CI runs all of it on every pull request, and also
builds the Docker image and checks what the container serves. [`CONTRIBUTING.md`](CONTRIBUTING.md)
says how to run the browser tests beside a dev server and what a failed one leaves behind.

## How it is built

```
packages/core      project model · Yjs store · edit operations · frame resolver · colour math
packages/engine    WebGL2 compositor · WebCodecs decode · Web Audio mixer · player · exporter
apps/editor        the React editor
apps/server        collaboration + media server (node:http, ws, Yjs)
apps/site          the website
```

Three ideas carry most of the weight:

1. **Every edit is an operation.** Moving a clip, dragging a slider or importing captions all
   produce a list of atomic `Edit`s. Committing that list is one undo step and one network update;
   applying it to a snapshot instead gives a live drag preview. Features get undo, multiplayer and
   previews without writing any of the three.
2. **The model is flat and mergeable.** Clips live in a map keyed by id with their track as a
   field, so concurrent edits by different people merge per field rather than fighting over a
   nested list. Inside a grade, a title or an effect they merge per setting.
3. **One renderer.** Preview and export run the same compositor on the same resolved frame
   description; the only difference is whether it waits for exact frames.

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) goes through all of it.

## Honest limitations

- Tested on Chromium only (see above).
- On a phone Tandem is for watching, comments and plain cuts: select one clip or several, move, trim,
  split, delete, add from the library, undo. There is no colour, no mixer, no export, no zooming in on a
  place and no handles on the picture there. The original files are streamed, so 4K footage needs a fast
  connection. This was tested in Chromium with the size and the touch of a phone, not on a real phone.
- The names, roles and keyboard behaviour of the interface are checked against Chromium's
  accessibility tree, by the test suite. Nobody has gone through the editor with a screen reader.
  For someone who may not edit, the read-only panels are closed to assistive technology together
  with their controls, so a screen reader does not read out the values in them.
- With a contrast theme of the system the editor is drawn in the theme's colours; the film, clips,
  wheels and curves keep their own. That is tested with Chromium's forced colours, not on Windows.
- No account system: access control is by capability link. Fine for teams; not a public SaaS
  permission model.
- HDR _display_ preview is tone-mapped to SDR in the viewer; scopes read true PQ nits and exports
  are true HDR. Wide-gamut canvas output is not wired up yet.
- A speed ramp eases from point to point and holds the outermost speed beyond them: no steps, no
  handles on a point and no easing of its own for one, and one direction (backwards is the clip's
  Reverse). A ramp has 2 to 32 points between 10 % and 1000 %, a millisecond of media apart or more.
- The ramp graph shapes one clip at a time, with what is linked to it: with several selected it is
  shown and cannot be worked, and a shape, a speed or the direction is set on all of them. “Add
  point at playhead” from a clip's menu then adds to that clip, in its widest gap when the playhead
  is not on it, and “Add ramp point at playhead” from the palette adds to the one of them the
  playhead is on: with the playhead on none of them, or on more than one, it adds nothing and says
  “Select one clip to add a point to its ramp.” A point has no fields to type its speed and place
  into, the Speed slider does not scale a ramp, and the timeline draws no line of speed on a clip.
- While a point of the ramp graph has the keyboard, the editor's letter shortcuts and `Space` still
  act, as they do on every slider: such a control keeps the keys it answers (on a point the arrows,
  the page keys, `Home`, `End`, `Delete`, `Backspace` and `Enter`) and every other key goes on to
  the editor. `Space` plays, `J` and `L` shuttle, `S` splits the clip under the playhead and `T`
  adds a title, which takes the keyboard with it.
- Points of a ramp that lie beyond a trimmed edge, or beyond where the next clip cut the clip
  short, are kept but not shown, and come back when the clip is trimmed out or room is made. Without
  ripple editing a point dragged slower can vanish from the graph that way when it is let go, until
  “Make room” is pressed.
- Every change of speed or ramp rounds a clip to whole frames, and moves keyframes of other
  properties to the whole frames that now show what theirs showed. Back at the speed it had, a clip is
  as long as it was. Keyframes that a fast stretch put on one frame stay together. After a reload, or
  once the clip has been trimmed or changed by somebody else, the way back can come out a frame or a
  few longer or shorter.
- A shape needs a few milliseconds of media to hold its points apart (1 ms for Ramp up, 12.5 ms for
  Bullet, which needs most), and a clip that plays less is refused it. “Custom” on a clip faster
  than 1000 % or slower than 10 % starts the ramp at the nearest speed a ramp runs at, which changes
  the clip's length, and says so.
- Linked sound is kept in step with its picture through a change of ramp only while the two share
  frames of the timeline: a sound that begins where its picture ends is retimed by itself. Where the
  clips beside it leave it no room, one frame of the sound is left, out of step; “Make room” puts it
  back in step when its picture was cut short as well, and is not offered for a sound left so by
  itself. Two linked sounds from different files are each stretched by themselves and are not held
  to each other.
- A split edit (sound that starts before or after its picture) stays in step at any speed that is
  set on both of its clips. Reversing it parts the two, at one speed and on a ramp. With its linked
  sound on a locked track a picture keeps its speed and its direction, and the notice names the track
  to unlock. To change the picture alone, take it with `Alt` and a click, switch linked selection off or unlink the two.
- Of two people who change the speed or the ramp of one clip at the very same moment, one wins
  whole. A linked sound that starts before or after its picture can then be left where the other's
  change put it, out of step with the picture. A ramp set while someone else trims the head of the
  clip leaves the ramp with the trim's start and in point, at the length of one of the two. A ramp
  set while someone else, cut off at that moment, moves a split edit leaves the sound placed from
  where it stood before the move (0.86 s out of step with its picture, measured for a move of 45
  frames). Picture and sound that start together and are trimmed together stay in step; where the
  sound starts before or after its picture, or one of the two is trimmed alone, they can be out of
  step. Two people who drag points of one ramp at once each start the other's drag anew: one ramp
  stands, and a drag can be more than one undo step.
- A move or a trim of the head made before someone else changed the clip's ramp, once or many
  times, is still yours to undo and to redo, for picture and linked sound together: the clip goes
  back to where it was, on the ramp that stands and at the length that ramp has given it since.
  Where the sound starts before or after its picture, the other person's ramp has placed it anew. In
  the ordinary case Undo of a move then takes it along with the picture, as far from it as the ramp
  put it. It does not once the ramp has been taken off again, after a change of frame rate, where
  the move also took the clips to other tracks, after a second move when both are undone, or where
  the sound would have to begin before the start of the timeline: the picture then goes back alone,
  nothing is said, and the two are out of step until Redo (0.9 to 1.8 s measured for a move of 45
  frames). Undo of a trim of the head does not put such a sound right: measured after Ramp up and
  after Bullet it was 0.5 to 2.9 s out of step with its picture or shared no frame with it, and
  after Hero it was in step.
- Undo and Redo pass over your change of speed or of ramp, and say so, once somebody else has
  changed how fast the clip runs, where in its media it begins, or how long it is. If you made that
  clip yourself, or cut it off another, the same press does not take it away. Where two people
  have worked on the speed of a clip while one of them was offline, look at the clip once both are
  back: a trim and a speed that did not know of each other can leave it playing more of its media
  than it held, or less.
- A collaborator's tab that still runs a build from before speed ramps plays a clip on a ramp at
  its stored speed, and a trim made there writes an in point worked out at that speed; the ramp
  stays in the project.
- A shape or a speed set on very many clips at once under ripple editing is planned clip after clip
  while the editor waits: for a thousand pictures with their linked sound the plan of a shape took 6
  to 8 seconds where it was measured, and that of one speed about 3. Without ripple editing it took
  a fortieth of a second.
- Nobody has listened to Keep pitch. It has been measured, on generated tones, clicks, bursts,
  noise and signals shaped like speech and music; what follows are those measurements and the bounds
  the tests hold, and how a voice or a song comes out has not been judged by ear.
- Keep pitch plays sound in grains of 20 ms, each taken unchanged from near its place in the file;
  it does not look for transients and has no control of formants. A tone keeps its frequency to
  within 0.3 Hz + 0.11 % over a long stretch. Within any two seconds it can be further off. A grain
  is placed to the sample, so a tone whose period is no whole number of samples can be half a sample
  to the grain off for seconds on end: 0.11 % in a file of 44.1 or 48 kHz, 0.23 % in one of 22.05
  kHz. Measured on a tone of 1 kHz in a file that also has a click every half second, it stayed
  within 0.6 Hz in every quarter second at 44.1 and 48 kHz, and at 22.05 kHz it was up to 1.7 Hz off
  at 50 % and 2.3 Hz at 200 %, for up to two seconds on end.
- With Keep pitch a sustained chord is detuned by cents, and its notes lose level to what then
  sounds beside them. Measured on a fifth of 82 and 123 Hz: a note up to 13 cents off, by another
  amount every two seconds, in steps of up to 22 cents. Measured on three notes of 220, 277 and 330
  Hz: a note up to 33 cents off, and two of the three 4 to 6 dB down over the whole clip at 50 % and
  125 % (less at 80 % and 200 %), while the level of the whole stayed within 0.3 dB.
- With Keep pitch what sounds lies within 15 ms of the place in the file that the picture shows (3
  to 6 ms in the root mean square, measured on signals shaped like speech and music), and exactly on
  it every two seconds, so nothing builds up over a long clip. On the timeline that is up to 15 ms
  plus 10 ms × |1 − speed|, divided by the speed: 15 ms at 100 %, 12.5 ms at 200 %, 40 ms at 50 %
  and 90 ms at 25 %, so it stays under 20 ms from about 85 % up. Without Keep pitch sound is in its
  place to the sample.
- A click of a millisecond is played up to three times within 35 ms when it is slowed to 50 %.
  Played faster it is softened or lost when it falls between two grains: 5 % of such clicks at 110
  %, 18 % at 125 %, 30 % at 150 % and 46 % at 200 % were measured at less than a quarter of their
  height. A regular beat can fare far worse, because clicks a whole number of grains apart fall on
  the same place of every grain. Measured on a click of 5 ms every half second: at 200 %, 21 of 23
  came out 14 dB down, and with the same clicks a quarter second later in the file not one sample of
  the 24 was left; at 400 %, 22 of 23 were 14 dB down or gone, and again none of the 24 was left.
  Nothing under the switch says so: the inspector warns only beyond 400 %.
- A sound that takes 8 ms to die away is not lost at 150 % or 200 % with Keep pitch, but it is
  softened: by 3 dB in the middle case at 200 %, and at worst by 15 dB on one kind of burst and by
  18.5 dB on another, where it was measured. Slowed to 50 % such a sound was measured twice on
  average and up to five times, within 42 ms.
- Steady noise (hiss, applause, rain) comes out quieter when stretched, with a flutter at the rate
  of the grains, a hundred times a second: measured 0.3 to 0.9 dB quieter with 0.5 to 1.9 dB of
  flutter between 50 % and 200 %, and up to 1.2 dB with 2.6 dB at 400 %. A stretched clip never
  peaks above its file.
- Beyond 400 % Keep pitch leaves out more of the file than it plays, and under 25 % it plays every
  part of it several times over: the sound stays in time and at pitch, and the inspector warns under
  the switch that it turns rough. At one speed beyond 1000 % or under 10 % the switch does nothing
  and the pitch follows the speed.
- In the preview a stretched clip is heard only once the two seconds of grains it starts in are
  made: after play is pressed, after a seek, and after an edit that moves, trims or retimes a sound
  clip while playing, which rebuilds the mix. That took 30 to 90 ms where it was measured (a clip at
  normal speed: under 20 ms) and needs twenty seconds of the file decoded at 1000 %. A point of a
  ramp dragged while playing mutes stretched sound for as long as the drag moves.
- Stretching runs on the page's main thread, ahead of the playhead: 8 to 13 ms for each second of a
  stereo clip at 200 % where it was measured, on one machine with four cores. Stretched sound is
  made two seconds at a time, so a machine that falls behind goes without it until the next two
  seconds are ready.
- Played backwards in the preview, sound on a ramp or with Keep pitch is retimed to the clip's end
  before any of it is heard, as all reversed sound is decoded first: measured at about half a second
  for twenty seconds of clip and 0.7 to 1.9 seconds for a minute, and what should have played
  meanwhile is not heard. While shuttling at double speed all sound is an octave up, with or without
  Keep pitch.
- Loudness normalisation measures the stretch of the file a clip plays as the file has it, not as
  the ramp or Keep pitch plays it: a part the ramp dwells on counts no more than one it runs
  through, and what stretching takes off noise is not counted.
- Speech is told from other sound by its pitch and its level, so singing and some instruments pass
  for it. That is why music goes down only for the tracks that are ticked as somebody's voice, and
  why it cannot for a voice that lies on its own track.
- A cut in music or in an effect can click, and so can a clip of one that begins in the middle of a
  sound. A crossfade cures the one and a fade of a frame the other. Tandem does it by itself for a
  voice only, as it would take the attack off a drum that was cut to its beat. Films made before it
  did sound the same but for the 3 ms on either side of such a cut, and for up to four samples that
  some cuts left out. This was measured, and nobody has listened to it yet.
- Speed ramps and Keep pitch are tested in Chromium on Linux only: not on macOS or Windows, not in
  Safari or Firefox, and the graph not by touch. No browser test covers sound that will not decode
  under a clip on a ramp or with Keep pitch, Keep pitch on HE-AAC, or a clip of more than five
  minutes that plays backwards on a ramp in an export.
- The sound of a compound clip plays forwards at normal speed or not at all. A change of speed, a
  ramp or a reversal that would reach it is refused, with what to do about it: unlink or delete the
  sound clip, and the picture takes any of the three. Match frame, Keep pitch and loudness
  normalisation work on files, so they are for the clips inside.
- Comments, markers, captions, the EDL and the export belong to the main timeline. While a compound
  clip is open no comment or marker can be added, a ripple moves none, and “Export” still exports
  the main timeline (“Export frame as PNG” takes the picture you see). An EDL leaves compound clips
  out, an `.srt` file leaves out the captions and titles inside them, and the notice after the
  export says how many.
- A compound clip is drawn as one picture as large as the frame, and then placed. An adjustment
  layer or a blend mode inside therefore acts only on what is inside, what reaches beyond the frame
  inside is cut off there, and a compound clip scaled above 100 % is enlarged as a picture, where
  the clips by themselves would be drawn from their files again. In a transition it holds its first
  or last frame, also when there is more inside.
- Nothing of a compound clip is kept rendered: each clip that shows it is drawn anew on every
  frame, with a video decoder of its own for each video inside. Compound clips can be nested 4
  deep. One frame draws 2,000 layers inside them at most; past that some are left out, the same for
  everyone and in an export, and the viewer and the export say so. One with more than 5,000 clips
  cannot be duplicated or made independent, and none can be pasted into another project.
- Taking a compound clip apart gives copies of the clips inside. Transitions with a random pattern
  (Grain Dissolve, Glitch, Film Burn) have another pattern on a copy. Fades and transitions that the
  edge of the compound clip cut through are removed, and a notice says so.
- Two people who make compound clips of the same clips at the same moment get both, with each clip
  in one of the two. Undoing “Make compound clip” after others have used it puts your clips back on
  the timeline; the clips others placed of it are then marked “Missing”, and what they added inside
  waits as clips that have lost their track, until Redo brings all of it back. Two people nesting at
  once can put a compound clip inside itself, or too deep: it shows nothing there and is marked
  “Loop” or “Too deep”, and pointing at the mark says what to do.
- Two people who change the very same setting at the same moment do not both get it: the project ends
  with what one of them set, the same for everyone. The words of a title are one setting in this, so
  two people cannot type into the same title at once. One colour wheel, one curve, the keyframes of
  one property and a transition are one setting each. Two looks put on a clip at the same moment
  mix, because each of them brings the settings it changes. Undo takes yours away again.
- Versions of Tandem from before settings were kept apart like that cannot work on a shared project
  once somebody with a newer one has changed a setting of a grade, a title or an effect. A tab that
  was opened before the server was updated says “This project needs a newer version of Tandem. Reload
  the page.” Do not take a server back to such a version: its editor shows the project and lets
  nobody change it.
- Versions of Tandem from before compound clips cannot work on a shared project that has had one. A
  tab that was opened before the server was updated is shut out when the first is made: it says
  “Waiting for the server” until it is reloaded, and what is changed in it meanwhile stays on the
  device. Such a version says of a `.tandem` file with compound clips that it is no project file.
  Do not take a server back to such a version: its editor opens the project, shows compound clips as
  empty clips and offers to restore or discard what is inside, as clips that have lost their track.
- A curve is that of two keyframes. No graph shows all the keyframes of a property in one line, and the
  points of a speed ramp have no handles.
- No multicam, no motion tracking, no AI features. Not yet.
- The browser words the question it asks before a page is closed, and asks it only on a page you have
  clicked or typed on. Browsers on phones often close a page without asking.
- Two tabs that are open on the same project on this device each have their own playhead, selection and
  undo. An import that one tab undoes while the other has a clip of it stays in the project.
- A change of frame rate re-times what the project holds at that moment. Edits a collaborator made
  offline at the old rate arrive with their old frame numbers when they reconnect.
- Proxies are made and kept per device; collaborators each create their own. HDR sources are not
  proxied.
- EDL export is cuts-only (transitions are listed as comments) and assumes source timecode starts
  at zero. An event has one speed, so a clip on a speed ramp is listed at its average speed, with a
  comment that gives the slowest and the fastest it runs at.
- Two people who put a clip on the same frames of a track at the same moment both succeed. One of
  the two clips is then moved to a free track, a moment after the edits meet, by the session that
  placed it. If that session has gone by then, the clips stay on top of each other, marked in the
  timeline, until someone moves one (“Move to a free track” in the clip's menu).
- Edits merge clip by clip and field by field, and no further. Someone who goes on cutting offline
  while others ripple the same timeline comes back to clips that lie where each edit put them: the
  documents are the same for everyone and nothing is lost, but the cut can have gaps, and clips on
  tracks nobody expects. Two people who cut the same clip at the same moment both succeed, and the
  end of it is then there twice, the second one on a free track. The notice about clips that were
  moved is all that is said of it; a look over the timeline after longer work offline is worthwhile.
- Two changes of frame rate made at the same moment: one of them decides where every clip is, but
  fades, keyframes, transition lengths and review comments can end up timed for the other.
- Whose comment is whose is kept by the editor, not by the server, which knows roles and not
  people: anyone with a comment link and a client of their own can rewrite or delete other people's
  comments.
- Deleting a shared project is final, and “Deleted projects” never holds one, neither one you share nor
  one somebody shared with you. The owner of a shared project can delete it for everyone from its card on the
  home screen or from the editor's menu (“Delete for everyone…”; from the editor the project is left
  first and its card asks): the server then holds nothing of it, every link to it stops working, and
  people who had it open keep what was on their device as a local project that is no longer shared.
  Versions can be deleted in the version history by the owner and editors. Neither can be undone,
  and the server keeps no bin. Media taken out of a project leaves the server once no version refers
  to it either, `UNUSED_MEDIA_EXPIRY_HOURS` later (a day by default); as long as an automatic
  version from before still holds the file, it stays.
- Comments follow ripple edits and nothing else: a clip that is moved or trimmed without a ripple,
  or a version that is restored, leaves them at their frames. Two people who ripple at the same
  moment each move the comments, and for each comment one of the two frames is kept for everyone; it
  need not be the one that goes with where the clips ended up. A ripple made offline does not move
  comments that were added meanwhile. A comment that someone makes while the speed slider or a point
  of a speed ramp is being dragged is placed by the picture as the drag's last step left it. When
  the person who makes it sees the drag late, it can land as far off its shot as the drag moved in
  between.
- The second decoder is for AAC in MP4, MOV or Matroska: AAC-LC, HE-AAC and HE-AAC v2. AAC Main,
  xHE-AAC, low-delay AAC, AAC in transport streams and other codecs have the one decoder; when it
  fails, the export says so, with the cause. What the second decoder gives is used only when it
  holds exactly the samples of its packets, so it is never out of place by samples it gained or
  lost. A browser whose own HE-AAC decoder delays its sound without changing its length (by the 962
  samples of band replication, 22 ms at 44.1 kHz) puts it that much late, as it does when it plays
  the file. HE-AAC was tested on one file, by hand, in Chromium: nothing here can encode it. In a
  browser whose own decoder drops the encoder's priming from an ADTS stream, the first 2112 samples
  of an AAC-LC file decoded that way are silent.
- Typing into a title on the picture is tested in Chromium on Linux only: not on macOS, not in
  Safari or Firefox, not with a real input method and not by touch. A tab in a title is drawn as a
  space but typed as a tab stop.
- In a title with Wrap width on, the field a title is typed into breaks its lines as the browser
  does, and the picture breaks them as the title does. The two follow the same rules for words,
  numbers, punctuation, hyphens and dashes, and for a last letter kerned against the space after it.
  Where they still part, the caret and the selection are drawn a line off from there on: an emoji
  set against a word, Chinese, Japanese or Thai text, a currency or degree sign next to punctuation,
  a word too long for the box cut apart in a script face or between two letters the font kerns, or a
  word that ends within a sixty-fourth of a pixel of the box's edge at the size the field is shown.
  The text and the picture are right all the same.
- A clip narrower than eight pixels on the timeline shows its colour, a piece of its picture, its
  sound and whether something is wrong with it, and no name. Zoom in to trim it by its edge.
- The website draws nothing until its script has arrived: its first screen is animated in by that
  script and is not in the page as it is served.
- Performance on very long 4K+ timelines has been engineered for (virtualised timeline, look-ahead
  decode, preview-resolution scaling) but has only been measured on modest hardware.

## Licence

[MIT](LICENSE). Built on the excellent [Mediabunny](https://mediabunny.dev) (MPL-2.0) for
demuxing and muxing, and [Yjs](https://yjs.dev) (MIT) for CRDTs. Bundled typefaces are under the
SIL Open Font Licence, except Permanent Marker (Apache 2.0).
[`THIRD_PARTY_NOTICES.txt`](apps/editor/public/THIRD_PARTY_NOTICES.txt) names everything a build
contains, with the licences in full. It is part of every build of the editor, so a server has it at
`/app/THIRD_PARTY_NOTICES.txt`. The website is built from less and carries
[a list of its own](apps/site/public/THIRD_PARTY_NOTICES.txt), linked from its footer, so that it can
be hosted without the editor.
