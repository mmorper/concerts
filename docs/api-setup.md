# API Setup Guide

This document explains how to configure the various APIs needed for the concert data pipeline.

## Overview

The data pipeline uses three Google Cloud services and two music metadata services:
1. **Google Sheets API** - To fetch concert data from your spreadsheet
2. **Google Maps Geocoding API** - To get accurate venue coordinates for the map
3. **Google Places API (New)** - To fetch venue photos and metadata (v1.3.2+)
4. **setlist.fm API** - To fetch concert setlists for Artist Scene liner notes (v1.5.0+)
5. **Ticketmaster Discovery API** - To fetch upcoming tour dates for artists (v2.0.0+)

Separately, [Google's Analytics MCP server](#google-analytics-mcp-server-claude-on-the-mac) lets
Claude on the Mac read GA4 reports and register custom dimensions. It isn't part of the pipeline.

## Google Sheets API Setup

### 1. Create a Google Cloud Project

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select an existing one
3. Name it something like "Concert Archives"

### 2. Enable the Google Sheets API

1. In your project, go to "APIs & Services" → "Library"
2. Search for "Google Sheets API"
3. Click "Enable"

### 3. Create OAuth 2.0 Credentials

1. Go to "APIs & Services" → "Credentials"
2. Click "Create Credentials" → "OAuth client ID"
3. If prompted, configure the OAuth consent screen:
   - User Type: External
   - App name: "Concert Archives Data Sync"
   - Add your email as developer
   - Scopes: None needed (we'll request at runtime)
4. Application type: "Web application"
5. Name: "Concert Data Import"
6. Authorized redirect URIs: `http://localhost:5173`
7. Click "Create"
8. Save the **Client ID** and **Client Secret**

### 4. Get Refresh Token

Run this one-time setup script:

```bash
# Create a temporary script to get your refresh token
node -e "
const { google } = require('googleapis');
const readline = require('readline');

const oauth2Client = new google.auth.OAuth2(
  'YOUR_CLIENT_ID',
  'YOUR_CLIENT_SECRET',
  'http://localhost:5173'
);

const scopes = ['https://www.googleapis.com/auth/spreadsheets.readonly'];

const authUrl = oauth2Client.generateAuthUrl({
  access_type: 'offline',
  scope: scopes,
});

console.log('Authorize this app by visiting this url:', authUrl);

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

rl.question('Enter the code from that page here: ', (code) => {
  rl.close();
  oauth2Client.getToken(code, (err, token) => {
    if (err) return console.error('Error retrieving access token', err);
    console.log('Your refresh token:', token.refresh_token);
  });
});
"
```

Steps:
1. Replace `YOUR_CLIENT_ID` and `YOUR_CLIENT_SECRET` with your actual values
2. Run the script
3. Open the URL it prints in your browser
4. Authorize the app with your Google account
5. Copy the code from the redirect URL (after `?code=`)
6. Paste it into the terminal
7. Save the **Refresh Token** it prints

### 5. Get Your Sheet ID

From your Google Sheets URL:
```
https://docs.google.com/spreadsheets/d/SHEET_ID_HERE/edit
```

Copy the `SHEET_ID_HERE` part.

### 6. Update .env File

```bash
GOOGLE_SHEET_ID=your_sheet_id
GOOGLE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_client_secret
GOOGLE_REDIRECT_URI=http://localhost:5173
GOOGLE_REFRESH_TOKEN=your_refresh_token
```

## Google Maps Geocoding API Setup

The Google Maps Geocoding API is used to get accurate venue-specific coordinates for displaying concerts on the map.

### 1. Enable the API

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Use the same project you created for Google Sheets (or create a new one)
3. Go to "APIs & Services" → "Library"
4. Search for "Geocoding API"
5. Click "Enable"

### 2. Create API Key for Geocoding

1. Go to "APIs & Services" → "Credentials"
2. Click "Create Credentials" → "API Key"
3. Name it "Geocoding API Key (Server-side)"
4. Copy the API key immediately
5. Click "Edit API key" to restrict it:
   - **Application restrictions**: None (this key is only used server-side during builds)
   - **API restrictions**: Click "Restrict key"
   - **Select APIs dropdown**: Check only "Geocoding API"
   - Click "Save"

### 3. Add to .env File

```bash
GOOGLE_MAPS_API_KEY=your_geocoding_api_key_here
```

**Security Note**: This key is only used in server-side build scripts (`scripts/geocode-venues.ts`). It is never exposed to browsers or committed to the repository.

### 4. Enable Billing (Required)

**Important**: Google requires a payment method on file, but you won't be charged for typical usage (see [DATA_PIPELINE.md](DATA_PIPELINE.md#geocoding-strategy) for cost details).

1. Go to "Billing" in Google Cloud Console
2. Link a payment method (credit card)
3. You're automatically enrolled in the free tier ($200/month credit)


## Complete .env File

Once you have all API credentials, your `.env` file should look like:

```bash
# Google Sheets API
GOOGLE_SHEET_ID=1abc123...xyz
GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-abc123...
GOOGLE_REDIRECT_URI=http://localhost:5173
GOOGLE_REFRESH_TOKEN=1//abc123...

# Google Maps APIs (Separate Keys for Security)
GOOGLE_MAPS_API_KEY=AIzaSyA...    # Geocoding (server-side, API restrictions only)
GOOGLE_PLACES_API_KEY=AIzaSyB...  # Places Photos (client-side, HTTP referrer restrictions)

# Sheet Configuration
SHEET_RANGE=Sheet1!A2:Z1000
```

## Testing Your Setup

Run the data pipeline:

```bash
# Fetch from Google Sheets and process data
npm run build-data
```

## Troubleshooting

### Google Sheets Errors

**"Invalid Credentials"**
- Make sure OAuth 2.0 is configured correctly
- Verify refresh token hasn't expired
- Try regenerating the refresh token

**"Insufficient Permission"**
- Ensure the Google Sheets API is enabled in your project
- Check that the OAuth scopes include spreadsheets.readonly

**"Sheet Not Found"**
- Verify the GOOGLE_SHEET_ID is correct
- Make sure your Google account has access to the sheet


## Rate Limits

- **Google Sheets API**: 100 requests/100 seconds per user (plenty for our use)
- **Google Maps Geocoding API**: 50 requests/second (enforced by rate limiter with 20ms delays)

For implementation details on how caching minimizes API calls, see [DATA_PIPELINE.md - Geocoding Strategy](DATA_PIPELINE.md#geocoding-strategy).

## Google Places API Setup (v1.3.2+)

The Google Places API (New) is used to fetch venue photos, ratings, and metadata for displaying in the Geography Scene map popups and venue detail modals.

### 1. Enable the API

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Use the same project you created for Google Sheets/Geocoding
3. Go to "APIs & Services" → "Library"
4. Search for "Places API (New)"
5. Click "Enable"

**Note**: Make sure you enable **"Places API (New)"**, not the legacy "Places API".

### 2. Create Separate API Key for Places API

⚠️ **IMPORTANT**: Places API requires a **separate API key** from Geocoding because:

- Places photo URLs are embedded in `venues-metadata.json` and served to browsers (client-side)
- Geocoding runs only server-side during builds (never exposed to browsers)
- **You cannot use the same key for both** - they require different security restrictions

**Create the Places API Key:**

1. Go to "APIs & Services" → "Credentials"
2. Click "Create Credentials" → "API Key"
3. Name it "Places API Key (Client-side)"
4. Copy the API key immediately
5. Click "Edit API key" to restrict it:

   **Application restrictions** (REQUIRED for security):

   - Select "HTTP referrers (web sites)"
   - Click "Add an item" and enter your production domain:

     ```text
     https://concerts.morperhaus.org/*
     ```

   - Click "Add an item" again for localhost development:

     ```text
     http://localhost:*
     ```

   - Click "Done"

   **API restrictions**:

   - Select "Restrict key"
   - Check "Places API (New)" only
   - Click "Save"

6. Click "Save" to apply all restrictions

**Why HTTP referrer restrictions matter:**

- Places photo URLs contain the API key as a query parameter (`?key=...`)
- These URLs are visible in `venues-metadata.json` on GitHub and in browser DevTools
- HTTP referrer restrictions prevent unauthorized domains from using your key
- Even if someone copies your key, they can only use it on your authorized domains

### 3. Configure Environment Variables

```bash
GOOGLE_PLACES_API_KEY=your_places_api_key_here
```

Your complete `.env` should now have separate keys:

```bash
# Geocoding (server-side only, API restrictions)
GOOGLE_MAPS_API_KEY=AIzaSyA...

# Places API (client-side, HTTP referrer restrictions)
GOOGLE_PLACES_API_KEY=AIzaSyB...
```

### 3. Verify Billing is Enabled

Places API requires billing to be enabled (same billing account as Geocoding API).

1. Go to "Billing" in Google Cloud Console
2. Verify billing is linked to your project
3. You're automatically enrolled in the free tier ($200/month credit)

### 4. Run Venue Enrichment

Once the API is enabled, you can enrich your venues with photos:

```bash
# Export venues for classification (one-time setup)
npm run export-venues

# Copy the example file and classify your venues
# cp data/example-venue-status.csv data/venue-status.csv
# Edit data/venue-status.csv with your venue classifications
# (active/closed/demolished/renamed)
# See data/README.md for column specifications

# Run enrichment to fetch photos from Places API
npm run enrich-venues
```

### 5. Cost Estimate

Pricing:

- **Text Search**: $32.00 per 1,000 requests
- **Place Details**: $17.00 per 1,000 requests
- **Place Photos**: $7.00 per 1,000 requests

Your Usage:

- Initial run: ~50 active venues = **$2.80**
- Photo refresh (90-day cache): 4×/year = **$11.20/year**
- New venues: ~5/year = **$0.20/year**

**Annual estimate: ~$15/year** (well within $200/month free tier)

### 6. Photo Attribution and Terms

When using photos from Google Places API, you must comply with Google's terms:

- **Attribution is automatic** - Photos include `authorAttributions` metadata with photographer name/profile
- **Display attribution in UI** - When showing venue photos, display the photographer's name
- **Use within Google's ToS** - Photos are licensed for use via Google Maps Platform
- **No downloads/storage** - Photos are served via CDN URLs (not stored locally)
- **Flag inappropriate content** - Each photo includes a `flagContentUri` for reporting issues

For venues with sensitive copyright concerns or low-quality photos, use manual photo curation instead.

For detailed implementation and caching strategy, see [DATA_PIPELINE.md - Venue Enrichment](DATA_PIPELINE.md#5-venue-enrichment-export-venuests-enrich-venuests).

## setlist.fm API Setup (v1.5.0+)

The setlist.fm API is used to fetch concert setlists for the Artist Scene liner notes feature. This allows users to view the actual songs performed at concerts in their collection.

### 1. Create setlist.fm Account

1. Go to [setlist.fm](https://www.setlist.fm/)
2. Click "Sign Up" in the top-right corner
3. Create a free account with your email
4. Verify your email address

### 2. Request API Key

1. Once logged in, go to [API Settings](https://www.setlist.fm/settings/api)
2. Click "Apply for an API key"
3. Fill out the application form:
   - **Application name:** "Morperhaus Concert Archives" (or your project name)
   - **Application URL:** https://concerts.morperhaus.org (your production URL)
   - **Description:** "Personal concert archive visualization project. Fetching setlists for concerts I've attended to display in an interactive artist detail view."
   - **API version:** 1.0
   - **Expected API calls:** "Low volume - personal project with <100 unique concerts. Estimated 10-50 API calls per day."
4. Submit the application
5. Wait for approval (typically 1-3 business days)
6. Once approved, your API key will appear in the API Settings page

### 3. Configure Environment Variable

Once you receive your API key, add it to your `.env` file:

```bash
# setlist.fm API (client-side, rate-limited by key)
VITE_SETLISTFM_API_KEY=your_setlistfm_api_key_here
```

**Important Notes:**

- The API key is prefixed with `VITE_` because it's used client-side (browser)
- setlist.fm API keys are **safe to expose in client-side code** (common practice)
- The key is rate-limited per key (not per domain)
- There is no domain restriction - the key works from any origin
- Monitor your usage at [setlist.fm/settings/api](https://www.setlist.fm/settings/api)

### 4. Verify Setup

Test your API key with a simple request:

```bash
curl -X GET "https://api.setlist.fm/rest/1.0/search/setlists?artistName=The+National&cityName=Brooklyn" \
  -H "Accept: application/json" \
  -H "x-api-key: your_api_key_here"
```

You should receive a JSON response with setlist data. If you get a 401 error, your API key is invalid.

### 5. API Usage & Rate Limits

**Rate Limits:**
- No explicit rate limit documented in the API docs
- Fair use policy applies - be respectful
- Recommended self-imposed limit: 5 requests/second max
- The app implements 24-hour client-side caching to minimize requests

**Expected Usage:**
- Initial development/testing: ~50-100 requests
- Typical user session: 3-5 setlist fetches
- Daily usage (10 users): ~30-50 requests
- Monthly usage: ~900-1,500 requests
- **Cost: $0** (completely free API)

**Data Availability:**
- setlist.fm is community-contributed
- Not all concerts will have setlists (expected hit rate: 40-60%)
- Older shows (pre-2000) less likely to have data
- Popular artists more likely to be documented
- Users can contribute missing setlists to the community

### 6. Attribution Requirements

When displaying setlists, you must:

- ✅ Include "via setlist.fm" attribution text (implemented in LinerNotesPanel)
- ✅ Link to setlist.fm when possible
- ✅ Respect the community-contributed nature of the data
- ✅ Encourage users to contribute missing setlists

The liner notes panel includes proper attribution at the bottom of each setlist display.

### 7. Troubleshooting

**"401 Unauthorized" Error:**
- Verify your API key is correct in `.env`
- Ensure you're including the `x-api-key` header
- Check that your API key application was approved

**"No setlists found" (empty results):**
- Normal - not all concerts have setlists on setlist.fm
- Try searching manually at [setlist.fm](https://www.setlist.fm/) to verify
- Encourage users to contribute missing setlists

**"Rate limit exceeded" (429 error):**
- Reduce request frequency
- Check for infinite loops or redundant calls
- Verify caching is working correctly

**Incorrect setlist returned:**
- Fuzzy matching may return close but not exact matches
- Check artist name, date, and venue name spelling
- Report matching issues for future tuning

### 8. Development vs Production

**Development:**
- Use the same API key for development and production
- Test with known concerts that have setlists (e.g., popular artists)
- Monitor console for API errors

**Production:**
- Same API key works in production (no domain restrictions)
- Monitor API usage in setlist.fm dashboard
- Set up error tracking to catch failed requests

### Complete .env File

Your `.env` should now include:

```bash
# Google Sheets API
GOOGLE_SHEET_ID=1abc123...xyz
GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-abc123...
GOOGLE_REDIRECT_URI=http://localhost:5173
GOOGLE_REFRESH_TOKEN=1//abc123...

# Google Maps APIs (Separate Keys for Security)
GOOGLE_MAPS_API_KEY=AIzaSyA...    # Geocoding (server-side, API restrictions only)
GOOGLE_PLACES_API_KEY=AIzaSyB...  # Places Photos (client-side, HTTP referrer restrictions)

# setlist.fm API (v1.5.0+)
VITE_SETLISTFM_API_KEY=your_setlistfm_api_key_here

# Sheet Configuration
SHEET_RANGE=Sheet1!A2:Z1000
```

For implementation details and design specifications, see [docs/specs/future/setlist-liner-notes.md](specs/future/setlist-liner-notes.md).

## Ticketmaster Discovery API Setup (v2.0.0+)

The Ticketmaster Discovery API is used to fetch upcoming tour dates for artists in the Artist Scene. This allows users to discover when their favorite artists are touring and get direct ticket purchase links.

### 1. Create Ticketmaster Developer Account

1. Go to [Ticketmaster Developer Portal](https://developer.ticketmaster.com/)
2. Click "Get Your API Key" or "Sign Up"
3. Create a free account with your email
4. Verify your email address

### 2. Get API Key

1. Log in to [Ticketmaster Developer Portal](https://developer.ticketmaster.com/)
2. Go to "My Apps" or click "Get Your API Key"
3. Click "Create New App"
4. Fill out the form:
   - **App Name:** "Morperhaus Concert Archives" (or your project name)
   - **Description:** "Personal concert archive visualization project with upcoming tour dates feature"
5. Submit and your API key will be generated immediately
6. Copy the **Consumer Key** (this is your API key)

### 2. Configure Environment Variable

Add your API key to your `.env` file:

```bash
# Ticketmaster Discovery API (v2.0.0+)
VITE_TICKETMASTER_API_KEY=your_ticketmaster_api_key_here
```

**Important Notes:**

- The API key is prefixed with `VITE_` because it's used client-side (browser)
- Ticketmaster API keys are designed for client-side use
- The key is rate-limited per key (5,000 API calls/day, 5 requests/second)
- Monitor your usage in the [Ticketmaster Developer Dashboard](https://developer-acct.ticketmaster.com/user/login)

### 3. Verify Setup

Test your API key with a simple request:

```bash
curl -X GET "https://app.ticketmaster.com/discovery/v2/attractions.json?keyword=Pearl+Jam&apikey=your_api_key_here"
```

You should receive a JSON response with artist/attraction data. If you get a 401 error, your API key is invalid.

### 4. API Usage & Rate Limits

**Rate Limits (Free Tier):**

- 5,000 API calls per day
- 5 requests per second
- Automatically enforced by Ticketmaster
- Exceeded limits return 429 "Too Many Requests" error

**Expected Usage:**

- Initial development/testing: ~50-100 requests
- Typical user session: 4-6 tour date fetches (2 API calls per artist: search + events)
- Daily usage (10 users): ~40-60 requests
- Monthly usage: ~1,200-1,800 requests
- **Well within free tier limits**
- **Cost: $0** (completely free)

**Caching Strategy:**

- 24-hour client-side caching to minimize API calls
- Artist name normalization fallback (try exact match, then remove "The")
- Empty results cached to prevent repeated failed lookups

**Data Availability:**

- Excellent coverage for actively touring artists
- Comprehensive event data with ticket links
- Not all artists will have upcoming events (normal condition)
- Best coverage for major touring acts and large venues

### 5. API Endpoints Used

The tour dates feature uses two Discovery API endpoints:

**1. Attractions Search (find artist ID):**

```
GET https://app.ticketmaster.com/discovery/v2/attractions.json?keyword={artist_name}&apikey={api_key}
```

**2. Events Search (fetch tour dates):**

```
GET https://app.ticketmaster.com/discovery/v2/events.json?attractionId={attraction_id}&sort=date,asc&apikey={api_key}
```

**Response:**

- Sorted list of upcoming events (empty if none)
- Each event includes: date/time, venue, city, state, country, ticket offers with URLs
- Direct links to Ticketmaster ticket purchase pages

### 6. Development vs Production

**Development:**

- Use the same API key for development and production
- No domain restrictions or CORS configuration needed
- Test with known touring artists (e.g., Pearl Jam, The National, Foo Fighters)
- Monitor console for API errors and rate limit warnings

**Production:**

- Same API key works in production
- No additional configuration needed
- Monitor usage in Ticketmaster Developer Dashboard
- Set up error tracking to catch failed requests

### 7. Troubleshooting

**"401 Unauthorized" Error:**

- Verify your API key is correct in `.env`
- Ensure you're using the Consumer Key (not Consumer Secret)
- Check that your Ticketmaster developer account is active

**Empty Results (no events):**

- Normal - artist has no upcoming tour dates
- Or artist not found in Ticketmaster database
- Show "No upcoming shows" message gracefully
- Consider manual fallback for artist name variations

**"429 Too Many Requests" Error:**

- You've exceeded the rate limit (5 req/sec or 5,000/day)
- Verify caching is working correctly
- Check for infinite loops or redundant API calls
- Wait and retry with exponential backoff

**"Attraction not found" (search returns empty):**

- Artist name too generic or misspelled
- Try normalized version (remove "The ", trim whitespace)
- Some historical/inactive bands may not be in Ticketmaster's database
- Show "No upcoming shows" gracefully

### Complete .env File

Your `.env` should now include:

```bash
# Google Sheets API
GOOGLE_SHEET_ID=1abc123...xyz
GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-abc123...
GOOGLE_REDIRECT_URI=http://localhost:5173
GOOGLE_REFRESH_TOKEN=1//abc123...

# Google Maps APIs (Separate Keys for Security)
GOOGLE_MAPS_API_KEY=AIzaSyA...    # Geocoding (server-side, API restrictions only)
GOOGLE_PLACES_API_KEY=AIzaSyB...  # Places Photos (client-side, HTTP referrer restrictions)

# setlist.fm API (v1.5.0+)
VITE_SETLISTFM_API_KEY=your_setlistfm_api_key_here

# Ticketmaster Discovery API (v2.0.0+)
VITE_TICKETMASTER_API_KEY=your_ticketmaster_api_key_here

# Sheet Configuration
SHEET_RANGE=Sheet1!A2:Z1000
```

For implementation details and design specifications, see [docs/specs/implemented/upcoming-tour-dates.md](specs/implemented/upcoming-tour-dates.md).

## SEO Tool APIs (v3.7.0+)

The `/seo` command uses Google Search Console and Google Analytics 4 APIs to provide deeper SEO insights. These credentials are **separate** from the Google Sheets credentials above because they require different OAuth scopes.

### Why Separate Credentials?

| API | Scope | Purpose |
|-----|-------|---------|
| Google Sheets | `spreadsheets.readonly` | Read concert data from spreadsheet |
| Search Console | `webmasters.readonly` | SEO performance data (impressions, clicks) |
| Analytics 4 | `analytics.readonly` | User behavior data (bounce rate, sessions) |

The SEO tool stores credentials in `~/.seo-analyzer/credentials.json` (your home directory), not in `.env`, for security isolation.

### Quick Start: Interactive Setup

The easiest way to configure the SEO tool:

```bash
npm run seo -- --setup
```

This launches an interactive wizard that:
1. Guides you through creating Google Cloud credentials
2. Opens your browser for OAuth authorization
3. Saves credentials securely to your home directory
4. Optionally configures backlink APIs (Ahrefs/SEMrush)

### Manual Setup: Google Search Console & Analytics

If you prefer manual configuration:

#### 1. Create Google Cloud Project

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project (e.g., "SEO Analyzer")
3. Enable these APIs:
   - **Search Console API** (not "Webmaster Tools API")
   - **Google Analytics Data API** (for GA4)

#### 2. Create OAuth Credentials

1. Go to "APIs & Services" → "Credentials"
2. Click "Create Credentials" → "OAuth client ID"
3. Configure OAuth consent screen:
   - User Type: External (or Internal if Google Workspace)
   - App name: "SEO Analyzer"
   - Scopes: Add `webmasters.readonly` and `analytics.readonly`
4. Application type: **Desktop app**
5. Name: "SEO Analyzer Desktop"
6. Click "Create" and save the **Client ID** and **Client Secret**

#### 3. Run OAuth Flow

```bash
npm run seo -- --setup
```

When prompted:
1. Enter your Client ID
2. Enter your Client Secret
3. Browser opens → Sign in with Google
4. Authorize the requested scopes
5. Credentials are saved automatically

#### 4. Verify Access

```bash
npm run seo
```

You should see "Google (GSC/GA4): ✅ Configured" in the credential summary.

### Property Mapping

The SEO tool needs to know which GSC property and GA4 property correspond to your site.

**Google Search Console Property:**
- Find your property URL in [Search Console](https://search.google.com/search-console)
- Format: `sc-domain:concerts.morperhaus.org` or `https://concerts.morperhaus.org/`

**GA4 Property ID:**
- Find in [Google Analytics](https://analytics.google.com/) → Admin → Property Settings
- Use the **numeric ID** (e.g., `123456789`), NOT the Measurement ID (`G-XXXXXX`)

The setup wizard will prompt for these, or add them to `~/.seo-analyzer/credentials.json`:

```json
{
  "version": 1,
  "google": {
    "clientId": "...",
    "clientSecret": "...",
    "refreshToken": "..."
  },
  "properties": {
    "https://concerts.morperhaus.org": {
      "gscProperty": "sc-domain:concerts.morperhaus.org",
      "ga4PropertyId": "123456789"
    }
  }
}
```

### Backlink APIs (Optional)

For backlink analysis, you can optionally configure Ahrefs or SEMrush:

**Ahrefs:**
1. Get API key from [Ahrefs API](https://ahrefs.com/api)
2. Requires paid Ahrefs subscription
3. Add to credentials during `--setup` or manually:
   ```json
   {
     "ahrefs": {
       "apiKey": "your_ahrefs_api_key"
     }
   }
   ```

**SEMrush:**
1. Get API key from [SEMrush Developer Portal](https://www.semrush.com/api/)
2. Requires paid SEMrush subscription
3. Add to credentials during `--setup` or manually:
   ```json
   {
     "semrush": {
       "apiKey": "your_semrush_api_key"
     }
   }
   ```

**Note:** Backlink APIs are optional. The SEO tool provides valuable insights with just Google APIs, or even crawl-only mode.

### Environment Variable Alternative

If you prefer environment variables over the credentials file:

```bash
# Add to .env (NOT committed to git)
GOOGLE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_client_secret
GOOGLE_REFRESH_TOKEN=your_refresh_token

# Optional backlinks
AHREFS_API_KEY=your_ahrefs_key
SEMRUSH_API_KEY=your_semrush_key
```

Environment variables take precedence over the credentials file.

### Credential Priority

The SEO tool checks credentials in this order:
1. Environment variables (`.env`)
2. Config file (`~/.seo-analyzer/credentials.json`)
3. Interactive OAuth flow (prompted if neither exists)

### Running Without Credentials

The SEO tool works without any API credentials in **crawl-only mode**:

```bash
npm run seo
# Shows: "Running in crawl-only mode"
```

This provides:
- Technical foundation analysis (sitemap, robots.txt)
- Meta tag analysis
- Heading structure
- Response time measurements
- Basic scoring

You'll miss:
- Search Console data (impressions, clicks, CTR)
- Analytics data (bounce rate, sessions)
- Cross-source correlation insights
- Backlink analysis

### Data Lag & Caching

**Google Search Console:**
- Data has 2-3 day lag (Google's limitation)
- New properties take 2-4 weeks for data

**Google Analytics 4:**
- Near real-time data
- Historical data immediately available

**Caching:**
| Source | Cache TTL | Rationale |
|--------|-----------|-----------|
| GSC | 3 days | Matches Google's data lag |
| GA4 | 1 day | Fresher data available |
| Backlinks | 14 days | Changes slowly |

### Troubleshooting

**"Google (GSC/GA4): ⬚ Not configured"**
- Run `npm run seo -- --setup` to configure
- Or check environment variables are set

**"Failed to refresh access token"**
- Refresh token may have expired
- Run `npm run seo -- --setup` to re-authorize

**"Property not found" in GSC**
- Verify property URL matches exactly
- Check you have owner/full access in Search Console

**"GA4: Property not found"**
- Use numeric Property ID, not Measurement ID
- Verify you have viewer access in Analytics

**"Awaiting data" for new properties**
- Normal for new Search Console properties
- Wait 2-4 weeks for data to populate

### Cost

All SEO tool APIs are **free**:
- Google Search Console API: Free
- Google Analytics Data API: Free (within quotas)
- Ahrefs/SEMrush: Requires paid subscription (optional)

### Security Notes

- Credentials stored in `~/.seo-analyzer/` are **outside** your project
- Never commit credentials to version control
- The credentials file is automatically excluded from git
- OAuth tokens auto-refresh, no manual renewal needed

## Best Practices

1. **Run the pipeline when you've added new concerts** to your Google Sheet
2. **Don't commit your .env file** - it contains secrets
3. **Commit the generated JSON files** - they're the source of truth for the app
4. **Keep API keys secure** - treat them like passwords

## Expected Cost

Both APIs stay within free tiers for typical usage:

- **Google Sheets API**: Free tier (60 reads/minute per user)
- **Google Maps Geocoding API**: $200/month free tier

**Total monthly cost: $0**

For detailed cost analysis and caching strategy, see [DATA_PIPELINE.md - Geocoding Strategy](DATA_PIPELINE.md#geocoding-strategy).

---

## Google Analytics MCP server (Claude on the Mac)

Google's [`analytics-mcp`](https://github.com/googleanalytics/google-analytics-mcp) (published
under the `googleanalytics` GitHub organisation) gives Claude Code or Claude Desktop on the Mac
access to the concerts GA4 property:

- **Read-only by default:** reports, funnels, conversions, real-time, the property's details and
  its existing custom dimensions (`run_report`, `run_realtime_report`, `get_custom_dimensions_and_metrics`, …).
- **Writes only when started with `--allow-write`** (version 1.1.0 and later):
  `create_custom_dimension`, `create_key_event` and `create_property_annotation`. This is how the
  custom dimensions in #617, #35 and #36 can be registered from a chat.

It runs **on the Mac only**, signed in as you. It can't run in a Claude Code cloud session (the
sign-in is a file of Google credentials, not an API key), and none of its credentials belong in
this repository.

**What you need:** the Editor role on the GA4 property (Measurement ID `G-VKSC8MCN5N`, the
public ID already in the site's pages), and on the Mac `pipx` and the Google Cloud CLI:

```bash
brew install pipx
brew install --cask google-cloud-sdk   # if Homebrew says it was renamed (gcloud-cli), use that
pipx ensurepath
```

### 1. A Google Cloud project with the two Analytics APIs

1. In the [Google Cloud Console](https://console.cloud.google.com/), pick a project you own. The
   one from [Google Sheets API Setup](#google-sheets-api-setup) is fine.
2. **APIs & Services → Library:** enable the **Google Analytics Admin API** and the **Google
   Analytics Data API**.
3. **APIs & Services → OAuth consent screen:** if the project has none, create one.
   - **Signing in with a Google Workspace account** (your own domain): choose user type
     **Internal**. The sign-in then lasts until you revoke it.
   - **Signing in with a personal Gmail account:** choose **External** and add yourself as a test
     user. While the app's publishing status is **Testing**, Google expires the sign-in after
     7 days, so step 3 would need redoing every week. To avoid that, click **Publish app** (status
     In production). It stays unverified, which only means Google shows an "unverified app"
     warning when you sign in; it's for your account alone.

### 2. An OAuth client for the sign-in

1. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Desktop app**,
   name it `analytics-mcp`.
2. Download its JSON. It holds a client secret: save it in 1Password ("GA MCP OAuth client") and
   keep the file **outside this repository**:
   ```bash
   mkdir -p ~/.config/analytics-mcp
   mv ~/Downloads/client_secret_*.json ~/.config/analytics-mcp/client.json
   chmod 600 ~/.config/analytics-mcp/client.json
   ```

### 3. Sign in once

```bash
gcloud auth application-default login \
  --scopes=https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/analytics.edit,https://www.googleapis.com/auth/cloud-platform \
  --client-id-file="$HOME/.config/analytics-mcp/client.json"
```

A browser window asks you to approve. `gcloud` then writes your refresh token to
`~/.config/gcloud/application_default_credentials.json`. That file is a credential: it stays on
the Mac, and other tools that use Google's "application default credentials" on the Mac will use
it too. Leave out the `analytics.edit` scope if you never want writes.

### 4. Add it to Claude

Pinned, read-only (the everyday setting). Replace `<project-id>` with the Cloud project's ID:

```bash
claude mcp add analytics-mcp --scope user -e GOOGLE_CLOUD_PROJECT=<project-id> \
  -- pipx run --spec analytics-mcp==1.1.0 analytics-mcp
```

For setup work, remove it and add it again with writes on, then switch back afterwards:

```bash
claude mcp remove analytics-mcp --scope user
claude mcp add analytics-mcp --scope user -e GOOGLE_CLOUD_PROJECT=<project-id> \
  -- pipx run --spec analytics-mcp==1.1.0 analytics-mcp --allow-write
```

Claude Desktop takes the same server in its MCP settings: `command` is `pipx`, `args` are
`run --spec analytics-mcp==1.1.0 analytics-mcp` (plus `--allow-write` for setup), and
`GOOGLE_CLOUD_PROJECT` goes under `env`, not in `args`.
Check that it works by asking Claude to list your Google Analytics accounts: the concerts
property should be there.

### Using it, and the care it needs

- **Check before approving a write.** A custom dimension counts against the property's limit (50
  event-scoped on a standard property), and its event parameter can't be changed afterwards. Check
  the name and the parameter (case-sensitive, as the site sends it) before approving the tool
  call. Claude asks before each one.
- **Dimensions aren't retroactive:** data sent before one exists can't be broken down by it.
- **Keep `--allow-write` off** except while doing setup.
- **To revoke:** `gcloud auth application-default revoke`, then delete the OAuth client in the
  Cloud Console. Where these credentials live: [`SECRETS.md`](./SECRETS.md).
