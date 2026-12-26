/**
 * Links that let somebody else into a project. The home screen makes them too, for projects that are
 * not open: this module imports nothing of an open one.
 */
import type { Role } from '@tandem/core';
import { NotReached, type Server } from './api';
import { projectLink } from './links';
import { registry, typedName } from './registry';
import { cannotReach, type ServerName } from './serverName';

const NO_ADDRESS = 'Your computer has no web address yet. Look at the window where sharing runs.';

/**
 * A link to a project on `server`, made with the link this device has (`token`). It carries the
 * address the server has at this moment, which for a server on somebody's computer can change from
 * one day to the next: so it is asked for at every press. Why there is none is thrown as a sentence.
 */
export async function makeInvite(
  server: Server,
  projectId: string,
  token: string,
  role: Role,
  name: ServerName,
): Promise<{ link: string; address: string | null }> {
  let page = location.href;
  let address: string | null = null;
  if (server.explicit || !server.base) {
    const health = await server.health(true);
    if (!health && server.explicit) throw new NotReached(cannotReach(name));
    address = health?.publicUrl ?? null;
    if (!address && server.explicit) throw new Error(NO_ADDRESS);
    // The home server that this page came from has the editor under the same path there.
    if (address && !server.explicit) {
      const there = new URL(address);
      there.pathname = location.pathname;
      page = there.href;
    }
  }
  const invite = await server.invite(projectId, token, role);
  // Taken off the device in another tab meanwhile, it is not to come back by this.
  if (address && registry.get(projectId)) registry.upsert({ id: projectId, sharedAt: address });
  const link = projectLink(page, projectId, invite.token, {
    by: typedName(),
    ...(address && server.explicit && { server: address, serverId: server.serverId! }),
  });
  return { link, address };
}
