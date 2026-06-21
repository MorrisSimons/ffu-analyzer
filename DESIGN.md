# DESIGN.md: Brickanta (Swedish Landing Page)

## Source
- URL: https://www.brickanta.com/sv/
- Capture date: 2026-06-21
- Evidence: Firecrawl `branding` + `images` scrape, full-page screenshot, markdown content scrape
- Artifacts: `.firecrawl/brickanta-branding.json`, `.firecrawl/brickanta-screenshot.png`, `.firecrawl/brickanta-markdown.md`
- Platform: Framer 7 (custom build, no component library)

## Reference Screenshot
![Full-page screenshot of Brickanta](./.firecrawl/brickanta-screenshot.png)

Use this screenshot as the visual source of truth for layout, hierarchy, density, and feel. Tokens below describe the same page in machine-readable form.

## Design Summary

Brickanta's landing page is a warm, editorial B2B SaaS site for the construction industry. The visual language pairs a cream/off-white canvas with deep navy typography and a single high-energy accent red (`#FF1E00`) used for CTAs and emphasis words in headlines. **Tektur** (a geometric display face) drives almost all type — headlines are large, stacked, and often broken across lines with selective red coloring on key terms ("Agentisk", "AI"). Layout is spacious and section-driven: hero → logo marquee → sticky pill nav → alternating feature blocks → customer story → security cards → news grid → oversized footer wordmark. Photography is candid, on-site construction imagery; UI chrome stays flat with minimal shadows and mostly square corners. The overall feel is confident, industrial-modern, and European enterprise — not glossy startup, not brutalist.

## Design Tokens

### Colors

| Role | Hex | Notes |
|------|-----|-------|
| Background / canvas | `#FFFAF0` | Warm floral white; primary page background (observed) |
| Surface / strip | `#E6E1D7` | Warm gray-beige; logo marquee band, subtle section dividers (observed) |
| Accent / CTA | `#FF1E00` | Signature "brick red"; primary buttons, headline emphasis (observed) |
| Text primary | `#0A142D` | Deep navy; headings, body, nav links (observed) |
| Text on accent | `#FFFFFF` | Primary button label color (observed) |
| Link | `#0A142D` | Same as body; underlined text links (observed) |
| Cookie banner bg | `#FFFFFF` | White overlay bar at bottom (inferred from screenshot) |

**Accent usage pattern:** Reserve red for (1) primary CTAs, (2) 1–2 words per headline, (3) small brand mark chevron/icon. Never use red for large background fills except buttons.

### Typography

| Role | Font | Fallback | Notes |
|------|------|----------|-------|
| Display / headings | **Tektur** | `sans-serif` | Observed primary + heading family |
| Decorative / accent | **Platypi** | `serif` | Detected on page; use sparingly if at all (observed, low confidence) |
| Body | **Tektur** | `sans-serif` | Page uses display font at body scale — intentional unified voice |

**Google Fonts import:**
```
https://fonts.googleapis.com/css2?family=Tektur:wght@400;500;600;700&display=swap
```

**Type scale (inferred from screenshot — Firecrawl reported incorrect px values):**

| Token | Size | Weight | Line height | Use |
|-------|------|--------|-------------|-----|
| Hero display | 64–96px | 600–700 | 1.0–1.05 | "Agentisk AI för Samhällsbyggare" |
| Section headline | 48–64px | 600–700 | 1.05–1.1 | "Agentiska AI-lösningar för samhällsbyggare" |
| Section label | 18–24px | 500–600 | 1.2 | "AI-plattform", "Säkerhet" |
| Subhead / card title | 24–32px | 600 | 1.2 | Security card titles, news titles |
| Body | 16–18px | 400–500 | 1.5–1.6 | Paragraph copy |
| Nav / meta | 14–16px | 400–500 | 1.4 | Header links, footer, captions |
| Quote | 28–36px | 500–600 | 1.3 | Customer testimonial blockquote |
| Footer wordmark | 120–180px | 700 | 1.0 | Large "BRICKANTA" logotype |

