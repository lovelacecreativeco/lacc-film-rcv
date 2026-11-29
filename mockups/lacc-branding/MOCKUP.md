# Mockup: voting app in the lacccinematv.com look

**Idea.** Restyle the ranked-choice voting app so it looks like part of lacccinematv.com, not a separate tool.

**Question.** Does the voting app feel like part of lacccinematv.com when it uses the site's Tungsten look?

**Verdict: holds.** With the site's header, colors, condensed uppercase headlines, gold highlight bars and Courier "slate" labels, the ballot, thank-you page, projector screen and results read as pages of the department site.

**Run.** `open index.html` (from this folder). Use the pill tabs at the top to switch screens.

## Three things to check
1. Phone ballot: tap films to rank them. Gold numbered circles appear and the Submit button turns gold.
2. Projector screen on a real projector, from the back of the room: can people read the gold-on-black headline and the timecode?
3. Thank-you page: is "Ballot in the can" the right tone, or too cute for a showcase?

## What is copied from the site
- Colors: ink `#0e0d0c`, surfaces `#1a1815` / `#26231e`, line `#36322b`, text `#f5f1ea`, muted `#b3ab9c`, gold `#ffbf1a`.
- Type: Sofia Sans Extra Condensed 800 uppercase for headlines, Overpass for body text, Courier Prime for small uppercase labels.
- Details: gold highlight bars behind headline words, pill buttons, viewfinder corner marks, film grain, REC dot and timecode, clapper stripe.

## What is fake
- Films, ballot counts and results are hard-coded. Nothing is saved.
- The QR is a random pattern and can't be scanned.
- The pill tabs at the top only exist to switch between mocked screens.
- Ballot codes, room check, door code, admin pages and the slip page are not shown. They would get the same tokens.

## Replace before building properly
- **Logo**: hot-linked from `https://lacccinematv.com/uploads/FFrF_CK8x2EIsMr5rSWCJ-lacc-cinema-tv-mark.svg`. Copy it into `app/static/` from the department's own files.
- **Fonts**: loaded from Google Fonts (Sofia Sans Extra Condensed, Overpass, Courier Prime; all OFL). Self-host them, or keep Google Fonts and allow it in any CSP.
- Grain texture and tokens were read from lacccinematv.com's stylesheet. Same department, but confirm the site owner is fine with sharing them.

## Build it properly
100x restyle the Flask voting app (app/templates/base.html and every template) to match lacccinematv.com, using mockups/lacc-branding/index.html as the reference: Tungsten tokens (ink #0e0d0c, gold #ffbf1a, text #f5f1ea, muted #b3ab9c, line #36322b), Sofia Sans Extra Condensed uppercase headlines with gold highlight bars, Overpass body, Courier Prime labels, the site's header with the LACC Cinema & Television logo linking back to lacccinematv.com, pill buttons, and viewfinder corners on the projector screen. Cover the ballot, slip, thank-you, voting screen, results show and admin pages. Self-host the logo and fonts. Keep every existing behavior and all 88 tests passing. The phone ballot must stay readable at 320px wide, and the projector screen must be readable from the back of a classroom.
