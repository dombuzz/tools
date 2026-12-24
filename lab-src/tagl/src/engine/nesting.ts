/** Reihenfolge, in der Ebenen und ihre (auch ineinander liegenden) isolierten Gruppen zu zeichnen sind. Gilt für WebGL und Canvas 2D. */
import { groupPath } from '../model/groups';

/**
 * `ids` = innerste Gruppe je Ebene, von unten nach oben. Ruft `open` für jede Gruppe, die beginnt (äussere zuerst), `draw(i, j)` für die
 * Ebenen i…j-1 und `close` für jede Gruppe, die endet (innere zuerst): Dann liegt sie als fertiges Bild auf dem, was um sie herum offen ist.
 */
export function walkGroups<D extends { parentGroupId?: string }>(
  ids: (string | undefined)[],
  groups: Record<string, D> | undefined,
  visit: { open: (group: D) => void; draw: (i: number, j: number) => void; close: (group: D) => void },
) {
  let now: string[] = [];
  const enter = (path: string[]) => {
    let same = 0;
    while (same < now.length && now[same] === path[same]) same++;
    for (const g of now.slice(same).reverse()) visit.close(groups![g]);
    for (const g of path.slice(same)) visit.open(groups![g]);
    now = path;
  };
  for (let i = 0, j; i < ids.length; i = j) {
    for (j = i + 1; j < ids.length && ids[j] === ids[i]; ) j++;
    enter(groupPath(groups, ids[i]));
    visit.draw(i, j);
  }
  enter([]);
}
