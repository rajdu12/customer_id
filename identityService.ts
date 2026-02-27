import Database from "better-sqlite3";
import { Contact, ConsolidatedContact } from "./types";

// ─────────────────────────────────────────────────────────────────────────────
// Low-level DB helpers
// ─────────────────────────────────────────────────────────────────────────────

function findByEmailOrPhone(
  db: Database.Database,
  email: string | null | undefined,
  phoneNumber: string | null | undefined
): Contact[] {
  const conditions: string[] = [];
  const params: (string | null)[] = [];

  if (email) {
    conditions.push("email = ?");
    params.push(email);
  }
  if (phoneNumber) {
    conditions.push("phoneNumber = ?");
    params.push(phoneNumber);
  }

  if (conditions.length === 0) return [];

  return db
    .prepare(
      `SELECT * FROM Contact
       WHERE deletedAt IS NULL AND (${conditions.join(" OR ")})`
    )
    .all(...params) as Contact[];
}

/** Fetch a contact by id */
function findById(db: Database.Database, id: number): Contact | undefined {
  return db
    .prepare("SELECT * FROM Contact WHERE id = ? AND deletedAt IS NULL")
    .get(id) as Contact | undefined;
}

/** Fetch all contacts whose linkedId = primaryId (direct secondaries) */
function findSecondaries(db: Database.Database, primaryId: number): Contact[] {
  return db
    .prepare(
      "SELECT * FROM Contact WHERE linkedId = ? AND deletedAt IS NULL"
    )
    .all(primaryId) as Contact[];
}

/** Insert a new contact, return its id */
function insertContact(
  db: Database.Database,
  email: string | null,
  phoneNumber: string | null,
  linkedId: number | null,
  linkPrecedence: "primary" | "secondary"
): number {
  const result = db
    .prepare(
      `INSERT INTO Contact (email, phoneNumber, linkedId, linkPrecedence, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(email ?? null, phoneNumber ?? null, linkedId, linkPrecedence);
  return result.lastInsertRowid as number;
}

/** Demote a primary contact to secondary, pointing it at newPrimaryId */
function demoteToSecondary(
  db: Database.Database,
  contactId: number,
  newPrimaryId: number
): void {
  db.prepare(
    `UPDATE Contact
     SET linkPrecedence = 'secondary',
         linkedId       = ?,
         updatedAt      = datetime('now')
     WHERE id = ?`
  ).run(newPrimaryId, contactId);
}

/**
 * Re-link all secondaries of oldPrimaryId to newPrimaryId.
 * Called after a merge so no orphaned chains exist.
 */
function relinkSecondaries(
  db: Database.Database,
  oldPrimaryId: number,
  newPrimaryId: number
): void {
  db.prepare(
    `UPDATE Contact
     SET linkedId  = ?,
         updatedAt = datetime('now')
     WHERE linkedId = ? AND deletedAt IS NULL`
  ).run(newPrimaryId, oldPrimaryId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Build consolidated response from a primary contact
// ─────────────────────────────────────────────────────────────────────────────

function buildResponse(
  db: Database.Database,
  primaryContact: Contact
): ConsolidatedContact {
  const secondaries = findSecondaries(db, primaryContact.id);

  // Collect unique, non-null values — primary's values come first
  const emails: string[] = [];
  const phoneNumbers: string[] = [];
  const secondaryContactIds: number[] = [];

  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();

  const addEmail = (e: string | null) => {
    if (e && !seenEmails.has(e)) {
      seenEmails.add(e);
      emails.push(e);
    }
  };
  const addPhone = (p: string | null) => {
    if (p && !seenPhones.has(p)) {
      seenPhones.add(p);
      phoneNumbers.push(p);
    }
  };

  // Primary first
  addEmail(primaryContact.email);
  addPhone(primaryContact.phoneNumber);

  // Secondaries (sorted by createdAt for deterministic order)
  secondaries
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .forEach((s) => {
      addEmail(s.email);
      addPhone(s.phoneNumber);
      secondaryContactIds.push(s.id);
    });

  return {
    primaryContatctId: primaryContact.id,
    emails,
    phoneNumbers,
    secondaryContactIds,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Core identify logic
// ─────────────────────────────────────────────────────────────────────────────

export function identify(
  db: Database.Database,
  email: string | null | undefined,
  phoneNumber: string | null | undefined
): ConsolidatedContact {
  // Normalise
  const inEmail = email?.trim() || null;
  const inPhone = phoneNumber?.toString().trim() || null;

  if (!inEmail && !inPhone) {
    throw new Error("At least one of email or phoneNumber must be provided.");
  }

  // Run everything in a transaction for consistency
  return db.transaction((): ConsolidatedContact => {
    // 1. Find all contacts matching the incoming email or phone
    const matched = findByEmailOrPhone(db, inEmail, inPhone);

    // ── Case A: No existing contacts ──────────────────────────────────────
    if (matched.length === 0) {
      const newId = insertContact(db, inEmail, inPhone, null, "primary");
      const newContact = findById(db, newId)!;
      return buildResponse(db, newContact);
    }

    // 2. Resolve all matched contacts to their primary roots
    const primaryMap = new Map<number, Contact>(); // id → primary contact

    for (const contact of matched) {
      let primary: Contact;
      if (contact.linkPrecedence === "primary") {
        primary = contact;
      } else {
        // Walk up — only one level deep by design, but guard against chains
        primary = findById(db, contact.linkedId!)!;
        // Safety: if linkedId points to a secondary (shouldn't happen), keep walking
        while (primary && primary.linkPrecedence === "secondary") {
          primary = findById(db, primary.linkedId!)!;
        }
      }
      if (primary) primaryMap.set(primary.id, primary);
    }

    const primaries = Array.from(primaryMap.values());

    // ── Case B: All matches belong to the same cluster ────────────────────
    if (primaries.length === 1) {
      const truePrimary = primaries[0];

      // Check if the incoming data is genuinely new (not already stored)
      const allInCluster = [truePrimary, ...findSecondaries(db, truePrimary.id)];
      const exactMatch = allInCluster.some(
        (c) =>
          (inEmail ? c.email === inEmail : true) &&
          (inPhone ? c.phoneNumber === inPhone : true)
      );

      if (!exactMatch) {
        // New combination of email/phone — create a secondary
        insertContact(db, inEmail, inPhone, truePrimary.id, "secondary");
      }

      return buildResponse(db, truePrimary);
    }

    // ── Case C: Matches span multiple clusters — merge them ───────────────
    // The oldest primary (smallest createdAt, then smallest id as tiebreaker) wins
    primaries.sort((a, b) => {
      const timeDiff = a.createdAt.localeCompare(b.createdAt);
      return timeDiff !== 0 ? timeDiff : a.id - b.id;
    });

    const [truePrimary, ...losers] = primaries;

    for (const loser of losers) {
      // Re-link all of loser's secondaries to the true primary
      relinkSecondaries(db, loser.id, truePrimary.id);
      // Demote the loser primary to secondary
      demoteToSecondary(db, loser.id, truePrimary.id);
    }

    // After merge, check if the incoming data still needs a new secondary
    const allInCluster = [truePrimary, ...findSecondaries(db, truePrimary.id)];
    const exactMatch = allInCluster.some(
      (c) =>
        (inEmail ? c.email === inEmail : true) &&
        (inPhone ? c.phoneNumber === inPhone : true)
    );

    if (!exactMatch) {
      insertContact(db, inEmail, inPhone, truePrimary.id, "secondary");
    }

    return buildResponse(db, truePrimary);
  })();
}
