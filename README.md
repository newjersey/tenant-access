# Tenant Access

A affordable housing application for the New Jersey Housing and Mortgage Finance Agency (NJHMFA) developed with the New Jersey Innovation Authority (NJIA). This application provides a searchable list of properties for potential tenants. Future features may include property manager and tenant accounts, and listing management.

## Table of Contents

1. [Architecture](#architecture)
2. [Installation](#installation)
3. [Infrastructure](#infrastructure)
4. [ProfileNJ Integration](#profilenj-integration)
5. [Database Migrations](#database-migrations)
6. [Usage](#usage)
7. [Testing](#testing)
8. [Code Quality](#code-quality)
9. [Monitoring](#monitoring)
10. [Analytics and Feedback](#analytics-and-feedback)
11. [License](#license)
12. [Disclaimer](#disclaimer)

## Architecture

This is a monorepo with npm, with both frontend and backend in Typescript. The frontend, in `app/`, is a React application. The backend, in `api/`, is AWS CDK-managed infrastructure.

### Built With

- [AWS CDK](https://aws.amazon.com/cdk/) - Amazon Web Services Cloud Development Kit
- [PostgreSQL](https://www.postgresql.org/) - SQL database
- [React](https://react.dev/) - UI library
- [React Router](https://reactrouter.com/) - Client-side routing
- [TypeScript](https://www.typescriptlang.org/) - Type-safe JavaScript
- [Vite](https://vite.dev/) - Build tool and dev server
- [Vitest](https://vitest.dev/) - Unit testing framework
- [Testing Library](https://testing-library.com/) - Component testing utilities
- [Playwright](https://playwright.dev/) - End-to-end frontend testing
- [Biome](https://biomejs.dev/) - Linting and formatting
- [Husky](https://typicode.github.io/husky/) - Git hooks

See the package.json for the full list of dependencies and versions.

### Project Structure

```
tenant-access/
├── app/                # Frontend application workspace (React + Vite)
│   ├── src/            # Application source code
│   ├── public/         # Static assets
│   └── package.json    # App-specific dependencies
├── api/                # Backend workspace (AWS Lambda, TypeScript)
    ├── fixtures/       # Example HTML and JSON for use in backend tests
    ├── infrastructure/ # CDK
    ├── migrations/     # SQL database migrations
│   ├── src/            # Lambda handler source code
│   └── package.json    # API-specific dependencies
├── .github/            # GitHub workflows and templates
├── .husky/             # Git hooks (typecheck)
└── package.json        # Root workspace configuration
```

The `api` workspace is configured for a Node runtime (its own `tsconfig.json`, separate from the frontend).

## Installation

Securely obtain `api/.env.dev`, `api/.env.prod`, and `app/.env.local` from a teammate.

### Prerequisites

- Node.js (version specified in `.nvmrc`)
- npm (comes with Node.js)

### Setup

```bash
git clone https://github.com/newjersey/tenant-access

cd tenant-access

npm install
```

### Adding Dependencies

This is an npm workspace monorepo: the root `package.json` owns the workspace configuration and the single `package-lock.json`, and dependencies are hoisted to the root `node_modules`. **Always install from the repository root**, targeting the `app` workspace:

```bash
# Runtime dependency for the app
npm install <package> --workspace=app

# Dev-only dependency for the app
npm install --save-dev <package> --workspace=app
```

Commit the updated `app/package.json` and the root `package-lock.json` together in the same change. CI runs `npm ci`, which installs strictly from the committed lockfile and fails if it is out of sync with `package.json`.

### Local DB Setup

To run a DB locally for dev or tests, we need containerization [as described in the Engineering Wiki](https://newjersey.github.io/innovation-engineering/tech-recommendations/infrastructure/#containerization). GitHub Actions on ubuntu will run the equivalent with a pre-installed docker so you can skip this if you want to just rely on GitHub Actions.

If you want to also be able to run the db locally:

```
brew install colima docker docker-compose

# you may need to explicitly link docker compose on your local machine like in these two lines
mkdir -p ~/.docker/cli-plugins
ln -sfn "$(brew --prefix)/lib/docker/cli-plugins/docker-compose" ~/.docker/cli-plugins/docker-compose

colima start --vm-type=vz --vz-rosetta --mount-type=virtiofs

# optional: this makes colima run in background, even persisting across reboots
brew services start colima

# if you ever need to reset the db because of a migration:
npm run dev:db:reset
```

If any new file imports a DB connection, it will be automatically added to the DB tests for coverage purposes. If you definitely don't need DB tests for this file, you can add it to `EXEMPT` in `vitest.db.config.ts`.

## Infrastructure

This project uses the AWS CDK to deploy its infrastructure. To make updates:

1. Edit `api/infrastructure/lib/tenant-access-stack.ts`
2. With AWS credentials for the target account in your environment, run `npm run deploy:dev` or `npm run deploy:prod` from the `api` directory.
  2a. Don't run `npx cdk deploy` directly; the script loads the matching `api/.env.dev` or `api/.env.prod` and fails if your AWS credentials are for a different account than that file expects.
  2b. Any extra arguments are passed through to `cdk deploy`.

### Temporary Data Infrastructure

This part of the infrastructure should only be running while the legacy application is still the source of truth. Once our application can serve as the source of truth, the EventBridge Scheduler, ScrapeListings Lambda, ScrapedDataBucket, and ParseListings Lambda can all be deprecated (the UpdateListings Lambda and ListingsDatabase would remain).

```mermaid
flowchart TD
    A@{ shape: stadium, label: "NightlyScrapeSchedule
    EventBridge Scheduler" }
    B@{ shape: rect, label: "ScrapeListingsFunction
    Lambda" }
    C@{ shape: lin-cyl, label: "ScrapedDataBucket
    S3 Bucket" }
    D@{ shape: rect, label: "ParseListingsFunction
    Lambda" }
    E@{ shape: rect, label: "UpdateListingsFunction
    Lambda" }
    F@{ shape: cyl, label: "ListingsDatabase
    RDS Postgres" }
    G@{ shape: docs, label: "ScrapeDetailsQueue" }
    H@{ shape: rect, label: "ScrapeDetailsFunction" }
    I@{ shape: rect, label: "UpdateDetailsFunction" }
    J@{ shape: lin-cyl, label: "ListingImagesBucket" }
    K@{ shape: sm-circ }
    L@{ shape: rect, label: "GeocodeListingFunction" }
    M@{ shape: rect, label: "UpdateGeocodesFunction" }
    N@{ shape: cloud, label: "Census Geocoder
    batch API" }

    A --> |midnight Eastern triggers| B
    B --> |writes ~14MB raw/YYYY-MM-DD/listings.html| C
    C --> |OBJECT_CREATED in raw/ triggers| K --> D
    D --> |writes ~3MB parsed/YYYY-MM-DD/listings.json| C
    C --> |OBJECT_CREATED in parsed/ triggers| E
    E --> |upserts + reconciles shown_to_public| F
    E --> |enqueues any listings needing details| G
    G --> |triggers| H
    H --> |writes details/UID.json| C
    C --> |OBJECT_CREATED in details/ triggers| I
    I --> |uploads images| J
    I --> |saves details| F
    E --> |writes geocode-requests/TIMESTAMP.json| C
    C --> |OBJECT_CREATED in geocode-requests/ triggers| L
    L --> |gets lat/lngs for addresses| N
    L --> |writes geocode/TIMESTAMP.json| C
    C --> |OBJECT_CREATED in geocode/ triggers| M
    M --> |saves lat/lng| F
```

### Application Backend

Performance considerations:
* Searches only return 20 results at a time
* Pagination and counting only go 1001 deep into results
* Lambda instances and DB connections are capped to not make our costs explode in a worst-case scenario

```mermaid
flowchart TD
  A@{ shape: sl-rect, label: "Request" }
  B@{ shape: trapezoid, label: "API Gateway"}
  C@{ shape: rounded, label: "Search Lambda"}
  D@{ shape: cyl, label: "ListingsDatabase RDS Postgres" }
  F@{ shape: lin-cyl, label: "ListingImagesBucket" }
  G@{ shape: rounded, label: "Auth Lambda" }
  H@{ shape: hexagon, label: "ProfileNJ" }
  I@{ shape: rounded, label: "Manager Listings Lambda" }
  J@{ shape: rounded, label: "Manager Listing Photos Lambda" }
  K@{ shape: rounded, label: "Session Lambda" }
  L@{ shape: hexagon, label: "GuardDuty" }
  M@{ shape: rounded, label: "Process Listing Photo Lambda" }

  A --> B
  B --> |within rate limit| C
  C --> |queries| D
  B --> |serves photos from| F
  B --> |within rate limit| G
  G --> |interacts with| H
  G --> |interacts with| K
  K --> |interacts with| D
  B --> |within rate limit| I
  I --> |interacts with| D
  B --> |within rate limit| J
  J --> |interacts with| D
  J --> |uploads to quarantine/, deletes from photos/| F
  F --> |scans quarantine/| L
  L --> |scan results, via EventBridge| M
  M --> |promotes quarantine/ to photos/| F
  M --> |appends photo keys| D
```

### Endpoints

<details>
<summary><code>/listings/search?page=3&location=newark</code></summary>

Returns JSON of max-20 listings, plus the total count (max 1001) of listings that meet search criteria.

Increment `page` to get later pages of results. Any number above 50 reverts to 50.

Change `location` (ONLY searches by city name right now), or make it blank to return all locations
</details>

<details>
<summary><code>/photos/{listing_uid}/{image_id}.{jpg|png|webp}</code></summary>

Returns image from S3 bucket
</details>

<details>
<summary><code>/auth/*</code></summary>

All the following endpoints are handled by the Auth Lambda.

* `/auth/login`: Forwards user to ProfileNJ to Login, or Register with `?screen_hint=signup`. See [below](#login-or-create-account) for underlying flow.

* `/auth/callback`: Forwarded here from ProfileNJ on successful login. See [below](#login-or-create-account) for underlying flow.

* `/auth/logout`: Forwards user to ProfileNJ to Logout. See [below](#logout) for underlying flow.

* `/auth/session`: Returns whether signed in, and any other data from cookie. See [below](#session) for underlying flow.
</details>

<details>
<summary><code>/manager/listings</code></summary>

GET:
If the `session` Cookie contains a valid token, this returns a JSON of listings owned by the signed-in user.

POST:
If the `session` Cookie contains a valid token, this creates a new listing associated with the signed-in user.
</details>

Listings created here carry details the scraped ones don't (those fields are `null`):

| Field | Values | Notes |
|---|---|---|
| `units` | whole number, 1-50 | Defaults to 1 on create |
| `squareFeet` | whole number, 1-5000 | Per unit |
| `pricingType` | `fixed_price`, `income_based`, `median_income_based` | Required to publish (listed in `missingFields` as `pricingType`) |
| `selectionMethod` | `first_come_first_served`, `waitlist`, `lottery` | Optional |
| `expiresAt` | timestamp or `null` | Set to 90 days out when published, and pushed back to 90 days out by each edit of a published listing. `null` for drafts. Expired listings drop out of public search but stay visible to their manager and by direct link. Scraped listings never expire. |

<details>
<summary><code>/manager/listings/:uid</code></summary>

If the `session` Cookie contains a valid token for the owner of the given `uid`...

GET:
Returns the listing. (Otherwise returns 404, same as if the `uid` was not valid at all).

PUT:
Updates the listing.

PATCH:
Updates the listing.

DELETE:
Deletes the listing.
</details>

<details>
<summary><code>/manager/listings/{uid}/photos</code></summary>

If the `session` Cookie contains a valid token for the owner of the given `uid`...

POST:
Uploads a photo to that listing. Must be a JPEG, PNG, or WebP under 20MB (resized in browser to under 4MB). The listing can have at most 20 photos.

Returns 202 with the `pendingKey` the photo will have once it's been processed. See [Photo Uploads](#photo-uploads).

</details>

<details>
<summary><code>/manager/listings/{uid}/photos/{file}</code></summary>

If the `session` Cookie contains a valid token for the owner of the given `uid`...

DELETE:
Removes the photoKey from the listing, then removes the image file from S3.

</details>

### Photo Uploads

Uploads land in a `quarantine/` prefix that nothing serves. GuardDuty scans each one, and only clean ones are re-encoded as .webp into `photos/` and added to the listing.

```mermaid
sequenceDiagram
    autonumber
    participant App as React App<br/>(browser)
    participant PL as Manager Listing Photos Lambda<br/>api.../manager/listings/{uid}/photos
    participant Q as ListingImagesBucket<br/>quarantine/
    participant GD as GuardDuty
    participant P as Process Listing Photo Lambda<br/>(in VPC)
    participant Pub as ListingImagesBucket<br/>photos/
    participant D as DB

    Note over App: resize if over 4 MB
    App->>PL: POST image
    PL->>Q: upload image
    PL-->>App: 202 pendingKey photos/{uid}/{uuid}.{ext}

    Q->>GD: new objects get scanned
    Note over GD: failures delete and alert
    GD->>P: passes

    Note over P: decodes and re-encodes with sharp
    P->>Pub: promotes to public
    P->>D: appends to listing in DB
```

### Frontend Hosting

The React app in `app/` is hosted by AWS Amplify, which is **not** managed by the CDK stack in
this repo. Each AWS account has its own Amplify app connected to this GitHub repository,
watching a single branch:

| Branch | AWS account |
| --- | --- |
| `dev` | Dev |
| `main` | Prod |

Pushing to one of those branches triggers an Amplify build automatically through a [webhook](https://github.com/newjersey/tenant-access/settings/hooks) (not a GitHub Action). To change any configuration, use the Amplify console in the relevant account.

`amplify.yml` in the repository root is the build spec Amplify reads. It builds the frontend only (`app/dist`).

Both environments are currently password-protected because the application is not ready for launch. The Prod restriction should be removed at launch; Dev can keep it indefinitely. The username and password are available in `Project Info` in the `#tenant-access` Innovation Slack channel.

<strong>Environment Variables set on Amplify</strong>

Each has one value for Production and a separate value for Development:

* `VITE_API_BASE_URL`
* `VITE_GA_MEASUREMENT_ID`
* `VITE_AUTH_BASE_URL`
* `VITE_PROFILENJ_ACCOUNT_URL`

## ProfileNJ integration

Our dev and prod integrations both need to register with ProfileNJ, supplying host and callback info as well as the account scopes that we will ask the users to fill out. Upon login, our app gets a token with all the info, which we then copy over to our DB. ProfileNJ remains the source of truth for those items.

### Keys and Secrets

Set once per environment:

* `OIDC_ISSUER` - issued by ProfileNJ when we register our dev/prod logins with them. set in the `.env` file when CDK deployed. Used by Auth Lambda to contact ProfileNJ.
* `OIDC_CLIENT_ID` - issued by ProfileNJ when we register our dev/prod logins with them. set in the `.env` file when CDK deployed. Used by Auth Lambda to contact ProfileNJ.
* `OIDC_REDIRECT_URI` - we give this to ProfileNJ when we first register the dev/prod login. Our Auth Lambda submits it again along with each request, and ProfileNJ checks against what we originally said.
* `clientSecret` - Issued by ProfileNJ when we register our dev/prod logins with them. Stored manually in AWS Secrets Manager. Sent by Auth Lambda to ProfileNJ to verify request comes from us.

Generated on each register/login request (`openid-client` helps check these):

* PKCE (`code_verifier` and `code_challenge`) - Proof Key for Code Exchange. Proves to ProfileNJ that our identity doesn't change through the various steps. [OAuth docs](https://oauth.net/2/pkce/)
* `state` - This is a simple plaintext value that comes back to us in the callback. "Is this the incoming login response I actually requested?" [Auth0 article](https://auth0.com/blog/demystifying-oauth-security-state-vs-nonce-vs-pkce/#The-State-Parameter--Preventing-OAuth-CSRF)
* `nonce` - "number used once". Comes back from ProfileNJ and checked to match. "Is this ID token I just received actually for the login I just initiated?" [Auth0 article](https://auth0.com/blog/demystifying-oauth-security-state-vs-nonce-vs-pkce/#The-Nonce-Parameter--Preventing-ID-Token-Replay)

### Session

When ProfileNJ responds successfully, the Auth Lambda upserts the user's info in our db and creates a session in our DB. A random token is generated and given to the browser as a `session` cookie. It is set to `HttpOnly`, so JS code can't see it even though the user can. In order to check for its existence and get info, the frontend calls `auth/session` and the browser attaches the cookie.

If the user is signed in:

```mermaid
sequenceDiagram
    autonumber
    participant App as React App
    participant B as Browser
    participant G as Get Session Lambda<br/>api.../auth/session (in VPC)
    participant D as DB

    App->>B: fetch /auth/session
    Note over B: attaches session cookie<br/>(page JS never sees it)
    B->>G: GET /auth/session
    G->>D: finds active session for cookie's token
    D-->>G: property manager account info
    G-->>B: 200 signedIn true, account info
    B-->>App: signedIn true, account info
    Note over App: uses account info
```

If the user is signed out:

```mermaid
sequenceDiagram
    autonumber
    participant App as React App
    participant B as Browser
    participant A as Auth Lambda<br/>api.../auth/session

    App->>B: fetch /auth/session
    Note over B: attaches session cookie if it has one
    B->>A: GET /auth/session
    Note over A: no cookie, or no matching active session in DB
    A-->>B: 200 signedIn false
    B-->>App: signedIn false
    Note over App: shows not signed in
```

### Login or Create Account

Whether signing in or registering a new account, the flow is the same.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant B as Browser
    participant A as Auth Lambda<br/>api.../auth/*
    participant P as ProfileNJ
    participant S as Session Store Lambda
    participant D as DB

    User->>B: click "Log in" or "Create account"
    B->>A: GET /auth/login
    A-->>B: 302 to ProfileNJ /authorize<br/>Cookie with code_challenge, state, nonce
    B->>P: GET /authorize
    Note over P: remembers code_challenge and nonce
    P-->>User: login or register page
    User->>P: email, password, MFA code
    Note over P: creates account if needed, and signs in the account
    P-->>B: 302 to api.../auth/callback with one-time code
    B->>A: follows the redirect: GET /auth/callback with the one-time code
    A->>P: forwards one-time code in POST /oauth/token
    P-->>A: id_token with user account info
    Note over A: checks id_token and metadata
    A->>S: invoke start: resident_id, email, phone, expiry
    Note over S: token = 32 random bytes
    S->>D: upsert property_managers by resident_id<br/>insert SHA-256(token) into property_manager_sessions
    S-->>A: token (the DB stores only its hash)
    Note over A: ProfileNJ tokens discarded
    A-->>B: 302 to /listing-management<br/>Set-Cookie session=token
    B-->>User: /listing-management
```

### Logout

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant B as Browser
    participant A as Auth Lambda<br/>api.../auth/*
    participant P as ProfileNJ
    participant S as Session Store Lambda
    participant D as DB

    User->>B: click "Log out"
    B->>A: GET /auth/logout<br/>Cookie session=token
    A->>S: invoke end: token
    S->>D: delete the row for SHA-256(token)
    A-->>B: 302 to ProfileNJ /oidc/logout
    Note over B: deletes the session cookie
    B->>P: GET /oidc/logout
    Note over P: signs the browser out of ProfileNJ
    P-->>B: 302 to post_logout_redirect_uri (app home page)
    B-->>User: home page, signed out
```

## Database Migrations

### Create Migration File

```bash
# Create a new migration file with the date prefix
bash api/scripts/create_migration.sh <description>

# Example:
# bash api/scripts/create_migration.sh create_listings_table

# This creates the file:
# api/migrations/20260804110544_create_listings_table.sql

# Then edit your new migration file with SQL
```

### Execute Migration

1. The Migration Lambda in the `tenant-access-stack.ts` CDK config file is bundled with the whole `api/migrations` directory. Even thought the Lambda's code itself will rarely change, we need to do a CDK deployment to include any new migration files.

2. Run `npm run deploy:dev` / `npm run deploy:prod` from the `api` directory to package the Lambda with the updated directory of migrations.

3. Note the `MigrationLambdaName` in the deployment output. For example:
`TenantAccessStack.MigrationLambdaName = TenantAccessStack-MigrationFunction1234A1A0-AbCdEFG`

3. Run the lambda with its name and the filename for the new migration.

```
aws lambda invoke \
    --function-name INSERT_LAMBDA_NAME \
    --cli-binary-format raw-in-base64-out \
    --payload '{"migrationFile":"INSERT_SQL_FILENAME"}' \
    /tmp/out.json && cat /tmp/out.json

# For example:

aws lambda invoke \
    --function-name TenantAccessStack-MigrationFunction1234A1A0-AbCdEFG \
    --cli-binary-format raw-in-base64-out \
    --payload '{"migrationFile":"20260804110544_create_listings_table.sql"}' \
    /tmp/out.json && cat /tmp/out.json
```

If you see a happy JSON like `{"statusCode":200,"body":"{\"success\":true,\"migration\":\"20260804110544_create_listings_table.sql\",\"message\":\"Migration completed successfully\"}"}`, it was a success. Otherwise, you can debug using CloudWatch.

## Usage

### Development

Start the development server with hot module replacement:

```bash
npm run dev
```

The application will be available at `http://localhost:5173`

### Build

Create a production build:

```bash
npm run build
```

### Preview

Preview the production build locally:

```bash
npm run preview
```

### Running Local API

When testing something locally that requires the API, you need to start a second Terminal tab and run:

```bash
npm run dev:api
```

This creates a local Node server with a DB (need to run [these steps](#local-db-setup) first).

You can also run `npm run dev:all` to combine the DB setup, reset, local API, and local frontend in one script.

`npm run dev:photos:process` locally mocks the step of quarantined photo uploads being processed by GuardDuty and re-encoded as .webp.

### Debug DB Queries

Because the database is in a VPC, we can only run queries on it directly using a lambda within the VPC. The Debug Query Lambda exists for this purpose. It has no endpoint so you need to have AWS credentials and invoke it directly. It only accepts read-only SQL statements, and if the return is too large then it saves it to S3 and provides you with a link.

Example:

```
aws lambda invoke \
  --function-name TenantAccessStack-DebugQueryFunctionABCDE-12345 \
  --cli-binary-format raw-in-base64-out \
  --payload '{"sql":"select * from property_manager_sessions"}' \
  out.json && jq -r .body out.json | jq .
```

## Testing

### Run Tests

```bash
# Run tests in watch mode
npm test

# Run tests with coverage report
npm run test:coverage:ci

# Run db tests
npm run test:db

# run Playwright tests
# first time requires installing chromium dependency
npx playwright install --with-deps chromium
npm run test:e2e:ui
```

## Code Quality

### Linting and Formatting

```bash
# Check formatting
npm run format:check

# Fix formatting issues
npm run format

# Run linter
npm run lint

# Fix linting issues
npm run lint:fix

# Run both checks and fixes
npm run check:fix
```

Git hooks are configured via Husky to automatically run typechecks on commit. GitHub Actions will run the linting alongside automated tests on Pull Requests.

### Test Coverage

Testing coverage mandated at a 90% minimum for all measurement types for frontend and backend files. Backend DB tests also have 97% line coverage mandated. Your judgment on test coverage is important beyond meeting these guideline metrics.

### Development Principles

- Test-driven development (TDD)
- YAGNI - build only what's needed now
- Accessibility (WCAG 2.2 AA compliance)
- Simple, maintainable solutions over clever complexity

## Monitoring

AWS CloudWatch is configured by the CDK to send a message to the team's Slack channel if something looks wrong with either the backend or frontend. Re-running the CDK won't spam the Slack channel as long as it is re-run with the same values. If that starts happening, we can remove from CDK and describe the one-time process here.

## Analytics and Feedback

This app uses Google Analytics and the NJ Feedback Widget. Two separate G-XXX IDs are loaded into AWS Amplify as environment variables (one for production, one for dev).

## License

This project is licensed under the MIT license. For more information, see [LICENSE](LICENSE).

## Disclaimer

This project utilizes certain tools and technologies for development purposes. The inclusion of these tools does not imply endorsement or recommendation. Users are encouraged to evaluate the suitability of these tools for their own use.
