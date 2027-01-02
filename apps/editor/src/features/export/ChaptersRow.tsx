/**
 * The markers of what is exported, to be copied as the chapters of a video on YouTube. What YouTube has
 * against them is said when they are copied, and not before: most markers are there for something else.
 */
import { ListOrdered } from 'lucide-react';
import { Button, tip } from '../../ui/core';
import { Row } from '../inspector/controls';
import { copyChapters, type Chapters } from './chapters';

export function ChaptersRow({ chapters }: { chapters: Chapters }) {
  return (
    <Row label="For YouTube">
      <Button
        size="sm"
        icon={<ListOrdered />}
        onClick={() => void copyChapters(chapters)}
        {...tip('Your markers with their times, to paste into the description of the video')}
      >
        Copy as chapters
      </Button>
    </Row>
  );
}
