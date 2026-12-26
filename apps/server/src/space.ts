/**
 * Room on the disk. Media and named versions are what somebody with a link can fill it with, and
 * neither has a limit of its own. So a part of the disk is kept free of both. What is left is for
 * the documents: with a disk that is full to the last byte not even the next edit of the person
 * whose computer this is could be saved.
 */
import { statfs } from 'node:fs/promises';
import { HttpError } from './http';
import { errorCode } from './util';

const MIB = 1024 ** 2;
/** Kept free of a disk of `size` bytes unless configured otherwise: 2 GiB, or a part of a small one. */
export const keptFree = (size: number): number => Math.min(2048 * MIB, size * 0.05);
/** While something of unknown or large size is being written, the disk is looked at again this often. */
export const LOOK_EVERY_BYTES = 16 * MIB;

/** What a request gets when there is no room for what it brings. */
export const NO_ROOM = 'the server is out of disk space';

/** Whether writing failed because there is no room, on the disk or in what this user may have of it. */
export const isFull = (err: unknown): boolean => ['ENOSPC', 'EDQUOT'].includes(errorCode(err) ?? '');

export class DiskSpace {
  constructor(
    private readonly dir: string,
    /** Bytes to keep free. `undefined`: the usual. */
    private readonly keepFree: number | undefined,
    /** Told each time somebody was turned away. */
    private readonly onNoRoom: () => void,
  ) {}

  /** Refuse with a 507 when less than what is to be kept free would be left after `bytes` more. */
  async assertRoomFor(bytes: number): Promise<void> {
    // Some file systems cannot say how large they are, and those on a network may say nothing at
    // the moment. Then it is tried, and the write says whether there was room.
    const disk = await statfs(this.dir).catch(() => null);
    if (!disk || disk.blocks === 0) return;
    const keepFree = this.keepFree ?? keptFree(disk.blocks * disk.bsize);
    if (disk.bavail * disk.bsize - bytes < keepFree) throw this.noRoom();
  }

  /** The refusal, also for a write that has found the disk full. Whoever is to know is told. */
  noRoom(): HttpError {
    this.onNoRoom();
    return new HttpError(507, NO_ROOM);
  }
}