**Heading treatment:**
- Stack long headlines across 2–4 lines; allow natural comma breaks
- Color 1–2 strategic words in `#FF1E00`, rest in `#0A142D`
- Tight letter-spacing on display sizes (inferred: `-0.02em` to `-0.04em`)
- Section labels are smaller, sentence-case Swedish nouns — not all-caps

### Spacing And Layout

| Token | Value | Notes |
|-------|-------|-------|
| Base unit | 10px | Observed from Firecrawl spacing |
| Section padding Y | 80–120px | Inferred; generous vertical rhythm |
| Section padding X | 24–48px mobile / 64–80px desktop | Inferred |
| Max content width | ~1200–1280px | Inferred from centered columns |
| Grid gap | 24–40px | Cards, security grid, news grid |
| Border radius (buttons) | 8px | Observed on primary + input |
| Border radius (pills) | 999px | Observed on secondary/tab pills |
| Border radius (cards/images) | 0px | Sharp corners on main containers (observed default) |
| Shadow | none / minimal | Flat, editorial — no heavy elevation |

**Layout patterns:**
- Full-width sections on cream background
- Alternating 50/50 text–media splits (text left / carousel right, then reversed)
- Sticky horizontal pill navigation below hero for in-page anchors
- Logo marquee: full-bleed horizontal scroll on `#E6E1D7` band
- Footer: multi-column link grid + oversized wordmark spanning full width

## Components

### Header
- Fixed or static top bar on cream background
- Left: square logo mark (red chevron + wordmark)
- Center/right: text nav links (Samarbetsberättelser, Produkt, Pris, Säkerhet, Media, Om oss)
- Language selector dropdown + "Logga in" text link
- No heavy border; minimal chrome

### Primary Button (CTA)
```
background: #FF1E00
color: #FFFFFF
padding: 12px 24px (inferred)
border-radius: 8px
font: Tektur 500–600, 16px
border: none
shadow: none
```
Label examples: "Boka demo", "Bygg som Nicklas", "Prenumerera"

### Secondary / Text Link
```
color: #0A142D
text-decoration: underline
background: transparent
font: Tektur 400–500, 16px
```
Label examples: "Läs mer", "Läs berättelsen", funding announcement link

### Pill Tab Navigation (in-page)
```
background: #FFFAF0 or #E6E1D7 (subtle contrast)
border-radius: 999px
padding: 8px 16px
font: 14–16px Tektur
```
Horizontal row of anchor links: AI-plattform, Forward Deployed Engineering, Samarbetsberättelser, Säkerhet, Nyheter

### Logo Marquee
- Label: "Uppmärksammat av" in small navy text
- Continuous horizontal scroll of partner logos (SVG/PNG, mixed heights ~40–80px)
- Background band: `#E6E1D7`

### Feature Section Block
- Small section label (h2 scale down)
- Large multi-line headline with red accent words
- 2–3 sentence body paragraph, max ~600px width
- Primary CTA + secondary "Läs mer" link stacked or inline
- Adjacent media: image carousel (4:3 construction photos) OR masonry-style photo grid
- Carousel dots: small circles, active dot filled navy

### Customer Story / Video Block
- Embedded YouTube video (16:9)
- Red geometric banner/ribbon overlay with CTA
- Large square portrait photo
- Blockquote in display type with attribution name below

### Security Cards
- 2-column grid on desktop
- Each card: `#E6E1D7` or cream card bg, small label (ISO 27001 / GDPR), title, body, certification imagery
- Mix of photo backgrounds and icon overlays

### News Cards
- 2-column grid
- Category label ("Nyhetsbrev" / "Nyheter")
- Cover image (16:9 or 3:2)
- Headline + "Läs mer" link

### Newsletter / Form Input
```
background: #FFFAF0
text: #0A142D
border-radius: 8px
border: 1px solid #E6E1D7 (inferred)
padding: 12px 16px
```
Submit uses primary red pill/button styling

### Footer
- Link columns: Hem, Sambetsberättelser, Pris, Produkt, Säkerhet, Media, Om oss, Nyhetsbrev, Karriär, Contact, legal links
- Copyright line: "© Brickanta 2026. Alla rättigheter reserverade"
- Full-width oversized "BRICKANTA" wordmark in navy at bottom
- Cookie settings link

