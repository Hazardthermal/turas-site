# Turas signup site

Static signup page for the Turas Texas Bid Digest and Surplus Deal Alerts, served by GitHub Pages at bids.turasadventure.com.
Source of truth: Hazardthermal/claude `site/`.

## Public bid pages

`tools/build_seo.py` builds `/texas/` (trade, city, county, region, agency and single-bid pages),
`sitemap.xml`, `robots.txt` and `llms.txt` from the Supabase RPC `public_open_bids` (public fields, anon key).
`.github/workflows/seo-pages.yml` reruns it every morning at 6:50 AM Central and commits the result.
Trade and region matching in `tools/tx_match.py` is copied from `digest/weekly.py` in the private repo.
`/bid-help/` is the done-for-you bid help page.
