import { RoomCache } from "utils/RoomCache";

export interface ClassifiedLinks {
  controllerLink: StructureLink | null;
  storageLink: StructureLink | null;
  sourceLinks: StructureLink[];
}

interface CachedLinkRoles {
  linkIdsKey: string;
  hasStorage: boolean;
  controllerLinkId: Id<StructureLink> | null;
  storageLinkId: Id<StructureLink> | null;
  sourceLinkIds: Id<StructureLink>[];
}

export class LinkManager {
  private static roleCache = new Map<string, CachedLinkRoles>();
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public static resetCache(): void {
    this.roleCache.clear();
  }

  public run(): void {
    const cache = RoomCache.get(this.room);
    if (cache.links.length < 2) {
      return;
    }

    const { controllerLink, storageLink, sourceLinks } = LinkManager.classifyLinks(
      cache.links,
      this.room.controller,
      this.room.storage,
      cache.sources
    );

    // 1. Source links beam energy to Controller Link first, or Storage Link if Controller Link is full
    for (const srcLink of sourceLinks) {
      if (srcLink.cooldown > 0 || srcLink.store[RESOURCE_ENERGY] < 400) {
        continue;
      }
      if (controllerLink && controllerLink.store.getFreeCapacity(RESOURCE_ENERGY) >= 400) {
        srcLink.transferEnergy(controllerLink);
        continue;
      }
      if (storageLink && storageLink.store.getFreeCapacity(RESOURCE_ENERGY) >= 400) {
        srcLink.transferEnergy(storageLink);
      }
    }

    // 2. Storage link beams full packets (>= 750e) to Controller Link to maximize energy/cooldown throughput
    if (
      storageLink &&
      controllerLink &&
      storageLink.cooldown === 0 &&
      storageLink.store[RESOURCE_ENERGY] >= 750 &&
      controllerLink.store.getFreeCapacity(RESOURCE_ENERGY) >= 400
    ) {
      storageLink.transferEnergy(controllerLink);
    }
  }

  public static classifyLinks(
    links: StructureLink[],
    controller: StructureController | undefined,
    storage: StructureStorage | undefined,
    sources: Source[]
  ): ClassifiedLinks {
    if (links.length === 0) {
      return { controllerLink: null, sourceLinks: [], storageLink: null };
    }

    const roomName = links[0].room?.name ?? controller?.room?.name;
    const hasIds = links.every(l => Boolean(l.id));
    if (roomName && hasIds) {
      const linkIdsKey = links.map(l => l.id).join(",");
      const hasStorage = Boolean(storage);
      const cached = this.roleCache.get(roomName);
      if (cached && cached.linkIdsKey === linkIdsKey && cached.hasStorage === hasStorage) {
        const byId = new Map<string, StructureLink>();
        for (const l of links) {
          byId.set(l.id, l);
        }
        const cachedControllerLink = cached.controllerLinkId ? byId.get(cached.controllerLinkId) ?? null : null;
        const cachedStorageLink = cached.storageLinkId ? byId.get(cached.storageLinkId) ?? null : null;
        const cachedSourceLinks: StructureLink[] = [];
        for (const id of cached.sourceLinkIds) {
          const found = byId.get(id);
          if (found) {
            cachedSourceLinks.push(found);
          }
        }
        return {
          controllerLink: cachedControllerLink,
          sourceLinks: cachedSourceLinks,
          storageLink: cachedStorageLink
        };
      }
    }

    let controllerLink: StructureLink | null = null;
    let storageLink: StructureLink | null = null;
    const sourceLinks: StructureLink[] = [];

    for (const link of links) {
      if (!controllerLink && controller && link.pos.inRangeTo(controller.pos, 3)) {
        controllerLink = link;
      } else if (!storageLink && storage && link.pos.inRangeTo(storage.pos, 2)) {
        storageLink = link;
      } else if (sources.some(src => link.pos.inRangeTo(src.pos, 2))) {
        sourceLinks.push(link);
      }
    }

    if (roomName && hasIds) {
      this.roleCache.set(roomName, {
        controllerLinkId: controllerLink ? controllerLink.id : null,
        hasStorage: Boolean(storage),
        linkIdsKey: links.map(l => l.id).join(","),
        sourceLinkIds: sourceLinks.map(l => l.id),
        storageLinkId: storageLink ? storageLink.id : null
      });
    }

    return { controllerLink, sourceLinks, storageLink };
  }
}