### Cookie Consent Bar
- Fixed bottom, white background, short Swedish copy, "Acceptera alla" dark/navy pill button

## Page Patterns

**Section order (top → bottom):**
1. Hero — headline + CTA + announcement link
2. Logo marquee — social proof
3. Sticky pill nav — in-page anchors
4. AI-plattform — feature + image carousel
5. Forward Deployed Engineering — feature + photo grid
6. Samarbetsberättelser — video + testimonial + portrait
7. Säkerhet — intro + 2 certification cards
8. News — 2 article cards
9. Footer — links + wordmark

**Responsive behavior (inferred):**
- Headlines scale down ~40–50% on mobile
- 50/50 splits stack vertically (text above media)
- Pill nav becomes horizontally scrollable
- Footer columns collapse to 2-col then 1-col

## Imagery and Icons

**Do not reproduce Brickanta's proprietary logos, partner marks, or photography without license.** Use placeholders that match the style.

| Asset role | Reference URL (for style only) |
|------------|-------------------------------|
| Logo mark | `branding.images.logo` — red chevron + wordmark |
| Favicon | SVG chevron mark |
| Hero / OG | Warm-toned brand imagery |
| Feature carousel | On-site construction photography, candid, desaturated warmth |
| FDE grid | Portrait + jobsite photos, mixed aspect ratios in masonry |
| Customer story | Square portrait + red geometric overlay SVG |
| Security | Aerial/job site photos + flat certification icons |
| News | Editorial photo covers |

**Image treatment:** Natural color, slightly warm grade, no heavy filters. Photos bleed edge-to-edge within their columns; no rounded corners on hero/feature images.

## Content Style

- **Language:** Swedish (sv-SE) for this page; professional but direct
- **Voice:** Confident, industry-native, outcome-focused — speaks to "samhällsbyggare" (community builders / construction)
- **Headlines:** Short punchy fragments; comma-separated clauses become line breaks; accent color on product category words
- **CTAs:** Action-oriented Swedish — "Boka demo" (primary), "Läs mer" / "Läs berättelsen" (secondary)
- **Body copy:** 2–4 sentences per block; explains agentic AI value for document analysis, procurement, knowledge base
- **Social proof:** Named customer quotes with full attribution; partner logo strip; funding announcement link

## Agent Build Instructions

1. **Stack:** React + Tailwind CSS (or Next.js App Router) recommended. Load Tektur from Google Fonts.
2. **CSS variables** — seed from tokens above:
   ```css
   :root {
     --color-bg: #FFFAF0;
     --color-surface: #E6E1D7;
     --color-accent: #FF1E00;
     --color-text: #0A142D;
     --color-text-inverse: #FFFFFF;
     --radius-button: 8px;
     --radius-pill: 999px;
     --font-display: 'Tektur', sans-serif;
   }
   ```
3. **Page structure:** Single scrolling landing page with `id` anchors matching pill nav (`#platform`, `#fde`, `#customer-stories`, `#security`, `#news`).
4. **Hero:** Center or left-aligned massive headline; apply accent color via `<span>` on key words; red "Boka demo" button + underlined announcement link below.
5. **Sections:** Repeat the feature block pattern — label, headline, body, CTAs, media — alternating image position.
6. **Marquee:** CSS animation or lightweight library for infinite logo scroll on surface-colored band.
7. **Typography:** Do not substitute Inter/Roboto. Tektur at all scales is essential to the brand feel.
8. **Motion:** Subtle — marquee scroll, carousel fade/slide, no flashy parallax. Hover: slight opacity change on links, no scale transforms.
9. **Accessibility:** Ensure red buttons meet contrast (white on `#FF1E00` passes AA for large text). Provide focus rings on nav and CTAs.
10. **Content:** Use placeholder Swedish copy matching the section structure; do not copy Brickanta's proprietary text verbatim unless authorized.

## Rerun Inputs
```
workflow: firecrawl-website-design-clone
source_url: https://www.brickanta.com/sv/
target_stack: (not specified — default React + Tailwind)
output: DESIGN.md
```
