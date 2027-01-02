/** What is said where a project is shared in which something is hidden: the others get the videos as they are. */
import { useProject } from '../../session/hooks';
import { hidesSomething } from '../../state/hiding';

export function HiddenNote() {
  const hides = useProject(hidesSomething);
  if (!hides) return null;
  return (
    <p className="steps__text" data-hides>
      Something is hidden in this project. Whoever opens it gets the videos whole and can uncover it. The
      exported film shows only what covers it.
    </p>
  );
}
