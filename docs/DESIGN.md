# Disney Jeopardy — design (working notes)

Inspired by Inside the Magic "Disney Jeopardy" (host Brian Perry). Format observed from transcripts:
- 5 categories x 5 rows: 200 ("easy row", easiest), 400, 600, 800, 1000 ("the dreaded 1000 round"). 25 clues + Final = "26 clue game".
- Played row by row (all 200s, then all 400s...) on the show; we support free pick + "row order" option.
- Category mix per episode: 1 film category (e.g. Aladdin, Brave, Sword in the Stone — chosen by last week's Final wheel),
  1 themed category (On the Farm, Firearms, Broadcast journalism, Thanksgiving options, Saying thanks),
  1 media/gimmick category (Hear the Character [audio clip], Zoomed-in Posters, Color Palettes, Song Combos,
  Scores in Reverse, Mickey Through the Decades [video], Morphed Faces, Guess the Dress, Guess the Logo, Alphabetize This, Rhyme Time),
  1 Parks category (Places to Cool Off [photo], Something's Off [photo], Ride Tunes, Roller Coaster Features, Black Friday shopping, 1975 parks),
  1 "Club DJ" fan-picked category.
- One Daily Double (wager up to max(score, 1000)).
- Final Jeopardy: a WHEEL of films is spun; landed film = Final category; everyone wagers; ~30s think music; answer revealed with commentary.
- Host style: playful, puns, commentary after each answer ("The correct answer is ...", fun fact, light teasing).

## Architecture
- server/ Node 20 + ws, single process, in-memory rooms. Serves /tv (TV board), / (phone join), /api, /media, /apk.
- TV: Android TV APK = fullscreen WebView of https://jeopardy.craigcloud.io/tv (autoplay allowed, D-pad -> keys).
- Phones: scan QR -> /join/ROOM -> name+avatar -> buzzer. Answer modes: multiple choice (default), typed (fuzzy match), voice.
- Buzzer fairness: buzzers open after host finishes reading; client measures reaction time from receiving "open";
  server collects buzzes for 250ms after first, lowest reaction wins. Early buzz => 0.5s lockout.
- Content: content/categories/*.json, content/games.json (curated boards), content/finals.json (wheel films).
- Media: Higgsfield images/videos (original AI art, no copyrighted stills), ElevenLabs host VO (pre-generated per clue),
  palettes rendered in CSS, zoom category = CSS zoom-in on image, reveal on answer.
- Deploy: ghcr.io/craig-ai-tooling/disney-jeopardy via CI on runs-on: smc; smc-platform apps/disney-jeopardy (like apps/game-night,
  stateless, no PVC); cloudflared ingress.json rule jeopardy.craigcloud.io; DNS via apply-ingress.sh / Cloudflare MCP.

## Content: themed boards (content/boards/<board-id>.json)
Craig: "Notice the theme of the entirety of the boards and then the categories. That's going to be really important, so it's not just random scoring."
Every board is an EPISODE with one theme (e.g. Thanksgiving, Black Friday, Halloween); all 5 categories tie to that theme, with the show's mix:
1 film-ish category, 1-2 themed trivia categories, 1 media/gimmick category, 1 Parks category, 1 "fan" wildcard. Values 200 (easy, kids can get it) .. 1000 (true Disney nerd).
Replayability: ~40 boards (~1000 clues) + ~64 Final films. Server tracks seen clues per TV and can remix unseen categories by tag.
Real Inside the Magic transcripts are in docs/research/*.txt (style + example clue reference; do not copy whole boards verbatim).

{
  "id": "thanksgiving-feast",            // kebab-case, globally unique, = file name
  "title": "Thanksgiving Feast",          // episode title shown on TV
  "theme": "Thanksgiving",                // short theme label
  "tags": ["holiday","food"],            // used for remix
  "intro": "Host opening line for the episode (1-3 sentences, playful, TTS friendly).",
  "art": {"prompt": "16:9 title-card scene evoking the theme, ORIGINAL art, no text/logos/characters", "file": "media/<board-id>.jpg"},
  "categories": [ <category> x5 ]         // exactly one clue on the whole board has dailyDouble:true (value 600-1000)
}

<category> = {
  "id": "pass-the-gravy",                 // kebab-case, unique within the board (global id = board/category)
  "title": "Pass the Gravy", "kind": "film|theme|media|parks|fan",
  "intro": "Host line introducing the category (1-2 sentences, playful).",
  "art": {"prompt": "16:9 category card art, ORIGINAL, no text/logos/characters", "file": "media/<board-id>--<category-id>.jpg"},
  "format": "text|picture|zoom|video|palette|quote|emoji",
  "clues": [ {
    "value": 200,
    "clue": "Jeopardy answer form: a statement whose response is the answer (<= 200 chars, TTS friendly), e.g. \"This lovesick snowman just loves warm hugs.\"",
    "answer": "Canonical short answer",
    "prefix": "Who is",                   // response wording shown on reveal: \"Who is Olaf?\" (What/Who/Where/When + is/are/was/were; default What is)
    "accept": ["lowercase alternates for typed answers"],
    "choices": ["correct answer (== answer)", "3 plausible wrong answers of the same type"],
    "reveal": "Chet's quip after the reveal: names the answer once + a fun fact / joke (<= 220 chars). Never start with 'The correct answer is' (the server cheers the answer first when someone gets it)",
    "format": "picture",                  // optional, clue-level: picture-only clue (see below)
    "media": {"type":"image|video", "prompt":"prompt for ORIGINAL AI artwork (no logos/real characters/text)", "file":"media/<board-id>--<category-id>-<value>.jpg|.mp4"},  // optional
    "palette": ["#hex", ...],             // format=palette only: 4-6 outfit colours
    "quote": "short iconic line (<=15 words) read by a voice actor",  // format=quote only
    "dailyDouble": false
  } x5 values 200,400,600,800,1000 ]
}

## Finals (content/finals/<part>.json): array of {"film","category","clue","answer","prefix","accept","choices","reveal"} - one per wheel film.

## Jeopardy answer form
Each clue is the "answer" and contestants respond with the question, as on the show. Write `clue` as a declarative statement that points at the answer with "this/these" ("This sheep, the assistant mayor, is Zootopia's secret villain."), never as a question: no trailing "?", no "?" mid-sentence, no leading Which/What/Who/Where/How/Name. Picture, zoom and video clues may use short captions like "Name this ride." / "Name these characters." or "This attraction's queue winds past…".
`prefix` gives the response wording the TV shows on reveal (`response()` in server/match.mjs builds "Who is Olaf?", "What is a rabbit?", "What are the Seven Dwarfs?"); use Who for people/characters, What for things/titles/songs/animals/numbers, Where for places, When for dates. Players don't have to say it: `judge()` accepts answers with or without "what is / who's / where are …".
`node tools/validate-content.mjs --strict` turns the answer-form checks into errors and requires `prefix` on every clue.

## Real photos (Wikimedia Commons)
Picture clues about real places (parks, attractions, castles, hotels, landmarks) may use a freely licensed photo from Wikimedia Commons instead of a prompt:
`"media": {"type":"image","file":"media/<board-id>--<category-id>-<value>.jpg","source":{"url":"https://commons.wikimedia.org/wiki/File:...","license":"CC BY-SA 4.0","author":"..."}}`
Download it, resize to max 1280px wide JPEG quality ~80 (< 300 KB), and commit it at that path. Commons files must be CC0/CC BY/CC BY-SA/public domain. Recognition clues about films, characters and comics may use real artwork (film stills, character art, posters, comic covers) from Fandom, TMDB or official Disney/Marvel sites with `"license": "Copyrighted; used under fair use"`. Always download and commit the file (no hotlinking).
`node tools/fetch-image.mjs <File: page URL> media/<board>--<cat>-<value>.jpg [--crop x,y,w,h]` downloads, crops (fractions of the original), resizes to <= 1600px JPEG and prints the `media` block with `source` filled in.

## Difficulty ramp
Within every category $200 is something most fans get and $1000 is genuinely hard for the board's `difficulty` tier (easy: kids/casual, medium: regular fans, hard: big fans, superfan: deep cuts).
Harder rows use deeper facts (release years, voice actors, ride details, comics trivia, background characters) and closer multiple-choice distractors (same type, same era, same film).
The Daily Double sits on a $600-$1000 clue. `node tools/reorder.mjs <board> <cat> 400,200,600,1000,800` re-orders a category and renames its media files to the new values.
`node tools/difficulty-report.mjs [--board id] [--all]` flags categories whose ramp looks flat by rough heuristics (answer fame in the bank, deep-fact keywords, distractor closeness) and counts picture-only clues; treat it as a hint, not a judge.

## Picture-only clues (`"format": "picture"` on the clue)
The image IS the clue and is shown nearly full-screen on TV; `clue` is a short caption (<= 80 chars) like "Name this character.", "This attraction's queue starts here." or "Name this film from one frame.".
The image alone must identify the answer, and no title text, logo or signage may give it away. Difficulty comes from the crop: full frame at $200, tight crop / partial / unusual angle at $800-$1000.
Every board has at least 2-3 picture-only clues; about 1 in 4 boards has a whole picture category (`format: "picture"` on the category and on all 5 clues), e.g. Name That Character, Frame Game, Where in the World Showcase, Cover Story.
