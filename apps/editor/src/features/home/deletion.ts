/**
 * Deleting a shared project for everyone, as far as it is words and rules: who is offered it, where
 * the question is asked, and what is said when the server did not do it.
 */
import { ApiError } from '../../session/api';
import { atStart, type ServerName } from '../../session/serverName';

/** Offered to whoever holds the owner's link. Whether it really is that is for the server to say. */
export { ownsProject } from '../../session/registry';

let asked: string | null = null;

/**
 * Have the home screen ask, the next time it opens, whether `projectId` is to be deleted for
 * everyone: what choosing that inside the editor does, before going there. The question is put on
 * the home screen and not over the open project because a project that is open when the server
 * deletes it is told so like everyone else's, and would say that its owner deleted it to the
 * owner. `null` takes the request back.
 */
export function askToDeleteForEveryone(projectId: string | null): void {
  asked = projectId;
}

/** The project the home screen is to ask about, if choosing it inside the editor led there. */
export const askedToDelete = (): string | null => asked;

let bin = false;

/**
 * Have the home screen show the projects that were deleted, the next time it opens: what the command
 * inside the editor does, before going there.
 */
export function askForDeletedProjects(on = true): void {
  bin = on;
}

export const askedForDeletedProjects = (): boolean => bin;

const UNCHANGED = 'Nothing was changed on this device.';

/**
 * Why a project was not deleted from the server, as a sentence for the person who asked. `err` is
 * what the request ended with: the server's refusal, no answer in time, or no connection. Only a
 * refusal is certain to have left the project where it was. A request that got no answer may
 * have been carried out all the same, and asking again is how to find out: the server answers a
 * second request as it did the first.
 */
export function whyNotDeleted(err: unknown, { full, short }: ServerName): string {
  const server = atStart(short);
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403)
      return `${server} did not take the link on this device for the owner’s, and only the owner can delete a project for everyone. Nothing was deleted.`;
    if (err.status === 404)
      return `${server} does not have this project, so there was nothing to delete there. You can still delete it from this device.`;
    if (err.status === 410)
      return `${server} says that this project has already been deleted. You can still delete it from this device.`;
    if (err.status === 429)
      return `${server} has taken as many deletions from this address as it does in an hour. Nothing was deleted: try again later.`;
    return `${server} could not delete the project just now. ${UNCHANGED} Try again in a moment.`;
  }
  if (err instanceof Error && err.name === 'TimeoutError')
    return `${atStart(full)} did not answer in time, so the project may or may not be deleted there. ${UNCHANGED} Try again to make sure.`;
  return `${atStart(full)} could not be reached. ${UNCHANGED} Try again when it can.`;
}
