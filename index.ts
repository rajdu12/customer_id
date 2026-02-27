import express, { Request, Response, NextFunction } from "express";
import { getDb } from "./db";
import { identify } from "./identityService";
import { IdentifyRequest } from "./types";

const app = express();
app.use(express.json());

// ─────────────────────────────────────────────────────────────────────────────
// POST /identify
// ─────────────────────────────────────────────────────────────────────────────
app.post("/identify", (req: Request, res: Response) => {
  const { email, phoneNumber } = req.body as IdentifyRequest;

  // Validate: at least one field must be present and non-empty
  const hasEmail = typeof email === "string" && email.trim().length > 0;
  const hasPhone =
    (typeof phoneNumber === "string" && phoneNumber.trim().length > 0) ||
    (typeof phoneNumber === "number" && !isNaN(phoneNumber));

  if (!hasEmail && !hasPhone) {
    res.status(400).json({
      error: "At least one of 'email' or 'phoneNumber' must be provided.",
    });
    return;
  }

  try {
    const db = getDb();
    const contact = identify(
      db,
      hasEmail ? String(email).trim() : null,
      hasPhone ? String(phoneNumber).trim() : null
    );

    res.status(200).json({ contact });
  } catch (err) {
    console.error("[/identify] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Health check
// ─────────────────────────────────────────────────────────────────────────────
app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok" });
});

// ─────────────────────────────────────────────────────────────────────────────
// Global error handler
// ─────────────────────────────────────────────────────────────────────────────
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err.stack);
  res.status(500).json({ error: "Internal server error" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Bitespeed Identity Service running on port ${PORT}`);
});

export default app;
