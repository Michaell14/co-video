# Guide

Tandem is a video editor that runs in a browser tab. This guide begins at the beginning. You need no
experience with commands or servers for the first five parts. What a server or a site of your own
takes is further down.

**To use it**

1. [Edit on your own](#edit-on-your-own)
2. [Edit with friends](#edit-with-friends)
3. [Join a friend's project](#join-a-friends-project)
4. [Good to know](#good-to-know): where your projects are, copies, taking a link back
5. [When something goes wrong](#when-something-goes-wrong), by the words on your screen

**To look closer**

6. [What the line does](#what-the-line-does), and how to remove it again
7. [An address that stays the same](#an-address-that-stays-the-same)
8. [A server of your own](#a-server-of-your-own)
9. [Put a copy of the site online](#put-a-copy-of-the-site-online)
10. [What it costs, and the limits](#what-it-costs-and-the-limits)
11. [What has been tried, and what has not](#what-has-been-tried-and-what-has-not)

## Edit on your own

You need a computer with **Chrome** or **Edge**. There is nothing to install and no account.

1. Open **<https://michaell14.github.io/co-video/app/>**.

   You see the words “Start cutting.” and four shapes.

   ![The first page of the editor, with four shapes to choose from](images/guide-home.webp)

2. Press **Landscape**. It is the shape of a television. For a phone held upright, press
   **Vertical**.

   The editor opens. The row at the top, “First edit”, always says what to do next. Above it stands
   “Untitled project”: click that, write a name and press Enter. Your friends see the name too.

   ![The empty editor. On the left the button Import media, at the bottom the empty timeline](images/guide-editor.webp)

3. Press **Import media** on the left and choose videos, pictures or music from your computer. You
   can also drop files anywhere in the window. To try it without files of your own, press **Load a
   sample project**.

   Your files appear on the left. The sample project is already cut, so you can skip step 4 with it.

4. Point at one of them and press the **+** in its corner.

   It goes to the beginning of the timeline, the wide area at the bottom, and the next one goes
   behind it. There it is a **clip**, a coloured bar. The longer the bar, the longer the clip. You can
   also drag a file down there. Let go of the first one at the far left, or your film begins with
   black.

5. Press the space bar, or the round button under the picture. Press it again to stop.

   The video plays, and the green line (the playhead) moves along the timeline. To go to another
   place, click in the row of times above the clips. The green line jumps there.

6. Put the green line where you want a cut, and press <kbd>S</kbd> on your keyboard.

   The clips under the green line are cut in two. To take a piece out, click it and press
   <kbd>Shift</kbd>+<kbd>Delete</kbd>. What comes after it moves to the left and closes the gap. To
   make a clip shorter or longer, drag one of its ends.

   ![The sample project, cut at the green line](images/guide-first-edit.webp)

7. Click in the row of times where your words should begin, so that the green line stands over a
   clip. Press <kbd>T</kbd>, type something, and press <kbd>Esc</kbd>.

   Your words stand over the picture.

8. Press **Export** at the top right, then **Export** at the bottom of the window that opens.

   Chrome and Edge ask where to put the file. When it is done you read “Export complete”. That file
   is your video. If the picture is black somewhere, the window says where before you start, with a
   button that repairs it.

Did something go wrong? <kbd>Ctrl</kbd>+<kbd>Z</kbd> takes back the last step, and the one before it
when you press it again (<kbd>Cmd</kbd>+<kbd>Z</kbd> on a Mac). You never have to save. Everything
you do is kept in this browser.

### When somebody speaks in your film

**It hums or hisses.** Click the clip. On the right, under “Audio”, switch on **Clear voice**. The line under
it says what is taken out: a steady noise like a fan, hiss, or the hum of the mains. Music, other people,
cars and echo stay. The slider beside it says how strongly. If the voice begins to sound hollow, take less.

**There are long pauses.** Right-click the clip and choose **Sound**, then **Remove pauses…**. The list on the
right has every pause, and on the timeline they are hatched. Press one to hear it. Take away its tick if it is
to stay, or press it on the timeline with `Alt` held. **Remove** takes the others out, and the picture goes
with the voice. One Undo brings them all back.

**You had a second camera, or a recorder.** Put both clips on the timeline, one above the other, and select
them: click the first, then the second with `Shift` held. Right-click one of them and choose **Sound**, then
**Line up by sound**. Tandem moves them to where they are heard together and links them. If the two have not
heard the same thing, nothing moves and Tandem says so.

### Cut to music

Put a song under your pictures. Select the pictures: hold `Shift` and click each of them, or drag a frame
around them from an empty place on the timeline. Right-click one of them, choose **Cut to the beat**, and how
long each of them is to last. Tandem listens to the song first, then moves the cuts. What it found stays on the
song as thin lines, and from then on whatever you move or trim snaps to them.

If the lines are too fast or too slow, right-click the song, choose **Beats**, and then **Half as many** or
**Twice as many**. If they lie between the beats you hear, choose **Move by half a beat**. A stronger line is
where a bar begins. If that is wrong, put the playhead on the right beat and choose **A bar begins at the
playhead**.

### Put captions under what is said

You need the text: what you read aloud, or what you have typed while listening. Tandem does not recognise
words. Open **Titles** at the top left, go down to **Captions** and press **From a text…**. Paste the text and
press **Make captions**. Tandem listens to the voice and lays the captions under it, lined up roughly.

Where a caption may be in the wrong place, a line under the picture says so. Press **Hear it**. If the caption
is right, press **It is right**. If not, put the playhead where it should begin and press **It begins here**.
The captions after it are lined up anew.

If many are wrong, press **Tap along**. The film plays, and you press the space bar whenever the caption that
is shown begins. `Backspace` takes one back, `Enter` puts the captions there, and `Esc` leaves them as they
were. On a phone there are buttons for that.

If somebody has given you a file that ends in `.srt` or `.vtt`, press **From a file…** instead. It has the times
in it already. You can also drop it into the window.

### When your film has captions

**Read and correct them.** The tab **Captions**, on the right beside the inspector, has all of them as a list.
Click into a line and type. `Enter` goes to the next line. `Ctrl+Enter` makes two captions of one, where the
cursor stands, and `Backspace` at the start of a line joins it to the one before. On a Mac it is `⌘` instead of
`Ctrl`.

**Make them look the way you like.** Click one of them. On the right, under “Text”, the switch **All
captions** is on. Choose a font, a size or a colour there, and all of them change. Under “Text style” you find
the outline, the shadow and the box. To move them up or down, drag one in the picture: the others go along.
Turn the switch off when only this one is to be different.

**Let the words light up.** Under “Text”, the row **Words** has four samples. In **Light up** the word that is
being said has another colour, in **Boxed** it stands in a box, and in **One by one** each word comes when it
is said. In captions made from your text the words go by the voice, roughly. In others the time of a word is
worked out from its length, so in a long caption it can drift.

**Take the look of a title you have.** Right-click the title and choose **Attributes**, **Copy attributes**.
Then right-click a caption and choose **Attributes**, **Text style only**. The words stay. The notice that
comes offers to do the same to all captions.

### When the picture should move

**Zoom in on a detail.** Put the playhead where it is to begin and press **Zoom**, under the picture. A frame
appears. Drag it onto what you want to see larger, pull a corner to make it smaller or larger, and press
**Zoom here**. The film plays the way there once. Go to where it is to end and press the same button, which
says **Zoom back** now. Far in, a picture gets soft: the frame says when.

**Bring photos to life.** Click a photo or a video. On the right, open **Arrange & Move** and press **Zoom in**
under “Slow move”. It comes closer for as long as it is seen. Select several photos first (hold
<kbd>Shift</kbd>) and they take turns: one comes closer, the next one goes away. **Still** ends it.

**Two films on one screen.** Select both, one after the other or one above the other, and press **Side by
side**, **Top to bottom** or **In the corner** under “Arrange”. For the corner there are four to choose from,
and **Change places** makes the small one the large one. Up to four fit on one screen. **Whole** ends it.

**Show only a part of the picture.** Click the clip. On the right, open **Mask** and press **Ellipse** or
**Rectangle**. Drag the shape in the picture to where it belongs, and pull its corners. “Feather” makes the
edge soft, “Invert” shows all but the part. For a mask that moves, press the small diamond beside “Centre X”
and “Centre Y”, go on in the film and drag the mask to its next place.

**Calm a shaky video.** Click the clip. On the right, in **Transform**, switch on **Steady picture**. For a long
clip that takes a while, and you can go on working. The slider beside it says how much of the shaking goes. The
picture gets a little larger, because its edges would move otherwise. When you make the clip longer afterwards,
press **Look at the rest**.

**Let a name go along with somebody.** Put the title beside the person first. Right-click it in the timeline and
choose **Follow something…**. A box lies over the picture: draw it round the face and press **Follow**. The
title keeps its place beside it. Where the face was hidden for a moment, its way is guessed. The title says
**Check** then, and the button **Go there** on the right leads to each of these places. If the title is off
there, drag it to where it belongs.

**Hide a face or a number plate.** Right-click the clip and choose **Picture**, **Hide an area**. Drag the
area in the picture onto what nobody is to see, and pull its corners. Blocks or a blur will do for a face.
For passwords and numbers take **Solid colour**: of blocks something can be guessed. If you have cut the
recording, press **Hide it there too**. If what you hide moves, press **Follow what it covers**, and the area
goes along. Then look the film through once before you export it. **Export** names the places, also those
where the same recording is shown with nothing hidden.

It is hidden in the exported film. Whoever you share the project with has your videos whole, and can take the
cover off.

### Where the rest is

The menu at the top left has **Guide**, a short version of this page, and **Keyboard shortcuts**.
**Back to projects** in that menu leads to the first page. All your projects are there. Press one to
open it. The three dots in its corner are the menu of the project.

### Something that moves

1. Select a clip, go to where the movement is to begin, and press the small diamond beside a number in the
   inspector: Position X, say.
2. Go to where it is to end and give the number its new value. That is the second keyframe.
3. Open **Curve** at the foot of the inspector. It shows the way from the one to the other: time from left
   to right, the way from bottom to top. Press a ready-made curve, or drag the two handles. A flat
   beginning starts softly, a flat end stops softly.

The curve is that of the two keyframes the playhead stands between. Press a keyframe on the clip in the
timeline to see the way that begins there.

### Record your screen or yourself

1. Put the green line where the recording is to go. Press **Record…** beside **Import media**. Once there are
   files in the library, it is the small ring beside the **+**.
2. Switch on what you want: the screen, the sound of the computer, your camera, your microphone. Press
   **Start**. The browser asks which screen, window or tab it may show, and whether it may use the camera and
   the microphone.
3. It counts from 3 to 1, and then it records. Go to the window you want to show. In the title of the
   Tandem tab you see how long it has been running.
4. Come back to Tandem and press **Stop**. The recording lies on the timeline, each part in a clip of its
   own. Your camera is small, in a corner of the screen: drag it in the picture to another place.

A long recording needs room: an hour of a large screen can take 3 GB, and for a moment twice that. If the
browser or the computer goes down meanwhile, open the project again: a line at the top offers what was
recorded until then. This works in Chrome and Edge on a computer.

### More than a film

**Only the sound**, for a podcast or to send a song: press **Export** and choose the card **Audio
only**. You get an M4A, which is small and plays on every phone. Some browsers can't make one. Yours
says so and gives you a WAV, which is large and plays everywhere.

**A GIF**, a short moving picture without sound that plays over and over in a chat: press **Export** and
choose the card **GIF**. It holds 30 seconds at most. For a part of your film, put the green line where
it begins and press <kbd>I</kbd>, then where it ends and press <kbd>O</kbd>, and press **Export** after
that. The window says how large the file will be. If that is too much for your chat, choose a smaller
**Size** or a shorter part.

**Chapters for YouTube**: put the green line where a chapter begins and press <kbd>M</kbd>. A little
flag stands there now: press <kbd>M</kbd> again, or double-click it, and write a name. When all are there, press **Export** and then
**Copy as chapters**, and paste them into the description of your video on YouTube. It wants three
chapters at least, and ten seconds for each.

## Edit with friends

Your friends open the project from your computer. For that, your computer runs a small program while
you work together. It is free. Neither you nor your friends need an account, and your friends
install nothing.

You need:

- a computer with Windows, a Mac or Linux, with Chrome or Edge
- your project open in the editor, in that same browser
- about 200 MB of room on the disk, and room for a second copy of the videos in the project

### The first time

1. Press **Share** at the top right of the editor.

   You see “Edit this with friends” and four steps. Your system is chosen already. If it is the
   wrong one, press the right one.

   <img src="images/guide-share.webp" width="520" alt="The window Edit this with friends, with the
   steps for Windows" />

2. Press **Copy** beside the line there.

   This is the line for Windows:

   ```powershell
   irm https://michaell14.github.io/co-video/share.ps1 | iex
   ```

   And this is the one for a Mac and for Linux:

   ```bash
   curl -fsSL https://michaell14.github.io/co-video/share.sh | sh
   ```

   [What the line does](#what-the-line-does) says exactly what this fetches and where it goes.

3. Open the command window. That is a window you type or paste a line into.

   | On      | Do this                                                              |
   | ------- | -------------------------------------------------------------------- |
   | Windows | Press the Windows key, type `powershell`, press Enter                |
   | Mac     | Press <kbd>Cmd</kbd>+<kbd>Space</kbd>, type `Terminal`, press Return |
   | Linux   | Open a terminal                                                      |

   A window opens with a little text and a mark that waits for you.

4. Paste the line into the command window and press Enter. (<kbd>Ctrl</kbd>+<kbd>V</kbd> pastes on
   Windows, <kbd>Cmd</kbd>+<kbd>V</kbd> on a Mac, and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>
   in most windows on Linux.)

   The first time, the window asks whether it may download what it needs:

   ```
   Tandem needs two programs, once. Both are free and need no account:
   - Node.js, which runs it, from nodejs.org. About 50 MB.
   - cloudflared, from Cloudflare. It gives this computer a web address that your
     friends can open. About 40 MB.
   While you share, what you and your friends send each other passes through
   Cloudflare, under its terms: https://www.cloudflare.com/website-terms/

   Everything goes into C:\Users\Mia\.tandem, your projects as well.
   Nothing else on your computer changes. To remove it later, delete that folder.
   Download them? Press Enter for yes, or type n for no:
   ```

   Press Enter. If your computer has one of the two already, the question is only about the other.
   If it has both, there is no question. Nothing asks for the password of your computer.

   The window tells you what it is doing. How long that takes depends on your internet. Wait until
   you read this:

   ```
   Tandem is sharing from this computer.

   1. A page has opened in your browser. Press Connect if it asks you to.
   2. In your project, press Share. The link for your friends comes from there.
   ```

   Leave this window open for as long as you work together. You can make it small.

5. A page has opened in your browser. Press **Connect**.

   <img src="images/guide-connect.webp" width="600" alt="The page Connect this browser to your
   computer, with the button Connect" />

   If it opened in another browser than the one you edit in, see [the page opened in the wrong
   browser](#in-the-browser).

6. Your browser asks whether this site may “Access other apps and services on this device”. Press
   **Allow**. It means the program you have just started.

   ![The browser's question at the top of the window, with the buttons Block and Allow](images/guide-allow.webp)

   Some browsers do not ask, and that is fine. The page now says “Your computer is connected”. You
   can close it.

7. Go back to the tab with your project. The window there has changed by itself. Write the name your
   friends should see, and press **Share this project**.

   <img src="images/guide-connected.webp" width="520" alt="The window Your computer is connected,
   with a field for the name and the button Share this project" />

8. Press **Copy link**. Then send the link to your friends, in whatever way you write to them: go
   there and paste it.

   <img src="images/guide-link.webp" width="520" alt="The window Share project, with the link and
   the button Copy link" />

   With **Can edit** your friends can change everything. **Can comment** and **Can view** give links
   for people who should only write comments, or only watch. Choose first, then copy.

That is all. When somebody opens the link, you see their name and their pointer, and each of you
sees every change at once.

### The next day

1. Open the command window again. Press the arrow-up key until the line is there, or copy it from
   **Share** in the editor. Press Enter.

   It asks nothing this time. A page opens in your browser and connects by itself.

2. Press **Copy new link** beside your project. At the bottom you read that the link is copied. Send
   it to your friends. This link lets people change everything. For somebody who should only comment
   or watch, open the project, press **Share** and choose first.

   <img src="images/guide-next-day.webp" width="600" alt="The page Your computer is connected, with
   Copy new link and Open beside the project" />

3. Press **Open** beside the project and go on editing.

Why a new link? Your computer gets another web address each time you start this, so the link of
yesterday leads nowhere. If you work together every day, use
[an address that stays the same](#an-address-that-stays-the-same).

What your friends changed in the meantime is not lost. It waits in their browser and arrives when
they open the new link in the same browser.

### While you share

- **Your computer has to stay awake.** When it sleeps, your friends lose the connection. Those who
  may change things can go on, and everything comes together when the computer is awake again.
  Before a long session, look into the power settings of your computer and switch sleep off. A
  laptop mostly sleeps when you close the lid.
- **Your friends get the videos from you.** How fast that goes depends on your upload. At 10 Mbit/s,
  one gigabyte takes about 13 minutes, and as long again for each further friend. They can begin
  before everything has arrived. A video on its way has a small cloud with an arrow in its corner,
  which goes when it is there.
- **You can go on without sharing.** Close the window, and edit alone as long as you like. Your
  changes reach your friends the next time you share.

### Stop sharing

Close the command window, or press <kbd>Ctrl</kbd>+<kbd>C</kbd> in it. A Mac may ask whether to end
what runs in the window: yes. Nobody can open the project from your computer after that. Your
project stays where it is, and so do the copies your friends have.

## Join a friend's project

1. Open the link on a computer, in Chrome or Edge.

   You are in the project. Above it stands whose it is and what you may do.

   ![The project as a friend sees it first. The row at the top says: You are in Holiday film, shared by Mia](images/guide-friend.webp)

2. Write your name, so that the others know who you are, and press **Got it**.

There is nothing to install, and you need no account.

- **Got the link on your phone?** Open it there to watch and write comments, and for plain cuts:
  [this is how](#on-a-phone). For editing with everything there is, send yourself the message it came
  in and open the link on a computer. Do not copy the address at the top of the page once the project
  is open: the part that lets you in has been taken out of it.
- **The link decides what you may do**: change everything, write comments, or only watch. To be
  allowed more, ask for another link.
- **You can go on when your friend is away.** A copy of the project stays in your browser. If you
  may change things, your changes wait there, and the top of the window says “Not connected: changes
  kept here”. They are sent when you are connected again.
- **Were you sent a new link?** Open it in the same browser as before. Your changes come along.
- **To leave**, close the tab. To remove the copy from your computer, press **Back to projects** in
  the menu at the top left. Then press the three dots in the corner of the project and **Delete from
  this device…**.

### On a phone

A tap on the picture plays the film, and another one stops it. The panels are the four tabs at the
bottom. Tap the one that is open to put it away and see the film larger.

To write a comment, stop where you mean, open **Comments**, write, and press **Comment**. Tap a comment
to see the moment it is about.

If the link lets you change things, you can cut the film in **Timeline**:

- **Swipe** to look through it. That never changes anything. With two fingers you zoom.
- **Tap** a clip to select it. The buttons above split and delete it.
- **Rest a moment** on the clip you have selected, then move it. Rest at one of its ends to make it
  longer or shorter.
- **Hold longer** for everything else there is to do with it. For more than one clip, choose **Select
  several** there: each tap then adds a clip or takes it away, until you press **Done**.
- To add a file, press its **+** in **Library**. Hold a file to see what else there is to do with it.

Colour, sound and export need a computer. Nobody has tried this on a real phone yet.

## Good to know

### Where your projects are

In your browser, on your computer. Nobody else has them, not even this website. That has a price:

- They are not in another browser, and not on another computer.
- If you clear your browsing data, projects that are only there are gone. So are the ones in a
  private or incognito window when you close it.
- A project you share is on your computer a second time, with its videos, in a folder named
  `.tandem` in your user folder. The people you share it with have it in their browser as well.

### Keep a copy

Press the menu at the top left and then **Save project file**. You get a small file with your whole
edit. **The videos are not in it.** Keep those yourself, where you keep your other files.

To go on from it, press **Open project file…** on the first page. A video that is missing is grey
and has a crossed-out cloud. Right-click it, press **Relink media…** and choose the file.

### Move to another browser or a new computer

Projects do not move by themselves. There are two ways:

- **With a project file**, as above. It works for every project. You choose each video once more.
- **With a link**, for a project you share. While the old computer is sharing, open a link with
  **Can edit** in the new browser, and wait until the videos have arrived: until then each has a small
  cloud with an arrow in its corner. Then go to the first page there, open the menu of the project
  and press **Duplicate**. The copy belongs to the new browser, and you can share it from there.

**What you have shared can move as a whole.**

1. Stop sharing on the old computer.
2. On the new computer, start sharing once and close the window again. That makes the folder
   `.tandem` in your user folder ([how to find it](#where-it-goes)).
3. Copy the folder `data` out of the old `.tandem` into the new one, in place of the `data` that is
   there. Take nothing else along. The programs beside it belong to the old computer.
4. Start sharing on the new computer and connect the browser.
5. For each project, look for a link you have sent, press **Paste a link** and put it in. An old one
   will do. You get in with what that link allows, so take one with **Can edit**.

A new browser on the same computer needs only the last two steps. The row at the top then says that
the project comes from your computer. You can change it and send links as before. Only **Delete for
everyone…** stays with the browser that shared it first.

**A computer that broke** takes its copies with it. But everybody who had the project open has a
copy of the edit in their browser. One of them can press **Duplicate** and share that copy.

### A link is a key

Whoever has the link gets in, also when somebody else passed it on. There are no passwords and no
accounts that could stop them. Whoever may change things can also add files, and those take up room
on your disk. So:

- **One link alone cannot be taken back.** Closing the command window shuts everybody out for the
  moment.
- **To shut somebody out for good**, go to the first page, open the menu of the project (the three
  dots in its corner) and press **Duplicate**. Share the copy with the others. Then press **Delete for
  everyone…** in the menu of the old one, while you are sharing.
- **What people have on their computer stays there.** Nobody can take back a copy.

The address in the command window is another kind of key. It lets a browser store projects on your
computer. It is for your own browser, so do not send it to anyone. If you did, start sharing once
with `--new-key` ([how to add an option](#options)): the old one then ends.

### Bring back a project you deleted

A project that you never shared is not gone when you delete it. Press **Back to projects** and go to the
foot of the page. **Deleted projects** keeps it for 30 days. Press **Bring back**, and it is among your
projects again with everything in it. **Delete for good…** empties its place on your disk at once.

- When your computer runs out of room, the oldest of them are deleted for good first. A notice says
  which.
- A shared project does not go there. What you delete of it is deleted at once.

### Make room on the disk

A shared project is on your disk twice: in the browser, and in `.tandem`. **Delete for everyone…** in
the menu of the project removes the second copy and asks whether to keep the project on this device.
Do it while you are sharing, in the browser you first shared it from.

## When something goes wrong

Look for the words you see.

### In the command window

**'irm' is not recognized as an internal or external command**<br />
You are in another command window of Windows. Close it, press the Windows key, type `powershell` and
press Enter. Then paste the line again.

**command not found**, with the word `irm`<br />
That is the line for Windows. On a Mac and on Linux, take the one that begins with `curl`.

**This is the line for Mac and Linux. On Windows, open PowerShell and enter this one:**<br />
You are on Windows, in a window such as Git Bash. Do what it says.

**running scripts is disabled on this system**<br />
You have downloaded the file `share.ps1` and tried to start it. Windows does not allow that by
default. Paste the line instead: it runs without a file.

**command not found**, with the word `curl`<br />
Some Linux systems have no `curl`. This line does the same with `wget`:

```bash
wget -qO- https://michaell14.github.io/co-video/share.sh | sh
```

**Tandem could not be fetched from …**<br />
Is the computer on the internet? In a hotel or on a train you may have to sign in on a web page
first. Then try again.

**Nothing was downloaded.**<br />
You typed `n`. Start it again and press Enter, or use one of the ways it lists.

**cloudflared could not be downloaded**, or it disappears after the download<br />
Try again in a moment. If it happens each time, a virus scanner or your company's network may be
holding it back. You can install it yourself, from Cloudflare:
`winget install Cloudflare.cloudflared` on Windows, `brew install cloudflared` on a Mac that has
Homebrew.

**The file that arrived is not the one Cloudflare has published**, or **… nodejs.org has
published**<br />
The download was changed or damaged on its way. Nothing of it was kept. Try again. If it happens
again, try from another network.

**There is no web address yet. This goes on trying until there is one.**<br />
Leave the window open for a few minutes. Look whether your computer has the right date and time: with
a wrong one no connection is possible. If nothing changes, the network may not allow it. Networks of
schools and companies often do not. Try from another one, such as your phone's.

**Your web address has stopped working. This goes on trying until there is one again.**<br />
Wait. The window says when it works again, and whether the links you sent still do. If it says “Your
address has changed”, go to **Share** and send your friends the new link.

**Tandem is sharing from this computer already (port 8788).**<br />
There is another command window in which it runs. Use that one, or close it and paste the line
again.

**Another program on this computer uses port 8788, which Tandem needs.**<br />
A port is a numbered door of your computer, and only one program can stand in it. Do what the window
says. If you change the number, use the same one every time from then on.

**There is no room left on the disk.** or **The disk is full**<br />
Make room. In the first case start it again. In the second leave the window open: it goes on trying,
and what you have changed is still in your browser.

**There is not enough room on your disk for new files and versions in your projects.**<br />
Tandem keeps a part of your disk free, so that every change can still be saved. A file that you or a
friend adds does not fit beside that. Make room, for instance with [Delete for
everyone…](#make-room-on-the-disk). The file is then tried again by itself.

**The Node.js from nodejs.org does not run on this computer**, or there is no **Node.js for this
kind of computer**<br />
The system may be too old, or have 32 bits. On Linux your package manager may have a Node.js for it,
in version 20 or newer. On Alpine Linux that is `apk add nodejs`. Install it, then paste the line
again.

**Something else?** The file `tunnel.log` in [the folder `.tandem`](#where-it-goes) has more about
the last start. You can ask in [the issues](https://github.com/michaell14/co-video/issues). The keys
in that file are blanked out, but look through it before you show it to anybody.

### In the browser

**No page opened, or it opened in the wrong browser**<br />
Your projects are in the browser you edit in, so that is the one to connect. If the page did open in
another browser, press **Copy this address** on it, and open that address in the browser with your
project. You can also paste it into **Share** there, under “Nothing happened?”.

If no page opened at all, the command window shows the same long address, with `#/connect` in it.
Select all of it with the mouse and right-click it: in most windows that copies it, or offers to. Do
not press <kbd>Ctrl</kbd>+<kbd>C</kbd> with nothing selected. That stops sharing.

**The browser does not allow it yet**<br />
Block was pressed, now or some time ago. Press the icon to the left of the address, switch on **Apps
on device**, come back to the page and press **Try again**. In Chrome 142 to 144 the switch is named
“Local network access”.

![The little window behind the icon to the left of the address, with the switch Apps on device](images/guide-allow-again.webp)

**Not connected yet**<br />
The browser's question was closed without an answer. Press **Try again** and then **Allow**. Or
press **Connect over the internet instead**: that works as well, but your videos go out and come
back, so large files take longer.

**The sharing program does not answer**<br />
Is the command window still open? If not, paste the line again. It opens a new page like this one.

**This address is out of date**<br />
Your computer has made a new key since. Copy the address that the command window shows now.

**This link does not belong to the sharing that runs on this computer**<br />
You have opened an old page, or somebody sent you this link. Use the page that opened last. Do not
use a link of this kind from somebody else.

**Share from this program from now on?**<br />
The program that runs keeps its projects in another place than the one you used before. Did you
delete or move the folder `.tandem`, or start with other options? If you want the projects you have
shared before, press **Cancel** and start it the way you did then. If not, press **Share from this
one**.

**There are no projects in this browser**<br />
You have connected another browser than the one you edit in. Press **Copy this address**, and open
it in the right one. If the browser is new, or its data was cleared, press **Paste a link** and put in
a link you have sent to a friend. An old one will do. The project is then in this browser again.

**Sharing is not running**, or **Not shared right now**<br />
The command window is closed. Paste the line again. If the window is still open, for instance after
the computer was asleep, wait a moment: it connects by itself. You can go on editing meanwhile.

**Your computer cannot be reached**<br />
This browser is connected over the internet, and nobody answers at the address it knows. If the
command window is open, copy the address that it shows now and open it in this browser. If not, paste
the line again first.

**This browser cannot edit video**<br />
Use a recent Chrome, Edge or Brave.

**Not imported**<br />
The message names the files that cannot be opened and says what to do with each. Photos from an iPhone
are often in the format HEIC. Send them to the computer as JPEG. For new photos, choose on the phone
Settings, Camera, Formats, Most Compatible.

**Incomplete**, under the name of a file<br />
The copy broke off, so the end of the file is missing. The clip is striped from there on. Copy the
file again from where it came from, then choose **Replace media…** from its menu on the left. Your
cuts stay as they are.

### At your friends'

**Mia’s computer is not reachable**<br />
Her computer is off or asleep, or she has started sharing again and there is a new link. The page
goes on trying. **Copy a message for Mia** gives you a text to send her.

**This link is not complete**<br />
Somebody copied the address from the top of the browser. Ask for the link from **Share**.

**Someone shares projects from here** in place of the project<br />
The bare web address of your computer was opened, without a link. Ask for the link from **Share**.

**The page does not open at all, or never gets further**<br />
The network they are in may block the address. Schools and companies often do. Let them try with
another one.

## What the line does

You paste a line from a website into a window that can do anything on your computer. You are right
to ask what it does before you press Enter.

### Step by step

`irm` and `curl` fetch a script, and `iex` and `sh` run it. You can read it first. It is
[`scripts/share.ps1`](../scripts/share.ps1) for Windows and
[`scripts/share.sh`](../scripts/share.sh) for Mac and Linux. When the site is built, its own address
is filled in, and nothing else is changed. The script does this:

1. **It looks for Node.js**, the program that runs Tandem, in version 20 or newer. If you have it,
   it is used as it is. If not, the script asks you. Then it fetches version 24 from
   `https://nodejs.org/dist/`, compares its SHA-256 with the list `SHASUMS256.txt` from the same
   place, and puts it into the folder `.tandem`. When the two are not the same, nothing is kept.
2. **It fetches the newest Tandem**, one file of about half a megabyte, `share.mjs`, from the same
   site as the script. There is no second place to compare it with. The script only looks whether
   the file is whole. Without internet it takes the one from last time.
3. **It starts that file.** What is in it can be read in [`apps/server/src`](../apps/server/src),
   and the part about sharing in the folder [`share`](../apps/server/src/share) there.

The program then does this:

4. **It looks for cloudflared**, a program by Cloudflare that gives your computer a web address. If
   you have it, it is used as it is. If not, it asks you, unless you have just said yes to the
   script. It fetches the newest one from [Cloudflare's own releases on
   GitHub](https://github.com/cloudflare/cloudflared/releases) and compares its SHA-256 with the one
   GitHub names. If GitHub names none, the window says that it could not be checked. After 60 days
   it is replaced by a newer one.
5. **It starts a small server** on your computer, and cloudflared leads the web address there.
6. **It opens your browser** at the page with the button **Connect**.
7. **It looks every 15 seconds** whether your web address still works, and gets another one if not.
   For that it asks at `1.1.1.1`, and to tell whether your computer is online at all also at
   `8.8.8.8` and `9.9.9.9`.

It asks for no password and needs no administrator. It installs nothing in your system, does not
start by itself with your computer, and ends when you close the window.

### Where it goes

Everything is in one folder: `C:\Users\YOUR-NAME\.tandem` on Windows, `.tandem` in your home folder
on a Mac and on Linux. Names that begin with a dot are hidden on a Mac and on Linux. In the Finder,
<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>.</kbd> shows them.

| In `.tandem`      | What it is                                                             |
| ----------------- | ---------------------------------------------------------------------- |
| `data`            | the projects you share, with their videos, and the keys to them        |
| `app`             | `share.mjs`, Tandem itself                                             |
| `node`            | Node.js, if your computer had none                                     |
| `bin`             | cloudflared, if your computer had none                                 |
| `tunnel.log`      | what happened since the last start, at most 5 MB, keys blanked out     |
| `address`         | the web address you had last                                           |
| `cloudflared.yml` | an empty file, so that settings you have for cloudflared do not mix in |

The folder is closed to other users of the computer.

### Who can get in

- The server only listens inside your computer. Nobody in your Wi-Fi reaches it. The way in is the
  web address.
- At that address, a project opens only with a link to it. Without one, a visitor learns that
  somebody shares projects from here, and nothing about them.
- Whoever has a link to one project gets into that project, and into nothing else on your computer.
- **Cloudflare can read along.** The connection is encrypted, but Cloudflare decrypts it on its way,
  as it does for every website behind it. If you do not want that, use
  [an address of your own](#with-a-domain-of-your-own).
- **You trust this site.** It decides at every start what the line runs. That is the GitHub account
  `michaell14`, and what is published from this repository. If you would rather run what you have
  read, use a [copy of the repository](#from-a-copy-of-the-repository).

[The security model](../apps/server/README.md#security-model) has all of this in detail.

### Remove it again

1. Close the command window.
2. Delete the folder `.tandem`. This also deletes the copies of the projects you share from this
   computer. What is in your browser stays.

   On Windows, in PowerShell:

   ```powershell
   Remove-Item -Recurse -Force "$env:USERPROFILE\.tandem"
   ```

   On a Mac and on Linux:

   ```bash
   rm -r ~/.tandem
   ```

3. To take back the permission in the browser, open the editor, press the icon to the left of the
   address and switch off **Apps on device**.

Nothing else is left. Node.js and cloudflared were only in that folder, unless you had them before.

### Options

Options go behind the line. On Windows the line then looks a little different. To see all of them:

```powershell
& ([scriptblock]::Create((irm https://michaell14.github.io/co-video/share.ps1))) --help
```

On a Mac and on Linux:

```bash
curl -fsSL https://michaell14.github.io/co-video/share.sh | sh -s -- --help
```

**To keep the projects on another disk**, add `--data` and a folder, every time: `--data D:\Tandem`
or `--data /Volumes/Disk/Tandem`. If you have shared before, first close the command window and move
everything that is in `.tandem/data` into that folder. The links and projects then go on as before.

## An address that stays the same

With the plain line you get another web address at every start, and your friends need another link.
If you work together often, you can have one that stays.

### With Tailscale

[Tailscale](https://tailscale.com) is a company like Cloudflare. Its free plan is enough. **You**
need an account there. Your friends do not.

1. Get Tailscale from <https://tailscale.com/download>, install it and sign in.
2. Start sharing with this line instead of the usual one.

   On Windows:

   ```powershell
   & ([scriptblock]::Create((irm https://michaell14.github.io/co-video/share.ps1))) --tunnel tailscale
   ```

   On a Mac and on Linux:

   ```bash
   curl -fsSL https://michaell14.github.io/co-video/share.sh | sh -s -- --tunnel tailscale
   ```

3. The first time, Tailscale may have to be told that this computer can be opened from the internet
   (it calls this Funnel). The window then says “Tailscale needs something from you first. Open this
   page:”. Do that and agree. The window goes on by itself.

Use the same line every time. The links you send then keep working, whenever you share.

### With a domain of your own

This is for people who run servers. You need a name that leads to the computer you share from, and a
proxy there that speaks HTTPS and passes WebSockets on. With [Caddy](https://caddyserver.com) this
is the whole configuration:

```
edit.example.com {
	reverse_proxy localhost:8788
}
```

Your router has to let ports 80 and 443 through to that computer. Then start with

```bash
curl -fsSL https://michaell14.github.io/co-video/share.sh | sh -s -- --url https://edit.example.com --behind-proxy
```

On Windows, put the same options behind [the longer line](#options). No tunnel is started, and
Cloudflare is not involved. `--behind-proxy` says that the proxy adds the visitors' addresses in
`X-Forwarded-For`, as Caddy does. Without it, all visitors together have the limits of one.

The command asks for a minute whether the address leads to it. Many routers do not lead back in to
their own address. In that case it says so and goes on, and your friends may still reach you.

## A server of your own

If the project should be there while your computer is off, let a server do it. One Node process
serves the website, the editor and the projects. [Self-hosting](../README.md#self-hosting) in the
README has it, with Docker and without, and [`apps/server/README.md`](../apps/server/README.md) has
every setting.

Friends then open the editor at the address of that server. It needs HTTPS. A project you have at
`michaell14.github.io` does not move there by itself: [take it along as a project
file](#move-to-another-browser-or-a-new-computer).

### From a copy of the repository

To share from your computer without fetching anything from this site, use a clone. You need Git,
Node.js 20 or newer and pnpm 10.

```bash
git clone https://github.com/michaell14/co-video.git
cd co-video
pnpm install
pnpm share
```

It builds everything first, then does the same as the line: it asks before it downloads cloudflared,
opens your browser, and stops with the window. Options go behind it:
`pnpm share --tunnel tailscale`.

There is one difference. Your friends open the editor of your clone, at the web address of that day.
What they change while you are away stays behind in their browser when the address changes. So use
an address that stays the same, or add `--editor https://michaell14.github.io/co-video/app/` for the
editor of this site.

## Put a copy of the site online

This part is for the owner of this repository, and for everybody with a fork. The website and the
editor can be published for free with GitHub Pages. After that, every push to `main` whose checks
pass publishes them again.

1. On GitHub, open the repository, then **Settings**, then **Pages**.
2. Under **Build and deployment**, choose **GitHub Actions** as the **Source**. There is nothing
   else to fill in.
3. Push to `main`. If the last run is already through, open **Actions**, choose **CI**, and press
   **Run workflow** for the branch `main`. In a fork, first press the button in **Actions** that
   switches the workflows on.
4. When the job “Publish the free site” is done, the address is on it, and in **Settings**,
   **Pages**: `https://YOUR-NAME.github.io/YOUR-REPOSITORY/`.
5. On the first page of the repository, press the wheel beside **About** and put that address into
   the field **Website**. That is the link most visitors look for.

What to know:

- The default branch has to be `main`. Nothing is published from another one.
- A private repository on GitHub's free plan has no Pages. The job then ends with a notice and
  publishes nothing.
- The address is built into the site, also into the two scripts and the line people paste. A fork
  has a line of its own. If the address changes, run the workflow again.
- **Switch Pages on for no other repository of the same account.** For a browser, all of
  `YOUR-NAME.github.io` is one site. A page of another project there could read what the editor
  keeps in the browser: projects, links and keys. If you have other pages, give the editor a domain
  of its own, under **Custom domain** on the same settings page, and tick **Enforce HTTPS**.
- What people have in their browser belongs to the address. After a change of address, their
  projects are still at the old one, and links they have sent lead there.

To build the same folder by hand, for any other host of plain files:

```bash
pnpm build:hosted --url https://video.example.com/ --out dist-hosted
```

It has to be served over HTTPS, at exactly that address.

In a fork, the links to the source and to this guide still lead to this repository. They are in
`apps/site/src/lib/links.ts` and `apps/editor/src/features/share/command.ts`.

## What it costs, and the limits

Nothing. There is no paid version and no account at Tandem. What it stands on is free as well, and
this is what comes with that:

| Part                        | Cost                   | Limits                                                                                                                         |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The editor                  | none                   | your computer does the work, so its speed and its disk count                                                                   |
| The site, on GitHub Pages   | none, for public repos | about 100 GB of traffic a month, and a site of at most 1 GB. The videos do not pass through it                                 |
| The web address, Cloudflare | none, no account       | a new address at every start, at most 200 requests at the same time, no promise that it works. Cloudflare means it for testing |
| The web address, Tailscale  | none, on the free plan | an account for the one who shares, and limits on the traffic that Tailscale sets                                               |
| Sharing from your computer  | your electricity       | your upload, your disk, and that the computer is awake. One media file can have up to 20 GiB                                   |
| A server of your own        | what the server costs  | [the ones you set](../README.md#self-hosting)                                                                                  |

Cloudflare, Tailscale and GitHub can change what they give away. If one of them does, the others are
still there, and so is a server of your own.

## What has been tried, and what has not

Tandem's tests run in Chromium on Linux, the browser that Chrome, Edge and Brave are made from. The
steps for editing, sharing and joining were followed there one by one, and the pictures are from
that. Stand-ins on the same computer played Cloudflare and nodejs.org, so the web addresses in the
pictures are not real ones.

**Not tried yet**, as far as this guide knows: Windows, a Mac, a real web address from Cloudflare or
Tailscale, a domain with Caddy, Edge, Safari, Firefox, and a real phone. From what is known about
Safari, it does not let a page talk to a program on the same computer, so there you connect over the
internet instead, and it deletes what a site has stored after seven days without a visit.

If you try one of these, please [say how it went](https://github.com/michaell14/co-video/issues),
also when it worked.
