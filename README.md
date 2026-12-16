# Shortlist: free job search copilot

1. **Rank titles.** Upload a resume and get the 20 job titles you fit best, ranked by match %, with exact ATS keywords and gaps.
2. **Tailor the resume.** Get a rewrite for each title using the Google XYZ formula. Lines a hiring manager would skip are cut, and nothing is invented (`[add metric]` marks the gaps).
3. **Find roles.** Search for postings from the last 7 days and track them, with LinkedIn, Indeed and careers-page searches already filtered to the past week. Export to Excel or CSV, or copy into Google Sheets.

The app is one static page (`public/index.html`) plus a small Node server with no dependencies (`server.js`). The server proxies AI calls to the **Gemini API**, which has a free tier, and uses Google Search grounding for step 3. Without an API key, the app still works: each step gives a prompt to paste into any free chatbot.

Resumes and progress are stored only in each user's browser (localStorage). The server keeps nothing.

## Run locally

```bash
export GEMINI_API_KEY=your-key   # free at https://aistudio.google.com/apikey
node server.js                   # http://localhost:8080
```

## Deploy to Google Cloud Run

You need the `gcloud` CLI, a GCP project with billing enabled (Cloud Run's free tier covers light use) and a Gemini API key.

```bash
PROJECT=your-project-id
REGION=us-west1
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

# Store the key in Secret Manager (never in the repo)
printf '%s' "$GEMINI_API_KEY" | gcloud secrets create gemini-api-key --data-file=-
PN=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
gcloud secrets add-iam-policy-binding gemini-api-key \
  --member="serviceAccount:${PN}-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor

# Build from source and deploy
gcloud run deploy shortlist --source . --region $REGION --allow-unauthenticated \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest \
  --max-instances 2 --memory 256Mi --timeout 300
```

The command prints the public URL.

### Deploy on every push to GitHub

In the Cloud Run console, open **shortlist** and choose **Set up continuous deployment**. Connect this GitHub repo, pick branch `main`, and choose build type **Dockerfile**. After that, every push to `main` builds and deploys automatically.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | — | Turns the built-in AI on. Without it, the app uses copy-prompt mode. |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Any current Gemini model name |
| `WEB_SEARCH` | on | Set to `off` to disable Google Search grounding |
| `RATE_LIMIT_PER_HOUR` | 30 | AI calls allowed per visitor IP per hour |
| `DAILY_CAP` | 500 | AI calls allowed per instance per day, to protect your quota |

## Things to know before going public

- **Privacy on the free tier:** Google may use prompts sent to the Gemini API free tier to improve its products, and those prompts include users' resumes. If you're inviting strangers, enable billing on the key (the paid tier isn't used for training), or tell users plainly.
- **Abuse:** `/api/ask` is an open AI proxy. The per-IP and daily limits are in memory and best-effort. For heavier traffic, add Cloud Armor rate limiting, reCAPTCHA or Firebase App Check, and set a budget alert.
- **Job links:** links found by search can be stale or wrong. The app tells users to open each one to confirm it's live.
- **Grounding quota:** Google Search grounding has its own free daily limit, separate from the model's. Check the current numbers on the Gemini API pricing page.

## License

MIT
