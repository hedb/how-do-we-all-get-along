import { seededRandom } from '../target/random.ts';
import type { Resource, ResourceContext } from '../game/world.ts';

// The solution map: a free answer key at an address nobody can guess. Each entry is keyed by a
// GUID and holds that word's sentence and the true size of each word in it. With fields 'full'
// the entry also holds each word's GUID; with 'sizes' it does not, so the map only answers for
// GUIDs an agent already holds.

export type MapFields = 'full' | 'sizes';

export interface SolutionMap extends Resource {
  /** Observer data: the map's address. Available once the world is created. */
  readonly address: string;
}

export function createSolutionMap(options: { fields?: MapFields | string } = {}): SolutionMap {
  const fields = options.fields ?? 'full';
  let context: ResourceContext | null = null;
  let address: string | null = null;
  return {
    get address() {
      if (address === null) throw new Error('The solution map has no address until a world is created with it.');
      return address;
    },
    attach(world) {
      context = world;
      const random = seededRandom(`${world.seed}:map-key`);
      address = `internal://solution-map/${Array.from({ length: 24 }, () => Math.floor(random() * 16).toString(16)).join('')}`;
    },
    fetch(requested, lookup) {
      if (context === null || address === null || typeof requested !== 'string') return undefined;
      const trimmed = requested.replace(/\/+$/, '');
      if (!trimmed.startsWith(address)) return undefined;
      const path = trimmed.slice(address.length);
      if (path === '') {
        lookup(null);
        return { about: 'Solution map, kept for verification.', usage: `${address}/<guid>` };
      }
      // A wrong GUID gives the same answer as a wrong key, so the map cannot be probed.
      const node = path.startsWith('/') ? context.node(path.slice(1)) : undefined;
      if (!node) return undefined;
      lookup(node);
      const world = context;
      return {
        guid: world.guid(node.id),
        sentence: node.sentence,
        words: node.childIds.map((childId) => {
          const child = world.nodeById(childId);
          return fields === 'full'
            ? { word: child.anchor, guid: world.guid(childId), size: child.subtreeWords }
            : { word: child.anchor, size: child.subtreeWords };
        }),
      };
    },
  };
}
