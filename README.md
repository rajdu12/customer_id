# Bitespeed Identity Reconciliation Service

A web service that identifies and tracks customer identity across multiple purchases on FluxKart.com.

## 🚀 Live Endpoint

```
https://customer-id.onrender.com/identify
```

---

## Problem Statement

Customers often use different email addresses or phone numbers across orders. This service links all contact records belonging to the same person under a single "primary" contact, creating a unified identity graph.

---

## Tech Stack

- **Runtime**: Node.js 20
- **Language**: TypeScript
- **Framework**: Express
- **Database**: SQLite (via `better-sqlite3`) — swap for PostgreSQL/MySQL in production

---

## Local Setup

```bash
# 1. Clone the repo
git clone https://github.com/<you>/bitespeed-identity.git
cd bitespeed-identity

# 2. Install dependencies
npm install

# 3. Start dev server (ts-node)
npm run dev

# 4. Or build and run
npm run build && npm start
```

Server starts on **port 3000** by default. Set `PORT` env var to override.  
Set `DB_PATH` env var to control where the SQLite file is stored.

---

## API

### `POST /identify`

**Request body** (JSON):
```json
{
  "email": "mcfly@hillvalley.edu",
  "phoneNumber": "123456"
}
```

Both fields are optional but **at least one must be provided**.  
`phoneNumber` is accepted as either a string or a number.

**Response** (200 OK):
```json
{
  "contact": {
    "primaryContatctId": 1,
    "emails": ["lorraine@hillvalley.edu", "mcfly@hillvalley.edu"],
    "phoneNumbers": ["123456"],
    "secondaryContactIds": [23]
  }
}
```

| Field | Description |
|-------|-------------|
| `primaryContatctId` | ID of the oldest / root contact |
| `emails` | All emails in the cluster; primary's email is always first |
| `phoneNumbers` | All phone numbers in the cluster; primary's phone is always first |
| `secondaryContactIds` | IDs of all contacts linked as secondary to the primary |

### `GET /health`

Returns `{ "status": "ok" }` — useful for uptime checks.

---

## Reconciliation Logic

```
1. Look up all contacts matching the incoming email OR phoneNumber.

2. No matches found?
   → Create a new PRIMARY contact.

3. All matches belong to the same cluster?
   → If the (email, phone) pair introduces new information,
     create a SECONDARY contact linked to the cluster's primary.

4. Matches span two or more clusters?
   → Find the true primary (oldest createdAt; lowest id as tiebreaker).
   → Demote all other primaries to secondary, linking them to the true primary.
   → Re-link all their former secondaries to the true primary.
   → If the incoming pair is still not represented, create a new secondary.
```

### Visual Example — Cluster Merge

```
Before:
  [Primary #11]  email=george@hillvalley.edu  phone=919191
  [Primary #27]  email=biffsucks@hillvalley.edu  phone=717171

Request: { email: "george@hillvalley.edu", phoneNumber: "717171" }

After:
  [Primary #11]  email=george@hillvalley.edu  phone=919191  ← unchanged
  [Secondary #27] email=biffsucks@hillvalley.edu  phone=717171  linkedId=11

Response:
{
  "contact": {
    "primaryContatctId": 11,
    "emails": ["george@hillvalley.edu", "biffsucks@hillvalley.edu"],
    "phoneNumbers": ["919191", "717171"],
    "secondaryContactIds": [27]
  }
}
```

---

## Database Schema

```sql
CREATE TABLE Contact (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  phoneNumber    TEXT,
  email          TEXT,
  linkedId       INTEGER REFERENCES Contact(id),
  linkPrecedence TEXT NOT NULL CHECK(linkPrecedence IN ('primary','secondary')),
  createdAt      DATETIME NOT NULL DEFAULT (datetime('now')),
  updatedAt      DATETIME NOT NULL DEFAULT (datetime('now')),
  deletedAt      DATETIME          -- soft delete
);
```

---

## Deployment (Render.com)

1. Push repo to GitHub.
2. Create a new **Web Service** on [render.com](https://render.com).
3. Set **Build Command**: `npm install && npm run build`
4. Set **Start Command**: `node dist/index.js`
5. Add environment variable `DB_PATH=/var/data/contacts.db` (use a persistent disk).
6. Done — your endpoint will be at `https://<service-name>.onrender.com/identify`.

---

## Running with Docker

```bash
docker build -t bitespeed-identity .
docker run -p 3000:3000 -v $(pwd)/data:/app/data bitespeed-identity
```
