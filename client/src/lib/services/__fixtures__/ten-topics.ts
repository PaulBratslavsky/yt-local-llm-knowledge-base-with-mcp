// A transcript of ten distinct topics, one minute and ~200 words each, with
// a summary section per topic. Large enough (~15 retrieval chunks) that a
// word confined to one topic's chunks clears BM25's minimum query IDF (1.5),
// and a word repeated into every chunk does not — the property the
// section-context tests rely on.
import type { TimedTextSegment } from '../transcript';

const TOPICS = [
  ['glaciers', 'ice', 'moraine', 'crevasse', 'meltwater'],
  ['volcanoes', 'magma', 'caldera', 'lava', 'eruption'],
  ['bees', 'hive', 'pollen', 'nectar', 'queen'],
  ['sailing', 'mast', 'jib', 'tack', 'keel'],
  ['bread', 'yeast', 'dough', 'crust', 'oven'],
  ['chess', 'bishop', 'castling', 'gambit', 'endgame'],
  ['orbits', 'satellite', 'perigee', 'thrust', 'apogee'],
  ['violins', 'bow', 'rosin', 'fingerboard', 'luthier'],
  ['mushrooms', 'spores', 'mycelium', 'gills', 'forager'],
  ['bridges', 'truss', 'girder', 'suspension', 'abutment'],
] as const;

/** Unique to section 0's heading: never said in the transcript. */
export const SECTION_ZERO_ONLY_WORD = 'prelude';

export const TOPIC_SECONDS = 60;

export const topicSegments: TimedTextSegment[] = TOPICS.flatMap((words, t) =>
  // Four 15-second captions of ~50 words per topic.
  Array.from({ length: 4 }, (_, i) => ({
    text: Array.from({ length: 10 }, () => words.join(' ')).join(' '),
    startMs: (t * TOPIC_SECONDS + i * 15) * 1000,
    endMs: (t * TOPIC_SECONDS + (i + 1) * 15) * 1000,
  })),
);

export const topicDurationSec = TOPICS.length * TOPIC_SECONDS;

/** One section per topic, worded from the topic's own vocabulary so BM25
 *  grounding places it; section 0's heading adds SECTION_ZERO_ONLY_WORD. */
export const topicSections = TOPICS.map((words, t) => ({
  heading: t === 0 ? `${SECTION_ZERO_ONLY_WORD} ${words[0]}` : words[0],
  body: `${words[1]} ${words[2]} ${words[3]} ${words[4]}`,
}));
