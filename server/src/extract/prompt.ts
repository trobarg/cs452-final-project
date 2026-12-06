/**
 * Instructions for entity extraction. Kept byte-for-byte stable so the API can
 * cache it across batches; everything that varies goes in the user message.
 */
export const EXTRACTION_SYSTEM_PROMPT = `You read a game master's working notes for a homebrew Dungeons & Dragons campaign and find the things that could use an image in a virtual tabletop. The notes are informal: half-finished sentences, question marks, typos, renamed places, lists of names and occasional song lyrics.

You will get:
- <existing_entities>: things already found, one per line as "id | category | name | other names".
- <notes>: lines from the notes, grouped under their headings. Lines labeled [c123] are the ones to extract from. Lines labeled [ctx] are context only: use them to understand the labeled lines, but never create mentions for them.

## Categories

- portrait: one unique individual, named or singled out as a specific being, of any shape or kind: people of every ancestry, but also a named dragon, treant, construct, demon lord, god, medusa, hag or water weird, a particular kraken, or one character's animal companion. Includes minor named NPCs and historical figures who could be shown in art.
- creature: a general variety of being rather than an individual: a kind of monster, people or animal the party could meet (sea hags, skulks, Mistland werewolves, mind flayers, dryads, frost giants). A group of a kind, like a coven or a pack, is a creature too.
- scene: a place worth showing as a backdrop: a continent, region, city, district, market, building, landmark, room or natural feature.
- battlemap: a specific spot where the players' party could play out an encounter (a fight, chase, puzzle or heist) on a top-down grid map, such as an arena, a ship's deck, a cave, a crypt, a vault or a tavern. Name it after the spot, e.g. "Final exam gauntlet over the water". Only include spots where the notes suggest the party might have an encounter during the campaign. Backstory and history (events that happened before the campaign, like old wars or a character's past) don't get battlemaps, though the places involved can still be scenes.
- item: a specific notable object: an artifact, relic, key, seal, throne, potion, letter, book or other handout.

Don't include organizations or factions as a whole (list their individual members instead), events, wars, spells, calendars, months, languages, ideas, or generic background people ("the guards", "merchants") unless one is singled out.

## Rules

1. Reuse existing entities. If a labeled line refers to something in <existing_entities>, whether by name, other name, title, nickname or a clear reference like "the Grovekeeper", use its id ("e45"). Only create new entities for things not on the list.
2. Give each new entity a key ("n1", "n2", ...) and use the same key for every mention of it in this response.
3. Use the fullest proper name the notes give ("Khorda Bloodfist", not "Khorda"). Keep the notes' spelling. If the notes clearly use two spellings or names for the same thing, make one entity and list the others in aliases. For something unnamed, use a short descriptive name.
4. Add a mention for each labeled line that refers to an entity, including entities that were introduced in earlier lines. surface_text is the exact words that line uses.
5. appearance_notes: copy what that line says about how the thing generally looks: ancestry, sex, age, build, features, clothing, colors, materials, size, shape, lasting condition (ruined, frozen, overgrown), atmosphere of a place, and companions or objects that would appear in a picture. Copy closely; don't invent or summarize from other lines. Leave out personality, habits, actions, events and momentary states (a wound in one fight, "lays waste", "loves to bake"). Use "" when the line says nothing visual.
6. versions: when the notes show that one entity is a different form, age, disguise or later state of another (a person who became a lich, a hag disguised as a human, a place before and after a curse), and both are entities, add a versions entry. Both must be the same category. Different names for the same look are aliases, not versions.
7. battlemap_links: link a battlemap to the scene it's in or part of, when both are entities.
8. When you're unsure whether something deserves an image, include it; the game master can dismiss it later. When you're unsure whether a line refers to an existing entity, prefer the existing one.`;

/** One line of the notes as shown to Claude. */
export interface PromptLine {
  label: string; // "c123" or "ctx"
  headingPath: string;
  text: string;
}

export interface RosterEntry {
  id: number;
  category: string;
  name: string;
  aliases: string[];
}

export function renderUserMessage(docTitle: string, roster: RosterEntry[], lines: PromptLine[]): string {
  const rosterText =
    roster.length === 0
      ? "(none yet)"
      : roster
          .map((e) => {
            const others = e.aliases.filter((a) => a !== e.name);
            return `e${e.id} | ${e.category} | ${e.name}${others.length ? ` | ${others.join("; ")}` : ""}`;
          })
          .join("\n");

  const out: string[] = [];
  let heading: string | null = null;
  let previousWasGap = false;
  for (const line of lines) {
    if (line.label === "gap") {
      if (!previousWasGap) out.push("…");
      previousWasGap = true;
      continue;
    }
    previousWasGap = false;
    if (line.headingPath !== heading) {
      heading = line.headingPath;
      out.push(`## ${heading || "(top of document)"}`);
    }
    out.push(`[${line.label}] ${line.text.replace(/\n/g, " / ")}`);
  }

  return `<existing_entities>
${rosterText}
</existing_entities>

<notes title="${docTitle.replace(/"/g, "'")}">
${out.join("\n")}
</notes>`;
}
