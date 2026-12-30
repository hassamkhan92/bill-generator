# Electricity Bill Helpdesk Assistant

The application combines a deterministic TypeScript bill-processing core, a Gemini Free Tier vision adapter, a template-preserving CSV generator, and a local Next.js helpdesk UI.

## Requirements

- Node.js 20 or newer
- A Google AI Studio project with Gemini Free Tier access and billing disabled
- The supplied challenge assets in the workspace: `bills/`, `csv/`, and (for development) `train/bills/`

## Configure Gemini

Install dependencies and make a local environment file:

```powershell
npm install
Copy-Item .env.example .env.local
```

Set these values in `.env.local`:

```env
GEMINI_API_KEY=your-google-ai-studio-api-key-here
GEMINI_MODEL=gemini-3.5-flash-lite
```

The key is read by server-side code only. Never use a `NEXT_PUBLIC_` prefix, put the key in client code, or include it in API responses, logs, screenshots, or trajectory files. `.env` and `.env.local` are ignored by Git; `.env.example` contains placeholders only.

Before making a Gemini request, check Google AI Studio's Models page and the project's Rate Limits dashboard for current Free Tier availability and RPM/TPM/RPD limits. These limits can change and are not hardcoded here. Do not enable billing, use a paid model, or switch providers. Quota exhaustion returns a clear error without repeated quota retries.

## Run the local helpdesk UI

From `source/`:

```powershell
npm run dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The server binds to loopback by default. Upload a PNG or JPEG bill (maximum 15 MB) to:

1. Preprocess the image and extract visible bill data using Gemini vision.
2. Normalize and validate the extraction through the shared core pipeline.
3. Run the four official checks and deterministic Q1–Q12 analytics.
4. Generate grounded Q1–Q12 answers, with deterministic prose fallbacks if prose generation is unavailable.
5. Review the image, fields, checks, answers, and editable English/Urdu draft replies. Generate a reply with Gemini from a verified Q&A answer, or type draft text and ask Gemini to rewrite it without adding facts or changing numbers. Staff-entered text is treated as user-provided context, not as verified bill data; review every draft before sending.

The queue and uploaded image bytes are held in server memory for this local session. Remove a case from the queue or stop the server to clear it. Do not expose this unauthenticated local application to a public network. Upload only challenge-provided bills; do not send real customer bills or unnecessary personal information to Gemini. Google AI Studio Free Tier data-use terms may differ from paid services and may allow submitted prompts and responses to be used to improve Google products.

The UI's **Generate challenge CSVs** action uses only processed queue cases whose filenames match every bill ID in the supplied Level 1 template. Upload all required challenge bills first. It writes:

- `../output/level1.csv`
- `../output/level2.csv`

It reads the original templates in `../csv/` and never writes to those source templates. The generated files are validated against the templates before being reported as complete.

## Generate CSVs with the CLI

The CLI uses the same `src/core/` pipeline as the web UI. By default it reads the supplied challenge images and exact templates, then writes only to `../output/`:

```powershell
npm run generate:csvs
```

This command makes Gemini API requests for extraction and (unless disabled) Level 2 prose. To use deterministic Level 2 prose formatting instead:

```powershell
npm run generate:csvs -- --no-llm-prose
```

To validate existing outputs without processing images or making API requests:

```powershell
npm run generate:csvs -- --only-validate
```

Never hand-edit generated CSV cells or modify the original `csv/` templates.

## Development and verification

```powershell
npm test
npm run build       # TypeScript check for core, UI, routes, and tests
npm run build:web   # Optimized production Next.js build
npm start           # Serve the production build on loopback
```

The test fixtures use the five manually reviewed training bills and independent synthetic edge cases. Evaluation answers are not hardcoded in runtime code or tests.

## Application/API notes

- `POST /api/cases`: validate, preprocess, and process an uploaded bill image.
- `GET /api/cases`: list cases in the current server process.
- `GET /api/cases/{caseId}/image`: serve that case's in-memory image.
- `POST /api/cases/{caseId}/ask`: ask a grounded, PII-screened staff question.
- `POST /api/cases/{caseId}/draft`: create a staff-reviewed English or Urdu reply with Gemini from a verified answer (`questionId`) or rewrite staff-entered text (`draftText`, up to 2,000 characters). Both modes apply PII checks; staff must review the result before sending.
- `POST /api/generate-csv`: generate and validate template-ordered CSVs from queued cases.
- `DELETE /api/cases/{caseId}`: remove a case and its image from the process memory.

The in-memory queue is intended for the challenge's local single-process use. A multi-instance or persistent deployment would need an approved shared storage design before deployment.
