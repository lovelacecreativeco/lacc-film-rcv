# Brands

Each folder here is one look for the whole app.

> Only want to change the name, logo, colors or words? Use **Admin → Branding** on your live site instead. No code, no redeploy. The Branding page lays your changes over the folder set by `BRAND`. This folder is for a look you want kept in git, extra CSS, category colors and CSV sample rows.

To make your own folder:

1. Copy `open/` to a new folder, for example `brands/riverside/` (lower case, digits, `-` or `_`).
2. Edit `riverside/brand.json` and replace `riverside/logo.svg`.
3. Set `"BRAND": "riverside"` in `wrangler.jsonc`.

That's all. `npm run dev`, `npm test` and `npm run deploy` find new folders on their own (they regenerate `brands/index.ts`, so never edit that file). On your own computer, add `?brand=riverside` to any page to try it.

## Files in a brand folder

| File | Needed | What it is |
|---|---|---|
| `brand.json` | yes | every setting below |
| `logo.svg` | yes | your mark. Shown 38 px tall in the header (up to 160 px wide), beside the projector title, on printed slips and as the browser tab icon. Give the `<svg>` a `role="img"` and an `aria-label`. A square mark reads best at small sizes |
| `theme.css` | no | extra CSS loaded after the shared styles, for anything the settings don't cover |

## brand.json, key by key

### Names and links

| Key | Example | Where it shows |
|---|---|---|
| `name` | `"Riverside Film Club"` | Big text in the header, the browser tab title, beside the logo on the projector |
| `org` | `"Riverside Community College"` | Small line under the name in the header. Your organization, or a short description |
| `tagline` | `"Film voting"` | Small text at the top right of the header on wide screens. `""` hides it |
| `orgUrl` | `"https://riverside.edu/film"` | Link in the footer. `""` hides the link |
| `orgLinkLabel` | `"riverside.edu/film"` | Text of that link. Empty uses the address |
| `timeZone` | `"Europe/London"` | Time zone for times on receipts and admin pages ([list of names](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones)) |

### Colors

Use `#rrggbb` values. Set `"scheme": "light"` for a light background or `"dark"` for a dark one. That switches the browser's own form controls and scrollbars to match.

| Key | Paints |
|---|---|
| `bg` | the page background |
| `surface` | cards and panels |
| `surface2` | chips, tracks and quiet fills inside cards |
| `border` | lines and card edges |
| `text` | main text |
| `muted` | secondary text: hints, labels, captions |
| `control` | inactive marks: unrevealed places, viewfinder corners, eliminated bars |
| `accent` | **your main color**: primary buttons, the current pick, the winner, highlight bars |
| `accentHi` | `accent` on hover |
| `onAccent` | text on top of `accent`. Pick black or white, whichever reads better |
| `accent2` | the second color: picks 2 and up, progress dots, secondary buttons |
| `accent2Hi` | `accent2` used as **text**, for links like "Change". It must read on `surface`, so it's lighter than `accent2` on a dark brand and darker on a light one |
| `success` / `error` | "Open" and confirmations / "Closed", warnings and errors |
| `rec` | the blinking "voting is open" dot |

Check that these pairs are easy to read, at a contrast ratio of 4.5:1 or more: `text` on `bg`, `muted` on `surface`, `onAccent` on `accent`, and `success`, `error` and `accent2Hi` on `surface`. On a dark brand that usually means light, bright values for `success`, `error` and `accent2Hi`.

If you leave a key out, the app uses the default brand's value, and `npm run dev` lists what it filled in. A key it doesn't know (a typo) stops `npm run dev` and says which.

### Type and shape

| Key | Example | What it does |
|---|---|---|
| `fonts.display` | `"\"Oswald\", sans-serif"` | Headlines, the poll title, places on the reveal |
| `fonts.body` | `"system-ui, sans-serif"` | Everything else |
| `fonts.mono` | `"ui-monospace, monospace"` | Small labels and codes |
| `fonts.css` | a Google Fonts URL | Loads web fonts. `""` = system fonts only, nothing loaded |
| `display.uppercase` | `true` | Headlines in capitals |
| `display.weight` | `800` | Headline weight |
| `display.tracking` | `"-0.02em"` | Headline letter spacing |
| `radius` | `"12px"` | Corners of cards, entries and inputs. `"0px"` = square |
| `buttonRadius` | `"999px"` | Corners of buttons, badges and chips. `"999px"` = pills |
| `grain` | `true` | A faint film-grain texture on the background |

### Words

`words` says what you call things. Every page, the CSV template and its column names use these.

| Key | LACC | Default |
|---|---|---|
| `entry` / `entries` | film / films | entry / entries |
| `Entry` / `Entries` | Film / Films (capitalized) | Entry / Entries |
| `voter` / `voters` | student / students | voter / voters |
| `organizer` | organizer | organizer |
| `creator` | Student | By |
| `category` | Class | Category |
| `tags` | Genre | Tags |
| `detail1` / `detail2` | Professor / Semester | Note / Round |

`creator`, `category`, `tags`, `detail1` and `detail2` are the five optional fields every entry can have. Their words are the field labels in admin and the CSV column names. A field nobody fills in never shows. A field with the same value on every entry is hidden on the ballot.

### Copy

| Key | Where |
|---|---|
| `copy.openKicker` | The line with the blinking dot above the poll title ("Voting is open") |
| `copy.thanksKicker` | The small line above the thank-you headline ("That's a wrap") |
| `copy.thanksTitle` | The thank-you headline ("Your ballot is in") |
| `copy.footer` | The footer text |

### Category colors

`categories` gives some categories a fixed color dot, for example one per class:

```json
"categories": { "CINEMA002": { "label": "Cinema 002", "color": "#4caf50" } }
```

The key is the category written in capitals with no spaces or dashes ("Cinema 002" becomes `CINEMA002`). Categories you don't list get a steady color of their own.

### Sample rows

`sampleEntries` fills the downloadable CSV template, so organizers see what a row looks like:

```json
"sampleEntries": [
  { "title": "Night Bus", "creator": "Rosa Diaz", "tags": "Drama", "category": "Fiction", "detail1": "", "detail2": "Round 1" }
]
```
