# Turning on Google sign-in (Supabase)

With these steps done, everyone signs in with Google. Each user's documents, files and search data are private to them and kept permanently, even when Render wipes its disk.

Without them Claro keeps working exactly as before: one shared workspace, no sign-in. That is the default for local development.

## What is stored where

| Data | Where | Kept |
|---|---|---|
| Who the user is | Supabase Auth (Google account) | Until the account is deleted |
| Subjects (folders of documents) | Supabase table `subjects` | Permanently |
| Saved chats | Supabase tables `chats` and `chat_messages` (each question and answer with its citations) | Until the user deletes the chat or its subject |
| Document list, summaries | Supabase table `documents`, one row per user per file, each in one subject | Permanently |
| Original files | Private Supabase bucket `documents`, folder per user | Permanently |
| Search vectors | Pinecone, one namespace per user (`user-<id>`) | Permanently |
| Local copy of files | Render disk, as a cache | Until the next redeploy; downloaded again when needed |

A user can only ever reach their own data: the backend checks the sign-in token on every request and filters every read and write by that user's id.

## 1. Create the Supabase project

1. Go to https://supabase.com, sign in and click **New project**. Pick the free plan and a region near your users (for India, Mumbai).
2. When it is ready, open **SQL Editor → New query**, paste all of [`supabase/schema.sql`](../supabase/schema.sql) and click **Run**.
3. Open **Project Settings → API keys** and **Project Settings → Data API**. Note:
   - the **Project URL** (`https://<ref>.supabase.co`)
   - the **anon / publishable** key (safe for the browser)
   - the **service_role / secret** key (server only: never put it in the frontend or in git)

## 2. Create the Google sign-in client

1. Go to https://console.cloud.google.com, create or pick a project.
2. **APIs & Services → OAuth consent screen**: choose **External**, fill in the app name (Claro), support email and developer email. Under **Audience**, either publish the app or add the Google accounts that may sign in as test users.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**
   - Authorised JavaScript origins: `https://claro-academic-rag-system.vercel.app` and `http://localhost:5173`
   - Authorised redirect URI: `https://<ref>.supabase.co/auth/v1/callback` (Supabase shows the exact one on its Google provider page)
4. Copy the **Client ID** and **Client secret**.

## 3. Connect Google to Supabase

1. Supabase → **Authentication → Sign In / Providers → Google**: turn it on and paste the Client ID and Client secret. Save.
2. Supabase → **Authentication → URL Configuration**:
   - Site URL: `https://claro-academic-rag-system.vercel.app`
   - Redirect URLs: add `https://claro-academic-rag-system.vercel.app/**` and `http://localhost:5173/**`

## 4. Backend environment (Render → Environment)

```
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service_role / secret key>
```

Only if your project still uses the legacy shared JWT secret (Project Settings → JWT Keys shows "Legacy JWT secret" as the one in use), also set:

```
SUPABASE_JWT_SECRET=<legacy JWT secret>
```

Otherwise leave it unset: the backend checks tokens against the project's public signing keys automatically.

With these set, `/config/keys` (the API-key form in Settings) is switched off, so no signed-in user can change the server's keys.

## 5. Frontend environment (Vercel → Settings → Environment Variables)

```
VITE_SUPABASE_URL=https://<ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon / publishable key>
```

Redeploy the frontend afterwards: Vite reads these at build time.

For local development put the same two lines in `frontend/.env.local`, and the backend ones in the project's `.env`.

## 6. Existing data

**Adding Subjects or saved chats to a project set up earlier:** run [`supabase/schema.sql`](../supabase/schema.sql) again in **SQL Editor** before deploying the new backend. It is safe to run again; it adds the `subjects`, `chats` and `chat_messages` tables and a `subject_id` column without touching existing rows. The first time each user opens Claro afterwards, their existing documents are put into a subject called **General**, which they can rename.

Documents uploaded before accounts were turned on sit in Pinecone's default namespace and in the old registry, which signed-in users cannot see. Each user uploads their own files once. To clear the old shared data, run the app once without the Supabase settings and use **Settings → Reset workspace**.

## Checking it works

1. Open the site: you should see **Continue with Google**.
2. Sign in, upload a file, ask a question.
3. Sign in from a private window with a different Google account: the library is empty.
4. Redeploy the backend on Render, sign in again: your documents are still there and their pages still open.
