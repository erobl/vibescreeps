import { RoomCache } from "utils/RoomCache";

export interface ClassifiedLinks {
  controllerLink: StructureLink | null;
  storageLink: StructureLink | null;
  sourceLinks: StructureLink[];
}

export class LinkManager {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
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

    // 2. Storage link beams energy to Controller Link whenever Controller Link needs energy
    if (
      storageLink &&
      controllerLink &&
      storageLink.cooldown === 0 &&
      storageLink.store[RESOURCE_ENERGY] >= 400 &&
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

    return { controllerLink, sourceLinks, storageLink };
  }
}
