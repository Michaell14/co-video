import { useRef, useState } from 'react';
import { useSessionMeta } from '../../session/hooks';
import { mayEdit, refusalNotice } from '../../state/access';
import { cmd } from '../../state/commands';
import { dropAt, holdFiles, releaseFiles } from '../../ui/dnd';

/** The part of the page where files are laid down on the timeline and not only imported. */
const TIMELINE = '.panel--timeline';

const carriesFiles = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files');

/** What the browser says the files are while they are only held: their types, and no more. */
const typesOf = (e: React.DragEvent): string[] =>
  Array.from(e.dataTransfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.type);

/**
 * Files that are dragged in from the computer. Dropped on the timeline they are imported and laid
 * down there, dropped anywhere else they are imported. `held` is true while they are over the page.
 */
export function useFileDrop() {
  const [held, setHeld] = useState(false);
  /** How many elements the pointer has entered and not left: it is outside the page at none. */
  const depth = useRef(0);
  const end = () => {
    depth.current = 0;
    setHeld(false);
    releaseFiles();
  };
  return {
    held,
    handlers: {
      onDragEnter: (e: React.DragEvent) => {
        if (!carriesFiles(e)) return;
        depth.current++;
        setHeld(true);
      },
      onDragOver: (e: React.DragEvent) => {
        if (!carriesFiles(e)) return;
        // Under a dialog the timeline is out of reach, though the pointer may be over it.
        if ((e.target as Element).closest(TIMELINE)) holdFiles(typesOf(e), e.clientX, e.clientY);
        else releaseFiles();
      },
      onDragLeave: () => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) end();
      },
      onDrop: (e: React.DragEvent) => {
        const files = Array.from(e.dataTransfer.files);
        const taken =
          files.length > 0 &&
          !!(e.target as Element).closest(TIMELINE) &&
          dropAt({ kind: 'files', files, types: typesOf(e) }, e.clientX, e.clientY);
        end();
        if (files.length && !taken) void cmd.importFiles(files);
      },
    },
  };
}

/**
 * What covers the page while files are held over it. It leaves the timeline free, which begins
 * `bottom` pixels above the end of the window, because there it matters where they are dropped. To
 * someone who may only look it says so before they let go, and it covers everything.
 */
export function DropCover({ bottom }: { bottom: number }) {
  const meta = useSessionMeta();
  const editable = mayEdit(meta);
  return (
    <div className="dropzone" style={{ bottom: editable ? bottom : 0 }}>
      <div className="dropzone__card">
        <div className="dropzone__title">{editable ? 'Drop to import' : 'Nothing can be dropped here'}</div>
        <div>
          {editable
            ? 'Video, audio, images, .cube LUTs and .srt captions. Drop media on the timeline to place it there.'
            : refusalNotice(meta)}
        </div>
      </div>
    </div>
  );
}
